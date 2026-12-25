"""Durable recovery and membership checks for clinic invitations."""

import hashlib
from collections.abc import Callable
from typing import Protocol
from uuid import UUID

import httpx
from fastapi import HTTPException, Request
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from vetdietderm_api.auth_models import ClinicInviteTransfer


class AuthenticatedCall(Protocol):
    def __call__(self, request: Request, method: str, path: str, body=None, force_refresh: bool = False,
                 organization_id: str | None = None): ...


EMPTY_CLINIC_REFUSAL = (
    "В вашей клинике уже есть пациенты или владельцы. "
    "Приглашение нельзя принять, пока они остаются в этой клинике."
)
OWNER_REQUIRED = "Закрыть прежнюю клинику может только её владелец"
FOREIGN_CLINIC_REFUSAL = (
    "Приглашение не принято: если у вас несколько клиник, перенести и закрыть можно только ту, где вы владелец"
)
TRANSFER_RETRY = "Перенос клиники не завершён. Повторите запрос после восстановления доступа к клинике приглашения"
TRANSFER_UNCONFIRMED = (
    "Принятие приглашения ещё не подтверждено. Прежняя клиника пока доступна только для просмотра. "
    "Откройте ссылку приглашения из письма и отправьте его ещё раз: "
    "сначала проверим, состоите ли вы уже в новой клинике"
)
TRANSFER_SOURCE_LOST = (
    "Перенос клиники остановлен: прежняя клиника не подтверждается, а новых найдено несколько. "
    "Обратитесь к администратору клиники"
)
TRANSFER_ABANDONED = (
    "Найдено несколько новых клиник, поэтому перенос отменён. Прежняя клиника и её данные не изменены"
)
CLINIC_UNREADABLE = "Не удалось проверить список ваших клиник. Повторите вход позже"
CLINIC_UNCONFIRMED = "Не удалось подтвердить выбор клиники. Повторите вход позже"
CLINIC_UNDECIDED = (
    "У вас несколько клиник, и выбрать рабочую автоматически нельзя. Обратитесь к администратору клиники"
)
TRANSFER_IN_PROGRESS = "Приглашение уже обрабатывается. Подождите немного и отправьте его ещё раз"
# The provider rejected this invite itself. After an earlier unknown outcome this can
# also mean that the earlier accept has landed, so membership is checked once more.
INVITE_REFUSALS = {400, 403, 404, 409, 422}
# The request was not processed: the session or the rate limit stopped it.
REFUSED_STATUSES = INVITE_REFUSALS | {401, 429}
UNSENT_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)


def check_empty_clinic(db, source: UUID | None, invitee: UUID) -> None:
    """Read-only refusal for a populated source clinic or this doctor's personal rows.

    Personal patients use the legacy author and null-tenant rule. Personal owners are
    those still unassigned and connected through this doctor's own join codes. Other
    people's null-tenant rows, templates, catalog items, and patient-less plans do not count.
    """
    from sqlalchemy import and_, func, or_
    from vetdietderm_api.owners.models import JoinCode, OwnerAccount
    from vetdietderm_api.patients.models import Patient

    personal_patients = and_(Patient.tenant_id.is_(None), Patient.created_by == invitee)
    patients = personal_patients if source is None else or_(Patient.tenant_id == source, personal_patients)
    code_scope = JoinCode.tenant_id.is_(None) if source is None else or_(
        JoinCode.tenant_id.is_(None), JoinCode.tenant_id == source)
    personal_owners = and_(
        OwnerAccount.tenant_id.is_(None),
        OwnerAccount.join_code_uuid.in_(select(JoinCode.uuid).where(
            JoinCode.doctor_user_id == invitee, code_scope)),
    )
    owners = personal_owners if source is None else or_(OwnerAccount.tenant_id == source, personal_owners)
    patient_count = db.scalar(select(func.count()).select_from(Patient).where(patients)) or 0
    owner_count = db.scalar(select(func.count()).select_from(OwnerAccount).where(owners)) or 0
    if patient_count or owner_count:
        raise HTTPException(409, EMPTY_CLINIC_REFUSAL)


