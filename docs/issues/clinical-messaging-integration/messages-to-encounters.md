---
source_prd: docs/prd/2026-11-29_clinical-messaging-integration_prd.md
prd_id: 2026-11-29-clinical-messaging-integration
cycle_id: 2026-11-29-clinical-messaging-integration
cycle_slug: clinical-messaging-integration
project_doc: docs/PROJECT.md
status: Not Started
complexity: L
criticality: Blocker
---

# Messages to encounters

## Implementation Status
Status: Not Started

## Description
Staff link one message, or a selected group, to one or more encounters of the tagged patient. Linking only stores the association. The inbox patient context can also open a new encounter or a scheduled visit for that animal, and a separate action can seed a new complaint from the owner's words.

## Requirements
- Add «Связать с приёмом» for one message and for `selectedMessageIds` in `chat-panel.tsx`. Reuse that selection state when it already exists; otherwise add the checkboxes and `data-message-id` on `MessageBubble`. Show the action for `owner`, `admin`, and `member` only.
- Store links in `encounter_message_links`: `uuid`, `clinic_id`, `encounter_uuid`, `message_uuid`, `created_at`. Unique `(encounter_uuid, message_uuid)`. Deleting an encounter deletes its links. Deleting a link does not change the message or the encounter text.
- A message may link only to encounters whose `patient_uuid` equals the message `patient_uuid`, including a historical tag. Reject a message with no Patient tag. Reject a selection whose messages do not share one patient tag. One message may link to many encounters, and one encounter may link to many messages.
- The link dialog lists that patient's encounters and the links already present. Saving the checkbox set inserts and deletes link rows only. It does not modify `chief_complaint`, `anamnesis`, `anamnesis_data`, `exam`, `plan`, `diagnoses`, `prescriptions`, or `vas_score`.
- The thread shows «Связано с приёмами · {count}» when the count is greater than zero. The label opens the same dialog. Do not render encounter titles in the message bubble.
- On each patient row in `PatientList` inside `client-context.tsx`, add «Создать приём» linking to `/encounter?patientId={patient_uuid}` and «Запланировать визит» linking to `/schedule?patient={patient_uuid}`. Both keep the patient preselected. These two actions do not read the message selection and do not create link rows.
- Add a separate toolbar action «Подготовить жалобу». It builds one draft from the selected messages' trimmed `body` values, ordered by `occurred_at` then `uuid`, joined with a blank line. The draft contains no dates, sender names, or message ids. The dialog starts empty of prior clinician text because it creates a new encounter. Confirming it calls `POST /patients/{patient_id}/encounters` with `specialty=general`, `type=appointment`, `status=draft`, and `chief_complaint` set to the edited draft, then opens `/encounter?patientId={id}&encounterId={id}`. Cancel creates nothing. This action does not write `encounter_message_links`.
- Disable «Подготовить жалобу» when no selected message has text, with «В выбранных сообщениях нет текста».
- `GET /encounters/{encounter_id}/message-links` returns the linked messages with contact uuid, body, attachment presence, kind, and `occurred_at`. `PUT /encounter-message-links` accepts `{ message_ids, encounter_ids }` and makes those messages link to exactly that encounter set. The patient check runs before any insert or delete.
- `set_contact_client` must not delete or rewrite link rows. Server checks use `request.state.tenant_id`. Viewers stay read-only through `require_clinical_access`.
- `/messages?contact={contact_uuid}&message={message_uuid}` scrolls to `[data-message-id]`. Regenerate `packages/api-contract`.

## Acceptance Criteria
- Linking a tagged message to two encounters of that patient shows «Связано с приёмами · 2» and adds no text to the encounter.
- Linking to an encounter of another patient, or linking an untagged message, is rejected and leaves no row.
- A mixed-patient selection cannot be linked. Unchecking an encounter removes only that link row.
- «Создать приём» opens a new encounter for the context patient. «Запланировать визит» opens the schedule with that patient preselected. Neither action creates a link.
- «Подготовить жалобу» shows the original wording in chronological order, lets the clinician edit it, and saves it only as `chief_complaint` on a new draft encounter. The complaint text has no timestamps or message ids.
- Relinking the contact leaves existing links in place.
- A viewer does not see the link, create, schedule, or complaint actions.

## Dependencies
None

## Files Likely Touched
- `apps/api/src/vetdietderm_api/encounters/models.py`
- `apps/api/src/vetdietderm_api/encounters/schemas.py`
- `apps/api/src/vetdietderm_api/encounters/repository.py`
- `apps/api/src/vetdietderm_api/encounters/router.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/alembic/versions/`
- `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`
- `apps/clinic-web/src/features/inbox/components/encounter-link-dialog.tsx`
- `apps/clinic-web/src/features/inbox/components/client-context.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `apps/clinic-web/src/features/encounters/api.ts`
- `packages/api-contract/`

## Implementation Steps
- [ ] Add `EncounterMessageLink` and an Alembic revision chained from the current single head.
- [ ] Add `GET /encounters/{encounter_id}/message-links` and `PUT /encounter-message-links` with `{ message_ids, encounter_ids }`. Replace the links of those messages with exactly the submitted encounters. Enforce one shared tagged patient and encounter ownership in the clinic.
- [ ] Add `linked_encounter_count` to `ConversationMessageRead`.
- [ ] Build `encounter-link-dialog.tsx` and wire «Связать с приёмом» plus the compact count label. The save handler must not call the encounter PATCH endpoint.
- [ ] Add «Создать приём» and «Запланировать визит» on the inbox patient row.
- [ ] Add the «Подготовить жалобу» dialog, the chronological assembly, and the create-encounter request followed by navigation.
- [ ] Honor the `message` query by scrolling to `[data-message-id]` when that behavior is not already present.
- [ ] Run `pnpm api:generate` and consume the generated types.

## Verification
- Link one message to two encounters of its patient and confirm the count label and two link rows. Open each encounter and confirm complaint, anamnesis, exam, plan, and diagnoses are byte-for-byte unchanged.
- Attempt a cross-patient link and an untagged message. Confirm 422 and no new row.
- Remove one link and confirm the other remains.
- Use «Подготовить жалобу» on two texts and confirm the new encounter complaint is the edited original wording with no timestamps. Confirm no link row was created.
- Use both patient-context actions and confirm the patient id in the destination URL.
- Relink the contact and confirm the link rows remain.
- `uv run --project apps/api alembic heads` prints one head.
- `uv run --project apps/api ruff check apps/api/src/vetdietderm_api/encounters apps/api/src/vetdietderm_api/messaging`
- `pnpm api:check` and `pnpm typecheck` from the repo root.
