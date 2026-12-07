---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: Not Started
complexity: M
criticality: Blocker
---

# Inbox record of replies and presses

## Implementation Status
Status: Not Started

## Description
«Сообщения» shows the command reply that delivery accepted and a compact line for each command or clinic-request press. Navigation does not ask staff to answer. A clinic-request press makes the conversation unread with the existing unread rule. A press whose target is gone still leaves a line and a short fallback to `/start`.

## Requirements
- A command reply already queued as conversation parts appears in the open thread from «Бот клиники», with the existing delivery states. The stored body and files are the payload handed to Telegram for the parts that exist. Do not mark those bot parts unread. `_unread_conversations` in `apps/api/src/vetdietderm_api/messaging/read_state.py` already ignores outbound `Бот клиники` rows; keep that predicate.
- A `command` or `contact_clinic` press adds one compact system line to that conversation. The line names the button and the action:
  - command: `Кнопка «{label}»: открыта команда /{command_name}`
  - contact clinic: `Кнопка «{label}»: запрос передан клинике`
  - the button id no longer exists: `Кнопка: раздел больше недоступен`
- Represent the line as an outbound `conversation_messages` row with `origin = telegram`. Navigation lines and the missing-button line use `author_label` `Бот клиники`, so they do not mark the conversation unread. The clinic-request line uses `author_label` `Запрос клиента`, so the existing unread predicate counts it. Do not add a visit request and do not add an unread table.
- In `message-bubble.tsx`, render a row as a single muted line when `author_label` is `Запрос клиента` or when `author_label` is `Бот клиники` and `body` starts with `Кнопка «` or `Кнопка:`. Other bot replies stay normal bubbles.
- A press whose stored target is missing, disabled, or no longer a command still writes the system line, then queues a normal bot reply: body `Этот раздел больше недоступен.` and one `command` button to `/start`. That fallback uses `author_label` `Бот клиники`.
- A URL press writes no system line.
- A second delivery of the same callback writes no second line and no second acknowledgement. Use idempotency key `callback-line:{bot_id}:{update_id}` for the system line. The acknowledgement key from the button issue stays the reply boundary.
- A new press of the same button is a new request: a new callback update writes a new line. For `contact_clinic`, it also queues the fixed acknowledgement again.
- Staff who can already read «Сообщения», including viewers, can read the new bot parts and system lines. This issue does not add a send control.

## Acceptance Criteria
- After delivery marks a command text part and its files `sent`, the thread shows those parts from «Бот клиники» and the conversation does not become unread from those parts alone.
- A command press adds one muted line with the button label and `/command` name, and the unread badge does not increase.
- A `contact_clinic` press adds one muted line with the button label, the conversation becomes unread for staff who have not read it, and no `visit_requests` row is created.
- A press of a missing, disabled, or deleted command target still adds the system line and the fallback text with one button aimed at `/start`.
- A URL press adds no system line.
- Delivering the same callback update twice leaves one system line and one acknowledgement.
- A viewer can open the thread and see the bot parts and the system lines.

## Dependencies
- `docs/issues/interactive-bot-commands/command-list.md` — accepted reply parts, button presses, and the enabled flag must exist so a disabled target can be recorded and answered with the fallback.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/messaging/read_state.py`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`
- `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`

## Implementation Steps
- [ ] In the command callback handler, insert the system line in the same transaction as the reply or fallback. Set the author labels in Requirements. Set `idempotency_key` to `callback-line:{bot_id}:{update_id}`.
- [ ] When the target command is missing, disabled, or not a command, still insert the line, then queue the fallback body and a single `command` button to `/start` with `author_label` `Бот клиники`.
- [ ] Leave URL buttons without a system line. Do not insert into `visit_requests`.
- [ ] Confirm `_unread_conversations` still excludes `Бот клиники` and includes an outbound row whose `author_label` is `Запрос клиента`. Do not add a new unread column.
- [ ] Update `message-bubble.tsx` so the two system-line shapes render as one muted line. Leave other «Бот клиники» bubbles as they are.
- [ ] Walk through a sent file-and-text reply, a command press, a clinic-request press, a disabled target, a repeated callback, and a viewer read.

## Verification
- Send a command that has one file and text. After both parts are `sent`, open «Сообщения» and confirm both parts are visible and the conversation is not unread solely because of them.
- Press a command button and confirm one muted line and an unchanged unread count.
- Press `contact_clinic` and confirm the muted line, an unread conversation, the fixed acknowledgement, and no visit request.
- Disable the target command, press the old button, and confirm the system line plus `Этот раздел больше недоступен.` with a `/start` button.
- Redeliver the same callback and confirm the line count stays one.
- Sign in as a viewer and confirm the thread shows the new lines and has no send action added by this issue.