def listed_memberships(request: Request, authenticated_call: AuthenticatedCall, refusal: str) -> list:
    # Unlike /organizations or /me, this is the complete, current membership
    # list, independent of the access token's selected clinic (module-auth).
    try:
        payload = authenticated_call(request, "GET", "/me/organizations")
    except HTTPException as exc:
        if exc.status_code == 401:
            raise
        raise HTTPException(503, refusal) from exc
    rows = payload.get("organizations") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise HTTPException(503, refusal)
    return rows


def active_memberships(rows: list, refusal: str) -> dict[UUID, dict]:
    """Keep the provider's order: oldest membership first."""
    try:
        return {UUID(item["organization_id"]): item for item in rows if item["status"] == "active"}
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(503, refusal) from exc


def transfer_memberships(request: Request, authenticated_call: AuthenticatedCall) -> dict[UUID, dict]:
    return active_memberships(listed_memberships(request, authenticated_call, TRANSFER_RETRY), TRANSFER_RETRY)


def choose_clinic(db, memberships: dict[UUID, dict], user: UUID, profile: dict) -> UUID:
    """The working clinic of a user whose token names none, or a refusal.

    In order: the clinic a completed transfer moved this user to; the oldest clinic
    the user owns; for a super_admin, the oldest membership. A clinic where the user
    is only staff is never picked among several.
    """
    if not memberships:
        raise HTTPException(503, CLINIC_UNCONFIRMED)
    moved_to = set(db.scalars(select(ClinicInviteTransfer.destination_id).where(
        ClinicInviteTransfer.user_id == user, ClinicInviteTransfer.phase == "done"))) & set(memberships)
    if len(moved_to) == 1:
        return moved_to.pop()
    owned = [clinic for clinic, item in memberships.items() if item.get("org_role") == "owner"]
    if owned:
        return owned[0]
    if len(memberships) == 1 or profile.get("role") == "super_admin":
        return next(iter(memberships))
    raise HTTPException(503, CLINIC_UNDECIDED)


def select_clinic(request: Request, authenticated_call: AuthenticatedCall, clinic: UUID) -> dict:
    """Ask module-auth for this clinic and prove through /me that it was selected."""
    profile = authenticated_call(request, "GET", "/me", organization_id=str(clinic))
    org = profile.get("organization") or {}
    if org.get("org_id") != str(clinic) or org.get("status") != "active":
        raise HTTPException(503, CLINIC_UNCONFIRMED)
    return profile


def close_refusal(role: str, profile: dict, held: int) -> str | None:
    """Why this user may not close a clinic where they have `role`, or None.

    `held` counts the memberships before the invite. A super_admin may close another
    owner's clinic only when it is their single one: with several, the clinic may
    have been picked for them, and the provider keeps no record of an explicit choice.
    """
    if role == "owner":
        return None
    if profile.get("role") != "super_admin":
        return OWNER_REQUIRED
    return None if held == 1 else FOREIGN_CLINIC_REFUSAL


def check_may_close(db, memberships: dict[UUID, dict], source: UUID, user: UUID, profile: dict) -> None:
    """Refuse an invite unless the source clinic is empty and this user may close it."""
    check_empty_clinic(db, source, user)
    if source not in memberships:
        raise HTTPException(409, OWNER_REQUIRED)
    refusal = close_refusal(memberships[source]["org_role"], profile, len(memberships))
    if refusal:
        raise HTTPException(409, refusal)


def added_memberships(transfer: ClinicInviteTransfer, memberships: dict[UUID, dict]) -> set[UUID]:
    return set(memberships) - {UUID(value) for value in transfer.membership_ids}


