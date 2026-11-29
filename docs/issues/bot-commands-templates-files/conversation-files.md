---
source_prd: docs/prd/2026-11-28_bot-commands-templates-files_prd.md
prd_id: 2026-11-28-bot-commands-templates-files
cycle_id: 2026-11-28-bot-commands-templates-files
cycle_slug: bot-commands-templates-files
project_doc: docs/PROJECT.md
status: Done
complexity: L
criticality: High
---

# Conversation files

## Implementation Status
Status: Done

## Description
One conversation message still holds at most one file, on the existing attachment disk. The conversation limit rises to 20 MiB, and voice, audio, office documents, ordinary video, circles, and stickers are stored and shown. The patient gallery and visit-request files stay at 8 MiB. Staff do not send circles or stickers.

## Requirements
- Add `CONVERSATION_MAX_BYTES = 20 * 1024 * 1024` and use it only for conversation intake and staff send. Leave `MAX_ATTACHMENT_BYTES` in `apps/api/src/vetdietderm_api/attachments/storage.py` at 8 MiB. `apps/api/src/vetdietderm_api/attachments/repository.py`, `apps/api/src/vetdietderm_api/visits/service.py`, and `apps/api/src/vetdietderm_api/owners/uploads.py` keep that 8 MiB gallery and visit-request limit.
- A conversation file over 20 MiB, or outside the lists below, still creates the message, sets `unsupported_attachment`, stores no bytes, and shows that a file arrived. Telegram GIFs (`animation`), locations, contacts, polls, and any other type outside the lists stay unstored.
- Store and let staff send these kinds from the existing composer, still one file per message. The server, not the browser, decides what may be stored.
  - `image`: JPEG, PNG, WebP, GIF, sent with `sendPhoto`. Existing image and PDF signature checks stay.
  - `pdf`: PDF, sent with `sendDocument`.
  - `voice`: an Ogg/Opus file (`.ogg`, `.opus`, `audio/ogg`), sent with `sendVoice`. Accept an `OggS` payload.
  - `audio`: MP3 and M4A, sent with `sendAudio`.
  - `document`: Word (`.doc`, `.docx`), Excel (`.xls`, `.xlsx`), plain text, and CSV, sent with `sendDocument` under the original file name. `.doc` starts with the OLE header `D0 CF 11 E0`. `.docx` and `.xlsx` are ZIP payloads. Text and CSV have no binary signature; accept the declared type or extension within the size limit.
  - `video`: MP4 and WebM, sent with `sendVideo`. A video caption remains `body`, as a photo caption does today.
- Store these when the owner sends them. The composer does not offer them, and there is no in-browser recorder and no sticker picker.
  - `video_note`: a Telegram video note, played as a round video and available to download.
  - `sticker`: a static or video sticker, shown in the thread.
  - `animated_sticker`: an animated `.tgs` sticker, stored and available to download, with no animation player.
