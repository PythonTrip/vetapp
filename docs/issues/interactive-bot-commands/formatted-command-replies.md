---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: In Progress
complexity: L
criticality: Blocker
---

# Formatted command replies

## Implementation Status
Status: In Progress

## Description
The command editor stores each reply as a structured document and the server renders it to a safe Telegram HTML subset. A document with no marks is still sent as ordinary text, and replies already stored as plain `reply_text` keep the same characters.

## Requirements
- Extend `BotCommand` in `apps/api/src/vetdietderm_api/owners/schemas.py` with a required `reply_document` object. Keep `reply_text` as the rendered payload that delivery already queues. The document schema is:
  - `version`: integer `1`
  - `blocks`: array of paragraphs
  - each paragraph has `text` (string) and `quote` (boolean)
  - each paragraph has `marks`: array of `{start, end, type}` where `type` is `bold`, `italic`, `underline`, or `link`
  - a `link` mark also has `href`
- Render only these Telegram HTML tags: `<b>`, `<i>`, `<u>`, `<blockquote>`, and `<a href="...">`. Escape `&`, `<`, and `>` in text. Join paragraphs with `\n`. A quoted paragraph is wrapped in `<blockquote>`.
- A list is a paragraph whose text already begins with a marker the editor inserted (`• ` or `1. `). Do not emit a list tag.
- When the document has no marks and no quoted paragraph, the rendered payload is the plain paragraph text and the outbound message leaves parse mode unset. Otherwise the payload is the HTML string and the outbound message sets parse mode to `HTML`.
- Add nullable `body_parse_mode` on `conversation_messages`, limited to `HTML` or null. `send_bot_message` in `apps/api/src/vetdietderm_api/owners/telegram.py` sends `parse_mode: HTML` only when that field is `HTML`.
- Migrate every existing `clinic_bot_commands.reply_text` into one paragraph with that same text, no marks, and `quote: false`. Do not change the stored characters.
- `PUT /clinic-bot/commands` rejects, with a Russian `422` detail and no secret in the body:
  - a document that renders to empty or whitespace: `Ответ не может быть пустым`
  - a document the renderer cannot represent (unknown version, unknown mark, inverted offsets, overlapping marks): `Ответ не удаётся показать в Telegram`
  - a link whose scheme is not `https` or whose URL contains userinfo: `Ссылка должна быть https и без логина в адресе`
  - a rendered payload longer than `TELEGRAM_TEXT_LIMIT` (4096): `Ответ не помещается в одно сообщение Telegram`
- Staff never type or see an HTML source field. The editor is a toolbar over the document: bold, italic, underline, blockquote, link, and a list marker. Do not add a rich-text package.
- `POST /clinic-bot/commands/preview` accepts one document, does not write a command or a conversation, and returns the rendered payload plus `parse_mode` (`HTML` or null). The settings editor shows a visual preview of the document after this call succeeds, before save.
- Owner and admin remain the only roles who can preview or save. The existing `require_bot_admin` gate on non-read `/clinic-bot/` routes stays in force.
- This issue does not add buttons, files, the 100-command cap, or the unknown-command reply. Empty-text rejection stays until the file issue allows a file-only reply.

## Acceptance Criteria
- Saving a document with bold, italic, underline, a blockquote, and an `https` link queues one outbound body of escaped Telegram HTML and `body_parse_mode = HTML`.
- Saving a document with no marks and no quote queues the same characters as ordinary text and leaves `body_parse_mode` null. Delivery calls `sendMessage` without `parse_mode`.
- A command that existed only as `reply_text` loads as one paragraph with those characters and no marks, and a send still uses those characters.
- Empty text, a non-`https` link, a link with userinfo, an unrenderable document, and a rendered payload over 4096 characters each return `422` with the Russian detail above.
- The settings screen shows the toolbar and the visual preview, and has no field where staff type HTML tags.
- A member or viewer `PUT` or preview `POST` returns `403`.

## Dependencies
The shipped command store and editor already exist: `clinic_bot_commands`, `GET/PUT /clinic-bot/commands` in `apps/bot_builder/src/vetdietderm_bot_builder/router.py`, and `send_bot_message`. Alembic head before this cycle is `0060_clinic_bot_flows`. No other issue in this cycle.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/models.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/router.py`
- `apps/api/alembic/versions/0061_command_reply_documents.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/command-reply-editor.tsx`
- `packages/api-contract/src/generated.ts`
- Existing command payloads in `apps/api/tests/integration/postgres/test_conversation_intake.py` and `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.test.tsx`

## Implementation Steps
- [ ] Add `0061_command_reply_documents.py` with `down_revision = "0060_clinic_bot_flows"`. Add `reply_document` JSONB on `clinic_bot_commands`, backfill one plain paragraph from `reply_text`, then set the column not null. Add nullable `body_parse_mode` on `conversation_messages` with a check that it is null or `HTML`. If `0061` is already taken, pick the next free revision id and set `down_revision` to the current head.
- [ ] Add a renderer module used by `validated_commands` and by the preview route. Apply the Russian `422` details listed above. Keep the current name, menu-label, builtin, and length checks in `validated_commands`.
- [ ] On save, persist `reply_document` and the rendered payload in `reply_text`. When `_queue_command_reply` copies the reply, copy that payload into `body` and set `body_parse_mode` only for HTML.
- [ ] Teach `send_bot_message` to pass `parse_mode: HTML` only when the queued message has `body_parse_mode = HTML`.
- [ ] Add `POST /clinic-bot/commands/preview` on the clinic-bot router so `/clinic-bot/commands/preview` and `/v1/staff/clinic-bot/commands/preview` both exist. It validates and returns the payload without writing.
- [ ] Replace the reply textarea in `bot-commands-settings.tsx` with `command-reply-editor.tsx`: toolbar actions edit the document, a successful preview renders the formatted message, and save sends `reply_document`.
- [ ] Run `pnpm api:generate` at the repo root and update existing command payloads so they include a plain `reply_document`.
- [ ] Walk through the acceptance criteria on the settings screen and with one queued reply.

## Verification
- In «Настройки», as an owner, format a reply, confirm the preview shows the formatting, save, and confirm the queued conversation body matches the HTML rules above.
- Save an unformatted reply and confirm the queued body has the same characters and no parse mode.
- Open a command migrated from plain `reply_text` and confirm the wording is unchanged.
- Submit the five rejected documents and confirm each Russian `422`.
- Sign in as a member and confirm preview and save return `403`.
- Run `pnpm api:check` at the repo root.
