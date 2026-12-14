from pathlib import Path, PurePath
from uuid import UUID

from fastapi import HTTPException
from fpdf import FPDF
from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.attachments import storage
from vetdietderm_api.attachments.models import Attachment
from vetdietderm_api.encounters.models import Encounter, VisitSummaryArtifact
from vetdietderm_api.encounters.repository import get_encounter
from vetdietderm_api.encounters.schemas import (
    EncounterStatus,
    VisitSummaryFile,
    VisitSummaryPreviewRead,
    VisitSummaryPreviewWrite,
)
from vetdietderm_api.ids import uuid6
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES

PDF_NAME = "visit-summary.pdf"
PDF_TYPE = "application/pdf"
PREVIEW_REQUIRED = "Сначала обновите предпросмотр"
PRESCRIPTION_LABELS = {
    "name": "Название",
    "dosage": "Дозировка",
    "frequency": "Частота",
    "duration": "Длительность",
    "instructions": "Инструкции",
}
FONT_PATHS = (
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path("C:/Windows/Fonts/arial.ttf"),
    Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
)


def selected_attachments(
    session: Session, encounter: Encounter, attachment_ids: list[UUID],
) -> list[Attachment]:
    if not attachment_ids:
        return []
    rows = session.scalars(select(Attachment).where(
        Attachment.uuid.in_(attachment_ids),
        Attachment.tenant_id == encounter.tenant_id,
        Attachment.patient_uuid == encounter.patient_uuid,
        Attachment.encounter_uuid == encounter.uuid,
    ).with_for_update(read=True, of=Attachment))
    by_id = {row.uuid: row for row in rows}
    if any(attachment_id not in by_id for attachment_id in attachment_ids):
        raise HTTPException(409, PREVIEW_REQUIRED)
    return [by_id[attachment_id] for attachment_id in attachment_ids]


def get_artifact(
    session: Session, clinic_id: UUID, artifact_id: UUID, *, lock: bool = False,
) -> VisitSummaryArtifact | None:
    statement = select(VisitSummaryArtifact).where(
        VisitSummaryArtifact.uuid == artifact_id, VisitSummaryArtifact.clinic_id == clinic_id,
    )
    return session.scalar(statement.with_for_update() if lock else statement)


def attachment_name(index: int, storage_key: str) -> str:
    return f"attachment-{index}{PurePath(storage_key).suffix.lower()}"


def _selected_sections(encounter: Encounter, payload: VisitSummaryPreviewWrite) -> dict:
    sections = {}
    if "diagnoses" in payload.sections:
        diagnoses = [value.strip() for value in encounter.diagnoses or [] if value.strip()]
        if diagnoses:
            sections["diagnoses"] = diagnoses
    if "plan" in payload.sections and (plan := (encounter.plan or "").strip()):
        sections["plan"] = plan
    if "recommendations" in payload.sections and (text := (encounter.recommendations or "").strip()):
        sections["recommendations"] = text
    if "prescriptions" in payload.sections:
        prescriptions = [
            {key: item[key].strip() for key in PRESCRIPTION_LABELS if (item.get(key) or "").strip()}
            for item in encounter.prescriptions or []
        ]
        if any(prescriptions):
            sections["prescriptions"] = [item for item in prescriptions if item]
    return sections


def _render_pdf(sections: dict, files: list[VisitSummaryFile]) -> bytes:
    pdf = FPDF()
    pdf.add_font("summary", fname=next(path for path in FONT_PATHS if path.is_file()))
    pdf.add_page()
    pdf.set_font("summary", size=17)
    pdf.multi_cell(0, 10, "Итог приёма", new_x="LMARGIN", new_y="NEXT")

    def write_section(title: str, lines: list[str]) -> None:
        pdf.ln(4)
        pdf.set_font_size(13)
        pdf.multi_cell(0, 8, title, new_x="LMARGIN", new_y="NEXT")
        pdf.set_font_size(11)
        for line in lines:
            pdf.multi_cell(0, 6, line.expandtabs(4), new_x="LMARGIN", new_y="NEXT")

    if "diagnoses" in sections:
        write_section("Заключения", sections["diagnoses"])
    if "plan" in sections:
        write_section("План лечения", [sections["plan"]])
    if "recommendations" in sections:
        write_section("Рекомендации владельцу", [sections["recommendations"]])
    if "prescriptions" in sections:
        write_section("Назначения", [
            "\n".join(f"{label}: {item[key]}" for key, label in PRESCRIPTION_LABELS.items() if key in item)
            for item in sections["prescriptions"]
        ])
    if files:
        write_section("Вложения", [file.name for file in files])
    return bytes(pdf.output())


def create_preview(
    session: Session, clinic_id: UUID, user_id: UUID, encounter_id: UUID, payload: VisitSummaryPreviewWrite,
) -> VisitSummaryPreviewRead:
    encounter = get_encounter(session, encounter_id)
    if encounter.tenant_id != clinic_id:
        raise HTTPException(404, "Приём не найден")
    if encounter.status != EncounterStatus.completed:
        raise HTTPException(409, "Сначала завершите приём")
    attachment_ids = list(dict.fromkeys(payload.attachment_uuids))
    attachments = selected_attachments(session, encounter, attachment_ids)
    files = []
    for index, item in enumerate(attachments, start=1):
        try:
            storage.resolve_file(item.storage_key)
        except FileNotFoundError:
            raise HTTPException(409, PREVIEW_REQUIRED) from None
        files.append(VisitSummaryFile(
            uuid=item.uuid, name=attachment_name(index, item.storage_key), content_type=item.content_type,
        ))
    sections = _selected_sections(encounter, payload)
    if not sections and not files:
        raise HTTPException(422, "Выберите раздел с данными или вложение")
    pdf = _render_pdf(sections, files)
    if len(pdf) > CONVERSATION_MAX_BYTES:
        raise HTTPException(413, "Файл больше 20 МБ")
    artifact_id = uuid6()
    key = storage.write_bytes(PDF_TYPE, pdf)
    session.add(VisitSummaryArtifact(
        uuid=artifact_id, clinic_id=clinic_id, encounter_uuid=encounter_id,
        storage_key=key, content_type=PDF_TYPE, byte_size=len(pdf), sections=sections,
        attachment_uuids=[str(item) for item in attachment_ids], created_by=user_id,
    ))
    try:
        session.flush()
    except Exception:
        storage.delete_file(key)
        raise
    session.commit()
    return VisitSummaryPreviewRead(uuid=artifact_id, attachments=files)