- Persist `attachment_kind` and `attachment_file_name` on `conversation_messages`. Kind is one of `image`, `pdf`, `voice`, `audio`, `document`, `video`, `video_note`, `sticker`, `animated_sticker`. Documents use the Telegram `file_name` or the staff upload name. Pass kind and file name into `send_bot_message` so delivery chooses `sendPhoto`, `sendDocument`, `sendVoice`, `sendAudio`, or `sendVideo`. A queued `video_note`, `sticker`, or `animated_sticker` is not a staff send; if one is queued outbound, fail that row with a Russian delivery error instead of uploading it.
- Inbound bytes still come from `download_bot_file`, with `max_bytes` set to `CONVERSATION_MAX_BYTES`. Read `voice`, `audio`, `video`, `video_note`, `sticker`, and allowed `document` objects from the Telegram message. Keep using the largest photo size that fits. A sticker with `is_animated` is `animated_sticker`; a sticker with `is_video` is `sticker`; any other sticker is `sticker`.
- The thread plays voice, audio, and video and offers download. A document shows its file name and can be downloaded. A video note plays in a round frame and can be downloaded. A static or video sticker is shown. An animated sticker offers download only. Image and PDF rendering stay as they are. A missing file still says the attachment is unavailable, in Russian.
- The conversation list preview keeps today's rule when the message has text: show that text. When it has no text, use «Голосовое», «Аудио», «Видео», «Кружок», or «Стикер» for voice, audio, video, video note, and either sticker kind. A document previews as its file name, or «Документ» when the name is missing. Image and PDF stay «Изображение» and «PDF». An unstored file stays «Файл не сохранён».
- A conversation file is not copied into the patient gallery. Staff attach a file; they do not record voice, video, or a circle in the browser. The composer accept list is the outbound extensions only: `jpg`, `jpeg`, `png`, `webp`, `gif`, `pdf`, `ogg`, `opus`, `mp3`, `m4a`, `doc`, `docx`, `xls`, `xlsx`, `txt`, `csv`, `mp4`, `webm`. Reject anything else, and a file over 20 MiB, in Russian before send. The staff-facing size error is «Файл больше 20 МБ».
- Update `conversation_preview` and the latest-message query so kind and file name are available. Expose both fields on `ConversationMessageRead`.

## Acceptance Criteria
- An inbound voice, mp3, docx, mp4, video note, static sticker, and `.tgs` sticker at or under 20 MiB are stored once. The thread plays voice, audio, video, and the round video note, shows the document name and the static sticker, and offers `.tgs` as a download without playing it.
- The same types can be sent by a write-role staff member from the composer except the video note and both sticker kinds, which are absent from the file picker. Telegram receives voice as `sendVoice`, mp3 as `sendAudio`, a document under its file name as `sendDocument`, and mp4 as `sendVideo`.
- A conversation file of 20 MiB is stored. A conversation file of one byte over 20 MiB creates the message, stores no bytes, and previews as «Файл не сохранён». A gallery upload and a visit-request upload still reject a file over 8 MiB.
- A document with no text previews as its file name. A voice message with no text previews as «Голосовое». An image with no text still previews as «Изображение». A video caption is the message text in the thread and in the list.
- A Telegram GIF, a location, and a second file on a message that already has one stored file do not gain a second stored object. The composer has no record button and no sticker picker.

## Dependencies
Existing conversation attachment columns from `0049_conversation_attachments`, disk storage in `apps/api/src/vetdietderm_api/attachments/storage.py`, intake in `apps/api/src/vetdietderm_api/messaging/content.py`, and outbound send in `apps/api/src/vetdietderm_api/owners/telegram.py`. No other issue in this cycle. Chain the Alembic revision from the current head, `0053_conversation_read_states`, or from a later head already on the branch.