def clinic_invite_transfer(
    request: Request,
    profile: dict,
    body: dict | None,
    *,
    get_session_factory: Callable[[], sessionmaker[Session]],
    authenticated_call: AuthenticatedCall,
):
    """Serialize one invitee's workflow, with commits at every remote boundary."""
    from vetdietderm_api.tenancy import move_empty_clinic

    user = UUID(profile["user_id"])
    token = (body or {}).get("token")
    fingerprint = hashlib.sha256(token.encode()).hexdigest() if isinstance(token, str) and token else None
    try:
        # Keep this transaction separate from progress commits and token rotation.
        # Share the provisioning lock so recovery cannot create a replacement clinic.
        # Product reads have no invite body. One indexed lookup is enough when no
        # transfer is open; the advisory lock is taken only for real recovery.
        with get_session_factory()() as guard:
            postgresql = guard.get_bind().dialect.name == "postgresql"
            if postgresql and body is None and guard.scalar(select(ClinicInviteTransfer.user_id).where(
                ClinicInviteTransfer.user_id == user,
                ClinicInviteTransfer.phase != "done",
            )) is None:
                return None
            # A submission that overlaps another one is turned away: waiting here would
            # send the invite a second time if the first outcome stayed unknown.
            if postgresql and fingerprint and not guard.scalar(
                    text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
                    {"key": f"vetapp:invite:{user}"}):
                raise HTTPException(409, TRANSFER_IN_PROGRESS)
            if postgresql:
                guard.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                              {"key": f"vetapp:clinic:{user}"})
            with get_session_factory()() as db:
                transfer = db.scalar(select(ClinicInviteTransfer).where(
                    ClinicInviteTransfer.user_id == user, ClinicInviteTransfer.phase != "done").with_for_update())
                if transfer is None and fingerprint:
                    transfer = db.get(ClinicInviteTransfer, (user, fingerprint))
                if transfer is None and body is None:
                    return None
                if transfer is not None and transfer.phase == "done":
                    return {"user_id": str(user), "email": profile["email"],
                            "display_name": profile.get("display_name"),
                            "org_role": transfer_memberships(request, authenticated_call).get(transfer.destination_id, {}).get("org_role")}

                memberships = transfer_memberships(request, authenticated_call)
                send = resend = False
                if transfer is None:
                    if not fingerprint:
                        raise HTTPException(422, "Не указан токен приглашения")
                    org = profile.get("organization") or {}
                    source = UUID(org["org_id"]) if org.get("org_id") else None
                    if source is None and memberships:
                        source = choose_clinic(db, memberships, user, profile)
                    if source is None:
                        # No source clinic yet, but legacy personal patients and owners still refuse.
                        check_empty_clinic(db, None, user)
                        accepted = authenticated_call(request, "POST", "/invites/accept", {"token": token})
                        authenticated_call(request, "GET", "/me", force_refresh=True)
                        return accepted
                    check_may_close(db, memberships, source, user, profile)
                    transfer = ClinicInviteTransfer(user_id=user, invite_hash=fingerprint, source_id=source,
                                                   membership_ids=sorted(map(str, memberships)), phase="accepting")
                    db.add(transfer)
                    db.commit()  # Durable before the invite can be consumed.
                    send = True
                elif (fingerprint and transfer.phase == "accepting" and transfer.source_id in memberships
                        and not added_memberships(transfer, memberships)):
                    # Only an explicit submission repeats an accept with an unknown outcome.
                    try:
                        check_may_close(db, memberships, transfer.source_id, user, profile)
                    except HTTPException:
                        db.delete(transfer)  # Nothing is sent; the source clinic is usable again.
                        db.commit()
                        raise
                    if transfer.invite_hash != fingerprint:
                        finished = db.get(ClinicInviteTransfer, (user, fingerprint))
                        if finished is not None:
                            db.delete(finished)
                            db.flush()
                        transfer.invite_hash = fingerprint  # The source and baseline stay.
                        db.commit()
                    send = resend = True

                if send:
                    try:
                        authenticated_call(request, "POST", "/invites/accept", {"token": token})
                    except Exception as exc:
                        status = exc.status_code if isinstance(exc, HTTPException) else None
                        unsent = (getattr(exc, "request_not_applied", False)
                                  or isinstance(exc.__cause__, UNSENT_ERRORS))
                        if not resend and (unsent or status in REFUSED_STATUSES):
                            # No membership was created, so the user may submit again.
                            db.delete(transfer)
                            db.commit()
                            raise
                        if resend and (unsent or status in {401, 429}):
                            raise  # Says nothing about the earlier attempt: keep it.
                        if not (resend and status in INVITE_REFUSALS):
                            raise HTTPException(503, TRANSFER_UNCONFIRMED) from exc
                        memberships = transfer_memberships(request, authenticated_call)
                        if not added_memberships(transfer, memberships):
                            if transfer.source_id not in memberships:
                                raise HTTPException(503, TRANSFER_UNCONFIRMED) from exc
                            db.delete(transfer)
                            db.commit()
                            raise
                    else:
                        transfer.phase = "accepted"
                        db.commit()
                        memberships = transfer_memberships(request, authenticated_call)

                if transfer.destination_id is None:
                    added = added_memberships(transfer, memberships)
                    if (not added and transfer.phase == "accepting" and transfer.source_id in memberships):
                        # The outcome is unknown: never resend on other requests. Until the
                        # provider shows a new membership, the source clinic stays readable.
                        if body is None and request.method in {"GET", "HEAD", "OPTIONS"}:
                            org = profile.get("organization") or {}
                            if org.get("org_id") == str(transfer.source_id):
                                return None
                            return select_clinic(request, authenticated_call, transfer.source_id)
                        raise HTTPException(503, TRANSFER_UNCONFIRMED)
                    if len(added) > 1:
                        # An old and a new invite can both land. The destination is never
                        # guessed: while the source is confirmed, the transfer is dropped at
                        # once and nothing moves. Waiting for a submission would lock the user
                        # out, because the web app needs /me before it can show the form.
                        if transfer.source_id not in memberships:
                            raise HTTPException(503, TRANSFER_SOURCE_LOST)
                        selected = None
                        if (profile.get("organization") or {}).get("org_id") != str(transfer.source_id):
                            selected = select_clinic(request, authenticated_call, transfer.source_id)
                        db.delete(transfer)
                        db.commit()
                        if body is None:
                            return selected
                        raise HTTPException(409, TRANSFER_ABANDONED)
                    if not added:
                        raise HTTPException(503, TRANSFER_RETRY)
                    transfer.destination_id = added.pop()
                    transfer.phase = "accepted"
                    db.commit()
                destination = transfer.destination_id
                if destination not in memberships or destination == transfer.source_id:
                    raise HTTPException(503, TRANSFER_RETRY)

                if transfer.phase in {"accepted", "closing"}:
                    check_empty_clinic(db, transfer.source_id, user)
                    if transfer.source_id in memberships:
                        refusal = close_refusal(memberships[transfer.source_id]["org_role"], profile,
                                                len(transfer.membership_ids))
                        if refusal:
                            if refusal == FOREIGN_CLINIC_REFUSAL:
                                db.delete(transfer)  # Nothing moved yet; do not block the user.
                                db.commit()
                            raise HTTPException(409, refusal)
                        # module-auth hides a clinic from a token selected on another one.
                        selected = (profile.get("organization") or {}).get("org_id")
                        if selected and selected != str(transfer.source_id):
                            select_clinic(request, authenticated_call, transfer.source_id)
                        transfer.phase = "closing"
                        db.commit()  # A lost DELETE response can be reconciled on retry.
                        authenticated_call(request, "DELETE", f"/organizations/{transfer.source_id}")
                    elif transfer.phase != "closing":
                        # Source access was lost before we attempted an authorized close.
                        raise HTTPException(503, TRANSFER_RETRY)
                    memberships = transfer_memberships(request, authenticated_call)
                    if transfer.source_id in memberships or destination not in memberships:
                        raise HTTPException(503, TRANSFER_RETRY)
                    transfer.phase = "closed"
                    db.commit()

                # With other memberships the token stays tenant-neutral unless asked.
                refreshed = authenticated_call(request, "GET", "/me", organization_id=str(destination))
                # Recheck both current membership and selected context after rotation.
                memberships = transfer_memberships(request, authenticated_call)
                org = refreshed.get("organization") or {}
                if (str(refreshed.get("user_id")) != str(user) or destination not in memberships
                        or org.get("org_id") != str(destination) or org.get("status") != "active"
                        or transfer.source_id in memberships):
                    raise HTTPException(503, TRANSFER_RETRY)
                check_empty_clinic(db, transfer.source_id, user)
                move_empty_clinic(db, user, transfer.source_id, destination, commit=False)
                transfer.phase = "done"
                db.commit()  # Rows, source-resource cleanup and completion are atomic.
                return {"user_id": str(user), "email": refreshed["email"],
                        "display_name": refreshed.get("display_name"), "org_role": org["org_role"]}
    except SQLAlchemyError as exc:
        raise HTTPException(503, TRANSFER_RETRY) from exc
