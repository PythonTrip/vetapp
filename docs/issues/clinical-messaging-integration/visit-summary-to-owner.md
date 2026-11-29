---
source_prd: docs/prd/2026-11-29_clinical-messaging-integration_prd.md
prd_id: 2026-11-29-clinical-messaging-integration
cycle_id: 2026-11-29-clinical-messaging-integration
cycle_slug: clinical-messaging-integration
project_doc: docs/PROJECT.md
status: Not Started
complexity: L
criticality: High
---

# Send visit summary to owner

## Implementation Status
Status: Not Started

## Description
A completed encounter can send a patient-facing summary through the existing composer. The file that was previewed is the file that is sent, and later edits to the encounter do not rewrite it.

## Requirements
- Show «Отправить владельцу» on `EncounterWorkspace` only when the open encounter `status` is `completed` and the role is `owner`, `admin`, or `member`.
- The clinician chooses any combination of these sections: «Заключения» from `diagnoses`, «План лечения» from `plan`, «Назначения» from `prescriptions` (`name`, `dosage`, `frequency`, `duration`, `instructions`), and individual gallery attachments whose `encounter_uuid` is this encounter. At least one section with content or one attachment is required. Empty included sections are omitted from the document.
- Do not offer complaint, anamnesis, exam, VAS, anatomical region, gallery caption, or message-source fields as outbound content. Attachment bytes are sent as files. Their clinical metadata is not written into the document or the message body.
- Preview builds a PDF with `fpdf2`, added by `uv add fpdf2` in `apps/api`. Snapshot the chosen section text and the chosen attachment ids into `visit_summary_artifacts` at preview time: `uuid`, `clinic_id`, `encounter_uuid`, `storage_key`, `content_type` `application/pdf`, `byte_size`, `sections` JSON, `attachment_uuids`, `created_by`, `created_at`, nullable `sent_message_uuid`. Store the PDF under a new `ATTACHMENT_DIR` key. A later encounter edit must not change that file.
- Changing the selection creates a new unsent artifact. It does not overwrite an artifact whose `sent_message_uuid` is set.
- Recipient rules match gallery send. Use `GET /clients/{client_id}/messaging-recipients` when that route exists; otherwise add it with the same predicate as `send_contact_message`. One eligible contact is preselected, several require a choice, none blocks with «Контакт ещё не писал текущему боту клиники», and a disconnected bot blocks with «Подключите бота клиники».
- After preview, open the existing `Composer` with an editable draft and `preparedFiles` entries for the artifact PDF (`source: "visit-summary"`, `id` is the artifact uuid, name `visit-summary.pdf`) and for each selected gallery attachment (`source: "gallery"`). Do not queue anything on preview.
- Send stays on the existing confirmation control. The PDF request passes `visit_summary_artifact_id` to `POST /contacts/{contact_id}/messages`. The server attaches the stored PDF bytes and sets `sent_message_uuid` on first successful queue. It must not render the PDF again from the encounter. Selected gallery files use `gallery_attachment_id` when that field exists, or the same one-file queued-message behavior. One confirmation sends the PDF and each selected attachment as separate queued messages, with the draft text on the PDF message only.
- If the stored PDF or a selected attachment file is missing, reject send with «Сначала обновите предпросмотр» and do not mark the artifact sent.
- Viewer POST remains denied. Regenerate `packages/api-contract`.

## Acceptance Criteria
- The action is absent on draft and in-progress encounters and visible on a completed encounter for a writing role.
- Preview shows the PDF built from the selected conclusions, plan, prescriptions, and attachment names only. Unselected clinical fields are absent from the file.
- Editing the encounter after preview does not change the stored PDF bytes. Send queues those stored bytes.
- Send is impossible without a recipient and a connected bot. The composer Send control is the only action that queues messages.
- A second send after the artifact is marked sent does not replace the stored PDF. A new selection creates a new artifact.
- The queued PDF message body is only the clinician's draft. Gallery caption, region, and VAS are not in that body.
- A viewer does not see the action.

## Dependencies
None

## Files Likely Touched
- `apps/api/pyproject.toml`
- `apps/api/uv.lock`
- `apps/api/src/vetdietderm_api/encounters/models.py`
- `apps/api/src/vetdietderm_api/encounters/schemas.py`
- `apps/api/src/vetdietderm_api/encounters/repository.py`
- `apps/api/src/vetdietderm_api/encounters/router.py`
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/alembic/versions/`
- `apps/clinic-web/src/app/_components/encounter-workspace.tsx`
- `apps/clinic-web/src/features/encounters/components/visit-summary-dialog.tsx`
- `apps/clinic-web/src/features/encounters/api.ts`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `packages/api-contract/`

## Implementation Steps
- [ ] Add `fpdf2` with `uv add fpdf2` from `apps/api`.
- [ ] Add `VisitSummaryArtifact` and an Alembic revision chained from the current single head.
- [ ] Add `POST /encounters/{encounter_id}/visit-summary/preview`. Require `status=completed`, at least one non-empty selection, and write the PDF plus the section snapshot.
- [ ] Add `GET /encounters/{encounter_id}/visit-summary/{artifact_id}/file` for the preview bytes.
- [ ] Accept `visit_summary_artifact_id` on `POST /contacts/{contact_id}/messages`, attach the stored PDF, and set `sent_message_uuid` once.
- [ ] Add the recipients route when it is not already present.
- [ ] Build `visit-summary-dialog.tsx` with the section checkboxes, attachment checklist, preview, recipient choice, and handoff to `Composer` through `preparedFiles`.
- [ ] Mount «Отправить владельцу» on the completed encounter only.
- [ ] Run `pnpm api:generate` and use the generated types.

## Verification
- Complete an encounter with diagnoses, a plan, one prescription, and one linked gallery image. Preview a selection that excludes the plan. Confirm the PDF contains the diagnoses and prescription and omits the plan, complaint, and exam.
- Edit the plan after preview and confirm the stored PDF bytes are unchanged. Send and confirm the queued file matches the preview.
- Confirm no message is queued by the preview request.
- Repeat with two eligible contacts and confirm a choice is required. Repeat with the bot disconnected and confirm the block.
- Sign in as a viewer on a completed encounter and confirm the action is hidden.
- `uv run --project apps/api alembic heads` prints one head.
- `uv run --project apps/api ruff check apps/api/src/vetdietderm_api/encounters apps/api/src/vetdietderm_api/messaging`
- `pnpm api:check` and `pnpm typecheck` from the repo root.