## Files Likely Touched
- `apps/api/alembic/versions/` — new revision after the current head
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/content.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/messaging/delivery.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`
- `apps/clinic-web/src/features/inbox/chat.test.tsx` — the assertion that rejects a file one byte over 8 MiB
- `apps/api/tests/unit/test_inbox_preview.py`
- `packages/api-contract/`
- `docs/PROJECT.md` — the 8 MiB conversation-file sentence
- Do not change the 8 MiB checks in `apps/api/src/vetdietderm_api/attachments/repository.py`, `apps/api/src/vetdietderm_api/visits/service.py`, or `apps/api/src/vetdietderm_api/owners/uploads.py`

## Implementation Steps
- [x] Add an Alembic revision chained from the current head. Add nullable `attachment_kind` and `attachment_file_name` on `conversation_messages`. Constrain `attachment_kind` to `image`, `pdf`, `voice`, `audio`, `document`, `video`, `video_note`, `sticker`, and `animated_sticker`.
- [x] Add `CONVERSATION_MAX_BYTES` in `apps/api/src/vetdietderm_api/messaging/content.py`. Point conversation reads and staff validation at it. Leave `MAX_ATTACHMENT_BYTES` and the gallery, visit-request, and owner-upload callers unchanged.
- [x] Extend `validate_staff_composition` to accept the outbound kinds, check the signatures listed above, require a file name for documents, and reject other types and files over 20 MiB in Russian. Map each accepted upload to `attachment_kind`.
- [x] Extend `load_telegram_file` to download an allowed inbound file up to 20 MiB, including voice, audio, video, video note, sticker, animated sticker, and the document list. Leave `animation` and every unnamed type unstored.
- [x] Write kind, content type, byte size, and file name on the message in intake and in the staff send path in `messaging/router.py`. Keep one file per message.
- [x] Change `send_bot_message` and `_deliver` to select `sendPhoto`, `sendDocument`, `sendVoice`, `sendAudio`, or `sendVideo` from `attachment_kind`, and to send a document with `attachment_file_name`. Fail an outbound `video_note`, `sticker`, or `animated_sticker` with a Russian error.
- [x] Extend `conversation_preview` and `_latest_message_rows` with kind and file name. Return the Russian labels from the requirements when the message has no text.
- [x] Add `attachment_kind` and `attachment_file_name` to `ConversationMessageRead` and regenerate `packages/api-contract`.
- [x] In `composer.tsx`, raise the client limit to 20 MiB, accept only the outbound extensions, and show «Файл больше 20 МБ» or the existing type rejection. Do not add a recorder or a sticker control.
- [x] In `message-bubble.tsx`, play voice, audio, and video, play a video note in a round frame, show a static or video sticker, show a document name, and offer download. Render `animated_sticker` as a download without a player.
- [x] Update `chat.test.tsx` so the oversized conversation file is one byte over 20 MiB, and update `test_inbox_preview.py` so an empty-text voice preview is «Голосовое» and a nameless document preview is «Документ».
- [x] Update the `docs/PROJECT.md` sentence that says a conversation file is an 8 MiB image or PDF, so it describes the 20 MiB conversation allow-list and the unchanged 8 MiB gallery and visit-request limits.
- [x] Walk through the acceptance criteria with one inbound file of each new kind and one staff send of each outbound kind. Confirm a gallery upload over 8 MiB is still rejected.

## Verification
- Store an inbound `voice`, `document` with a file name, `video`, `video_note`, and `animated_sticker` at 20 MiB or less. Confirm bytes exist only for those rows and the thread matches the play, show, and download rules above.
- Send one staff MP3, one DOCX, and one MP4. Confirm `send_bot_message` uses `sendAudio`, `sendDocument` with the DOCX name, and `sendVideo`. Confirm the composer file input does not list a sticker or a circle.
- Submit a conversation file of `CONVERSATION_MAX_BYTES + 1` and confirm `unsupported_attachment` is set and no storage key is written. Submit a gallery file of `MAX_ATTACHMENT_BYTES + 1` and confirm it is still rejected at 8 MiB.
- Open the conversation list and confirm a textless voice previews as «Голосовое» and a named textless document previews as its file name.
- Run `pnpm --dir apps/clinic-web typecheck` and `pnpm --dir packages/api-contract check:generated`.

## Verification Results

Status is `limited`. The isolated PostgreSQL suite and inbox and gallery checks passed (41 tests). The visit-request upload service rejected 8 MiB plus one byte. Clinic Web passed type checking and lint, with 120 Vitest tests passed and 2 expected failures. The generated API contract and API client types passed. The pnpm launcher could not download its pinned release, so the JavaScript checks ran through the same package scripts via npm.

Telegram transport was verified with synthetic responses, and media elements were verified in the web test suite. Live Telegram delivery and native playback remain unverified. Telegram caps `sendPhoto` at 10 MB and documents MPEG-4 support for `sendVideo`. Verify delivery of WebM and the public upload path before closing cycle #15. [Telegram Bot API](https://core.telegram.org/bots/api#sendphoto) [Video method](https://core.telegram.org/bots/api#sendvideo)
