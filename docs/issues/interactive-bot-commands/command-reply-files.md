---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: Not Started
complexity: L
criticality: Blocker
---

# Files on a command reply

## Implementation Status
Status: Not Started

## Description
A command reply can include up to five files from the attachment disk. Delivery sends those files in stored order and then the rendered text with the keyboard. A retry sends only the parts Telegram has not accepted, and a later edit of the command does not change messages already queued.

## Requirements
- A command reply stores at most five files, each at most 20 MiB (`CONVERSATION_MAX_BYTES`). Allowed kinds are the staff outbound kinds except voice and audio: JPEG, PNG, WebP, GIF, PDF, Word (`.doc`, `.docx`), Excel (`.xls`, `.xlsx`), TXT, CSV, MP4, and WebM. Reject voice, video notes, and stickers.
- Bytes go through the existing attachment storage (`storage.write_bytes` / `ATTACHMENT_DIR`). Do not add a second file store.
- `POST /clinic-bot/commands/files` accepts one file and returns its id, name, content type, byte size, and kind. Owner and admin only, through the existing `/clinic-bot/` write gate. The command save payload lists those ids in order.
- On save, a reply with neither rendered text nor a file is rejected with `Добавьте текст или файл`. A reply with files and no rendered text is allowed. Buttons alone are not a reply. More than five files returns `К ответу можно прикрепить не более 5 файлов`. An oversize file returns `Файл больше 20 МБ`. A disallowed kind returns `Допустимы изображения JPEG, PNG, WebP и GIF, PDF, документы Word и Excel, TXT, CSV, MP4 и WebM`.
- A command reply is one logical send of ordered parts. Each part is its own `conversation_messages` row with `reply_group` set to the source id and `reply_index` starting at 0. File parts come first, in stored order. The rendered text, when present, is the last part and carries the keyboard.
- When the reply has files and no rendered text, the keyboard is attached to the last file and that file has no caption. Reject the save if that caption would exceed 1024 characters (`Подпись к файлу в Telegram — максимум 1024 символа`). In this cycle the file-only caption is empty.
- When the reply has rendered text, file parts have no caption and no keyboard.
- Copy file bytes onto the conversation message at queue time with a new storage key. Deleting or replacing the command file must not remove or rewrite the queued message.
- The delivery worker sends a part only when every lower `reply_index` in the same `reply_group` and conversation is `sent`. A part already `sent` is not sent again. `unconfirmed` and `failed` keep their current meanings.
- Every part uses `author_label` `Бот клиники`. A disconnected bot, or a bot id that does not match the update, queues no part.
- The staff composer in «Сообщения» still sends one file at a time. This issue does not change that composer.

## Acceptance Criteria
- A reply with five allowed files and text queues five file messages and then one text message with the keyboard. Delivery sends them in that order.
- A reply with files and no text queues the files only, and the last file carries the keyboard and an empty caption.
- A reply with no text and no file is rejected with `Добавьте текст или файл`. A sixth file, a 20 MiB-plus file, and an Ogg voice file are rejected with the Russian details above.
- After Telegram accepts the first two parts, a retry does not send those two again and does send the remaining parts in order.
- Editing the command afterward leaves the already queued bodies, file keys, and keyboard untouched.
- A disconnected bot queues no file part and no text part for a new command.
- The conversation composer still accepts one staff file and still refuses a second file on the same send.

## Dependencies
- `docs/issues/interactive-bot-commands/inline-buttons-and-navigation.md` — the keyboard must exist so a file-only reply can attach it to the last file, and so a text part can carry it after the files.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/models.py`
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/content.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/messaging/delivery.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/router.py`
- `apps/api/alembic/versions/0063_command_reply_files.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/command-file-list.tsx`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Add `0063_command_reply_files.py` with `down_revision = "0062_command_reply_buttons"`. Create `clinic_bot_command_files` (`uuid`, `clinic_id`, `command_uuid` cascade delete, `position`, `storage_key`, `content_type`, `byte_size`, `attachment_kind`, `file_name`) and add nullable `reply_group` and `reply_index` on `conversation_messages`. If that revision id is taken, use the next free id and chain from the current head.
- [ ] Add `POST /clinic-bot/commands/files` on the clinic-bot router. Reuse signature checks from `messaging/content.py`, with the kind list in Requirements. Store bytes with `storage.write_bytes`.
- [ ] On command save, attach the referenced file ids in order, delete storage keys that this save removes when no conversation message still points at them, and apply the empty-reply and five-file rules. Relax the formatted-reply empty-text rejection only when at least one file is present.
- [ ] Change command and callback reply queueing so one reply becomes ordered part rows. Copy each file to a new message storage key. Put `reply_markup` on the text part, or on the last file when there is no text.
- [ ] Extend `send_bot_message` so an attachment request can include `reply_markup`. Extend `_claim_next` so a part is claimed only when every lower index in its group is `sent`.
- [ ] Add `command-file-list.tsx` to the command editor: upload, order, and remove, with the Russian errors from the API shown on the settings screen.
- [ ] Run `pnpm api:generate` at the repo root.
- [ ] Walk through a text-plus-files reply, a file-only reply, a partial retry, and a command edit after send.

## Verification
- Save a command with two PNG files and a short reply. Confirm the queue order is file, file, text-with-keyboard, and that a retry after the first file is `sent` does not upload that file again.
- Save a file-only reply and confirm the keyboard is on the last file and the caption is empty.
- Confirm the empty reply, the sixth file, the oversized file, and the voice file return the Russian details.
- Edit the command after a part is `sent` and confirm that conversation row still has the previous body and file.
- Disconnect the bot, send a command, and confirm no new part is queued.
- In «Сообщения», confirm the composer still sends one staff file.
- Run `pnpm api:check` at the repo root.
