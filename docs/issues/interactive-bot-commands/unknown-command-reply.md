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

# Unknown-command reply

## Implementation Status
Status: Not Started

## Description
The clinic has one optional reply for an unknown exact command. It is off by default. When it is on, that reply uses the same formatted text, buttons, and files as a command, and only an exact `/command` that is not an enabled command of this clinic receives it.

## Requirements
- Store one unknown-command reply per clinic: `enabled` (default false), `reply_document`, rendered `reply_text`, buttons, and up to five files. Use a new `clinic_bot_unknown_replies` row and `clinic_bot_unknown_reply_files`. Do not add it to `clinic_bot_commands` and do not publish it in `setMyCommands`.
- When `enabled` is false, an unknown exact command stays an ordinary inbound message and gets no automatic reply. Keep any saved document, buttons, and files so a later enable restores them.
- When `enabled` is true, the saved reply must pass the same non-empty rule as a command: rendered text or at least one file, the same HTML and link checks, at most 15 buttons and 3 per row, and the same file kinds and 20 MiB limit. Reject an invalid enabled reply with the same Russian details the command save already uses.
- Send it only when the whole inbound message is an exact `/command` (`EXACT_COMMAND.fullmatch`), the optional `@username` is this clinic bot, and the name is not an enabled command of this clinic. A disabled command is unknown. Ordinary text, a command with extra words, and a file-only message get no automatic reply.
- Delivery uses the ordered part sender from the file issue, with `author_label` `Бот клиники`. A disconnected bot queues nothing.
- Owner and admin are the only roles who can save it. Member and viewer cannot.
- The settings screen has a separate control, «Ответ на неизвестную команду», with an off/on switch and the same reply editor, keyboard, and file list. It is not one of the 100 commands.

## Acceptance Criteria
- A new clinic has the unknown reply off. Typing an unknown exact command stores the inbound message and queues no bot reply.
- Turning it on with an empty reply returns the Russian empty-reply detail and leaves the switch off.
- With it on, an unknown exact command, including a disabled command name, queues that reply's text, buttons, and files in stored order.
- Ordinary text, `/command extra`, a message that is only a file, and a command for a different `@username` queue no unknown reply.
- An enabled command still queues its own reply, not the unknown reply.
- A member or viewer cannot save the switch or the reply (`403`).

## Dependencies
- `docs/issues/interactive-bot-commands/command-list.md` — enabled and disabled commands must already be distinct, so a disabled command can fall through as unknown and an enabled command does not.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/models.py`
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/router.py`
- `apps/api/alembic/versions/0065_unknown_command_reply.py`
- `apps/clinic-web/src/features/owner-cabinet/components/unknown-command-settings.tsx`
- `apps/clinic-web/src/app/_components/settings.tsx`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Add `0065_unknown_command_reply.py` with `down_revision = "0064_command_list_flags"`. Create the unknown-reply row and its file table, with `enabled` default false. If that revision id is taken, use the next free id and chain from the current head.
- [ ] Add `GET/PUT /clinic-bot/unknown-command` on the clinic-bot router. Reuse the document, button, and file validators. A disabled save may keep an incomplete draft only when `enabled` is false; an enabled save must satisfy the non-empty rule.
- [ ] In the command intake path, after an exact command misses every enabled command, queue the unknown reply when it is enabled. Do not queue it for non-exact text, extra words, file-only messages, or the wrong bot username.
- [ ] Add `unknown-command-settings.tsx` under the command card in `settings.tsx`, visible to every role that can open settings and editable only for owner and admin.
- [ ] Run `pnpm api:generate` at the repo root.
- [ ] Walk through the off default, a disabled command, an exact unknown command, and the three messages that must stay unanswered.

## Verification
- With the switch off, send `/unknown` and confirm there is no outbound bot row.
- Enable it with an empty document and no file and confirm the Russian empty-reply `422`.
- Enable a one-line reply, send `/unknown` and a disabled command, and confirm both queue that reply.
- Send `здравствуйте`, `/unknown подробности`, and a photo with no text. Confirm none of them queue the unknown reply.
- Send an enabled command and confirm its own reply is queued.
- As a member, confirm `PUT /clinic-bot/unknown-command` returns `403`.
- Run `pnpm api:check` at the repo root.
