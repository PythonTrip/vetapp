---
source_prd: docs/prd/2026-11-29_clinical-messaging-integration_prd.md
prd_id: 2026-11-29-clinical-messaging-integration
cycle_id: 2026-11-29-clinical-messaging-integration
cycle_slug: clinical-messaging-integration
project_doc: docs/PROJECT.md
status: Not Started
complexity: M
criticality: High
---

# Gallery to messages

## Implementation Status
Status: Not Started

## Description
Staff send one gallery item, or a selected group, to an owner through the existing conversation composer. The outbound payload contains the edited draft and the file bytes only.

## Requirements
- Add «Отправить владельцу» on one gallery card and on a selected group in `DermatologyGallery`. Show it only for `owner`, `admin`, and `member`.
- Resolve recipients with `GET /clients/{client_id}/messaging-recipients`. A recipient is a clinic contact whose `client_uuid` is that client and whose conversation has an inbound `origin=telegram` message with `bot_id` equal to the current connected clinic bot, the same predicate as `send_contact_message`. Return `bot_connected` and the eligible contacts with `contact_uuid` and `local_name`.
- When `bot_connected` is false, block send with «Подключите бота клиники». When the list is empty, block send with «Контакт ещё не писал текущему боту клиники». When the list has one contact, preselect it. When it has several, require an explicit choice before the composer opens. Do not store a primary messaging contact.
- Opening the composer sets `InboxDraft.text` to an empty editable string and `preparedFiles` to the selected gallery files. Each prepared file is `{ name, contentType, source: "gallery", id }` where `id` is the attachment uuid. The clinician confirms send with the existing Send control. Preparing the draft does not queue a message.
- Extend `POST /contacts/{contact_id}/messages` so one request accepts the current local `file` or one `gallery_attachment_id`, not both. The server loads the gallery bytes from that attachment's `storage_key`, checks the 20 MiB conversation limit, and stores a conversation file through `store_message_file`. The Telegram payload and the stored message body must not include caption, `body_region`, VAS, `encounter_uuid`, source message id, or other gallery metadata.
- A group is sent only after one confirmation. The client then calls the send endpoint once per prepared file, with the draft text on the first request and an empty body on the later requests, each with its own `Idempotency-Key`. Each call creates one queued outbound message. A failed call leaves the already queued messages in the existing delivery states and shows the API error on the composer.
- The gallery row is not deleted or edited by the send. `owner_visible` stays unchanged.
- Viewer mutations remain rejected by `require_clinical_access`. Regenerate `packages/api-contract` after the schema change.

## Acceptance Criteria
- One gallery item and a selected group both open the composer with those files listed and the text still editable. Nothing is queued before Send.
- One eligible contact is preselected. Several eligible contacts require a choice. No eligible contact, or a disconnected bot, blocks the flow with the Russian reason above.
- The sent conversation messages contain the file bytes and the draft text only. Caption, anatomical region, VAS, encounter link, and source ids are absent from the outbound message body and file name metadata.
- Each prepared file becomes its own queued message. Retry and delivery status stay on the existing message bubble.
- The gallery card is unchanged after send.
- A viewer does not see «Отправить владельцу».

## Dependencies
None

## Files Likely Touched
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/content.py`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/encounters/components/dermatology-gallery.tsx`
- `apps/clinic-web/src/features/encounters/api.ts`
- `packages/api-contract/`

## Implementation Steps
- [ ] Add `GET /clients/{client_id}/messaging-recipients` using the connected-bot and inbound-message predicate from `send_contact_message`.
- [ ] Accept `gallery_attachment_id` on `POST /contacts/{contact_id}/messages`. Load the gallery bytes, reject a request that also uploads `file`, and store the outbound file without gallery metadata.
- [ ] Extend `InboxDraft` with `preparedFiles`. Update `draftFingerprint` and the composer file list so a prepared gallery file is shown, removable, and sent through `gallery_attachment_id`.
- [ ] Add selection and «Отправить владельцу» to `DermatologyGallery`. Preselect the only recipient, require a choice when several exist, and call `setDraft` for the chosen contact before navigating to `/messages?contact={contact_uuid}`.
- [ ] On Send, issue one idempotent request per prepared file, putting the edited text on the first request only.
- [ ] Run `pnpm api:generate` and point the clinic API modules at the generated types.

## Verification
- Send one JPEG and a selected JPEG plus PDF. Confirm one queued message per file, the text only on the first, and no caption or region in the stored message body.
- Use a client with one eligible contact, then two, then none. Confirm preselect, required choice, and the block reason.
- Disconnect the clinic bot and confirm «Подключите бота клиники» before any queue write.
- Reload the gallery card and confirm caption, region, VAS, and encounter link are unchanged.
- `uv run --project apps/api ruff check apps/api/src/vetdietderm_api/messaging`
- `pnpm api:check` and `pnpm typecheck` from the repo root.
