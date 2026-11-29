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

# Add owner text into clinical fields

## Implementation Status
Status: Not Started

## Description
A clinician copies the owner's original wording into complaint, anamnesis, or plan. The copy is a confirmed edit of a merged draft. Exam findings and diagnoses stay untouched, and the source ids are stored outside the clinical text.

## Requirements
- Add «Добавить в жалобы», «Добавить в анамнез», and «Добавить в план» for the current message selection in `chat-panel.tsx`. Show them for `owner`, `admin`, and `member` only. Reuse `selectedMessageIds` when it exists; otherwise add the same checkbox selection and `data-message-id` used by the other inbox actions.
- The three actions are separate from «Связать с приёмом». They must not insert or delete `encounter_message_links`.
- Require every selected message to share one Patient tag. If any message is untagged or the tags differ, block with «Выберите сообщения одного пациента». If none has a non-empty `body`, block with «В выбранных сообщениях нет текста».
- Assemble the owner draft from trimmed bodies ordered by `occurred_at`, then `uuid`, joined with `\n\n`. The assembled string contains no dates, sender labels, message ids, or attachment names.
- The dialog target is one of `chief_complaint`, `anamnesis`, or `plan` on an encounter of that tagged patient. Seed the editable result with the current field value, then a blank line when that value is non-empty, then the assembled draft. The clinician may edit the result before save.
- `POST /encounters/{encounter_id}/owner-text` accepts `field`, `message_ids`, `base_text`, and `confirmed_text`. `field` must be one of those three names. Reject `exam`, `anamnesis_data`, `diagnoses`, `prescriptions`, and `vas_score`. Reject when any message `patient_uuid` differs from the encounter patient. When `base_text` differs from the stored field, return 409 and do not write. On success, set only that field to `confirmed_text`.
- Persist provenance in `encounter_owner_text_inserts`: `uuid`, `clinic_id`, `encounter_uuid`, `field`, `message_uuids`, `assembled_text`, `created_by`, `created_at`. `assembled_text` is the owner draft before the clinician's edit. The clinical column itself stays plain text.
- Put the dialog in `apps/clinic-web/src/features/encounters/components/owner-text-insert-dialog.tsx` so the encounter panel can open it with the encounter id already chosen.
- Server enforcement uses the clinic on the session. Viewers remain unable to POST. Regenerate `packages/api-contract`.

## Acceptance Criteria
- Each of the three actions asks for an encounter and shows the existing field text plus the original owner wording in chronological order. Save changes only the chosen field.
- The stored complaint, anamnesis, or plan does not contain message ids or timestamps. Those ids are present on `encounter_owner_text_inserts`.
- A field that already contains clinician text still contains that text in the seeded draft. A stale `base_text` returns 409 and leaves the stored field unchanged.
- Exam, structured anamnesis data, diagnoses, prescriptions, and VAS are unchanged by the save.
- Running the action does not add or remove an encounter-message link.
- A selection with two different patient tags, or with no text, does not open a writable save.
- A viewer does not see the three actions.

## Dependencies
None

## Files Likely Touched
- `apps/api/src/vetdietderm_api/encounters/models.py`
- `apps/api/src/vetdietderm_api/encounters/schemas.py`
- `apps/api/src/vetdietderm_api/encounters/repository.py`
- `apps/api/src/vetdietderm_api/encounters/router.py`
- `apps/api/alembic/versions/`
- `apps/clinic-web/src/features/encounters/components/owner-text-insert-dialog.tsx`
- `apps/clinic-web/src/features/encounters/api.ts`
- `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`
- `packages/api-contract/`

## Implementation Steps
- [ ] Add `EncounterOwnerTextInsert` and an Alembic revision chained from the current single head. Store `message_uuids` as a UUID array.
- [ ] Add the POST endpoint with the field allow-list, patient check, 409 compare, and provenance insert in one transaction.
- [ ] Build `owner-text-insert-dialog.tsx` with the three entry buttons, encounter picker, seeded textarea, and save call.
- [ ] Mount the three buttons on the inbox selection toolbar. Pass the shared patient id and the selected message ids.
- [ ] Run `pnpm api:generate` and call the endpoint through the generated contract.

## Verification
- Insert two owner messages into a complaint that already says «Осмотр врача». Confirm the saved complaint still begins from that clinician text unless the clinician edited it in the dialog, and confirm exam and diagnoses are unchanged.
- Repeat for anamnesis and plan.
- Save once, change the field in another session, and submit the old `base_text`. Confirm 409 and the newer text remains.
- Confirm the provenance row lists both message uuids and the unedited owner assembly, while the clinical field has no uuids.
- Confirm the link table is unchanged by the insert.
- `uv run --project apps/api alembic heads` prints one head.
- `uv run --project apps/api ruff check apps/api/src/vetdietderm_api/encounters`
- `pnpm api:check` and `pnpm typecheck` from the repo root.
