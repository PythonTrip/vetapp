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

# Messages to gallery

## Implementation Status
Status: Not Started

## Description
Staff save a compatible inbox attachment, or a selected group of them, into the patient gallery without a second clinical copy of the bytes. The gallery row keeps the source message, sender, and received time, and the message shows that it is already in the gallery.

## Requirements
- Add «Добавить в галерею» on a single message and on the current selection in `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`. Show it only when `org_role` is `owner`, `admin`, or `member`. Viewers can see «В галерее» but cannot save.
- A message is eligible only when it has a stored file, `attachment_kind` is `image` or `pdf`, `attachment_content_type` is one of the keys in `ALLOWED_CONTENT_TYPES` from `apps/api/src/vetdietderm_api/attachments/storage.py`, and `attachment_byte_size` is at most `MAX_ATTACHMENT_BYTES` (8 MiB). Voice, audio, office documents, video, video notes, stickers, animated stickers, unsupported files, and files over 8 MiB stay in the conversation and are not eligible.
- The save dialog requires one patient. Preselect `patient_uuid` when every selected message already has that same Patient tag. When the tag is absent, require a patient chosen from the linked client's animals. When the contact has no `client_uuid`, disable save and show «Сначала привяжите контакт к клиенту».
- Optional fields on that dialog are a clinical caption, an anatomical region from `BODY_REGIONS` in `apps/clinic-web/src/features/encounters/body-regions.ts`, and an encounter that belongs to the chosen patient. Do not collect VAS in this dialog. The encounter choice writes `attachments.encounter_uuid` only. It does not create a message-to-encounter link.
- Saving a message that has no Patient tag sets that message's `patient_uuid` to the chosen patient, using the same client check as `update_message_patient`: the patient must belong to the contact's current client in the same clinic. Do not replace a tag that is already present.
- One request saves the whole selection. Reject the request when the messages belong to more than one contact, more than one clinic, or more than one already-tagged patient. A duplicate of the same source message and patient returns the existing gallery row and does not insert another.
- Store provenance in `gallery_message_sources`: `uuid`, `clinic_id`, `attachment_uuid`, `message_uuid`, `patient_uuid`, `sender_contact_uuid`, `received_at`. `received_at` is the message `occurred_at` copied at save time. Unique constraint on `(message_uuid, patient_uuid)`.
- Give the gallery row its own `storage_key`. Create it with a hard link to the message file under `ATTACHMENT_DIR`. If the hard link cannot be created, copy the bytes. Do not store both rows under one key. `delete_attachment` and the intake cleanup of `message_attachment_change` unlink only the named key, so deleting or replacing the message file leaves the gallery file, and deleting the gallery row leaves the message file.
- Gallery `kind` is `lesion_photo` for an image and `document` for a PDF. Set `owner_visible` and `uploaded_by_owner` to false. Caption, region, and encounter live only on the gallery row. Later edits to either row do not rewrite the other.
- After save, the message shows «В галерее» linking to `/patients/{patient_uuid}?tab=gallery&attachment={attachment_uuid}`. The gallery card shows «Из сообщения» linking to `/messages?contact={contact_uuid}&message={message_uuid}`.
- `set_contact_client` must not delete or rewrite `gallery_message_sources`. Clinic isolation and the patient check run on the server. The existing viewer mutation denial in `require_clinical_access` stays in force.
- Regenerate `packages/api-contract` from FastAPI OpenAPI after the schema change. Do not hand-edit `openapi.json` or `generated.ts`.

## Acceptance Criteria
- An eligible image or PDF opens one save dialog for one message or for a selection. Ineligible files have no save action, and a mixed selection cannot be saved until only eligible messages remain.
- A tagged message preselects that patient. An untagged message requires a patient of the linked client and then carries that Patient tag. A contact without a client cannot be saved.
- Saving the same message for the same patient twice leaves one gallery row. The second response points at that row.
- The gallery file remains readable after the message attachment key is replaced, and the message file remains readable after the gallery row is deleted.
- Caption, region, and encounter on the gallery row do not change the conversation message. A message edit does not change the gallery caption, region, encounter, or provenance.
- «В галерее» opens the patient gallery on that card. «Из сообщения» opens `/messages` on that contact and scrolls to that message.
- Relinking the contact to another client leaves the source row, the gallery row, and the historical Patient tag in place.
- A viewer does not see the save action, and a viewer POST is rejected with the existing observer denial.

## Dependencies
None

## Files Likely Touched
- `apps/api/src/vetdietderm_api/attachments/models.py`
- `apps/api/src/vetdietderm_api/attachments/schemas.py`
- `apps/api/src/vetdietderm_api/attachments/repository.py`
- `apps/api/src/vetdietderm_api/attachments/router.py`
- `apps/api/src/vetdietderm_api/attachments/storage.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/alembic/versions/`
- `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`
- `apps/clinic-web/src/features/inbox/components/gallery-save-dialog.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `apps/clinic-web/src/features/encounters/components/dermatology-gallery.tsx`
- `apps/clinic-web/src/features/encounters/api.ts`
- `packages/api-contract/`

## Implementation Steps
- [ ] Add `GalleryMessageSource` on `attachments` with the columns and unique constraint in Requirements. Add Alembic revision whose `down_revision` is the single current head (`0056_conversation_file_kinds` unless a later head already exists).
- [ ] Add `link_stored_file(source_key) -> str` in `attachments/storage.py`. It creates a new key name, hardlinks the source file, and copies the bytes only when the hard link fails.
- [ ] Add `POST /patients/{patient_id}/attachments/from-messages` with body `message_ids`, optional `caption`, optional `body_region`, and optional `encounter_uuid`. Validate clinic, one contact, client link, patient ownership, encounter ownership, eligibility, and the duplicate key. Set a missing Patient tag inside the same transaction. Return the gallery rows and their source message ids.
- [ ] Extend `ConversationMessageRead` and `AttachmentRead` with the gallery link fields needed by «В галерее» and «Из сообщения»: gallery attachment id and patient id on the message, and source message id, contact id, and `received_at` on the attachment.
- [ ] Add `selectedMessageIds` in `chat-panel.tsx`, a checkbox on each `MessageBubble` (`data-message-id` equal to the message uuid), and the selection toolbar action that opens `gallery-save-dialog.tsx`.
- [ ] Teach `InboxWorkspace` to read the `message` query on `/messages` and scroll the matching `[data-message-id]` into view.
- [ ] On `DermatologyGallery`, read `attachment` from the page query, show «Из сообщения» with the conversation link, and scroll that card into view.
- [ ] Run `pnpm api:generate` from the repo root and use the generated types in the inbox and encounter API modules.

## Verification
- Save one eligible PDF and one eligible image for a tagged patient, then repeat the same save and confirm a single gallery row per message.
- Try voice, sticker, office document, and a file over 8 MiB and confirm the action is absent.
- Save an untagged message after choosing a patient and confirm the message gains that Patient tag. Open the flow with no linked client and confirm the blocking copy.
- Delete the gallery row and confirm the conversation file still opens. Replace the message file through edit intake and confirm the gallery file still opens and its caption is unchanged.
- Relink the contact and confirm the source row still points at the original message and patient.
- Sign in as a viewer and confirm the save control is hidden.
- `uv run --project apps/api alembic heads` prints one head.
- `uv run --project apps/api ruff check apps/api/src/vetdietderm_api/attachments apps/api/src/vetdietderm_api/messaging`
- `pnpm api:check` and `pnpm typecheck` from the repo root.
