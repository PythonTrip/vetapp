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

# Inline buttons and navigation

## Implementation Status
Status: Not Started

## Description
Each command reply can carry an inline keyboard. A button opens another command, an `https` link, or a fixed clinic-request acknowledgement. Command buttons store a stable id, so moving a button does not change what a later press does, and a cycle between two commands is allowed.

## Requirements
- Store buttons on the command as a JSON array. Each button has `id` (UUID), `label`, `row` (zero-based), `order` (zero-based inside the row), and `action`.
- `action` is one of `command`, `url`, or `contact_clinic`. A `command` button stores `command_name`. A `url` button stores `url`. `contact_clinic` stores no target.
- A reply has at most 15 buttons and at most 3 buttons in one row. Save rejects a larger keyboard with `422` and `В ответе не больше 15 кнопок, не больше 3 в одном ряду`.
- The label is 1 to 64 characters and contains no null. Save rejects anything else with `Текст кнопки должен содержать от 1 до 64 символов`.
- A `command` button whose `command_name` is not in the same saved set is rejected with `Кнопка ссылается на команду, которой нет`. `/start` is a valid target. A disabled command is a valid target; do not reject it on save. This issue does not define the disabled-press fallback.
- A `url` must be `https` and must not contain userinfo. Reject it with `Ссылка должна быть https и без логина в адресе`.
- Do not reject a cycle. Command A may open B and B may open A.
- The button `id` is the stable action. Reordering or moving a button to another row keeps the same `id`. `callback_data` is `cmd:` plus the UUID hex without hyphens (36 bytes). Reject a value that would exceed 64 bytes with `Идентификатор кнопки не помещается в Telegram`.
- Build `reply_markup.inline_keyboard` from row and order. `command` and `contact_clinic` use `callback_data`. `url` uses `url` and does not create a callback.
- A `command` press on an enabled target queues that command's current rendered reply from «Бот клиники» (`author_label` `Бот клиники`). It does not create a second contact or conversation.
- A `contact_clinic` press queues one outbound reply with the exact text `Запрос передан клинике. Сотрудник ответит в этом чате.` and does not insert a `visit_requests` row. The client message that held the keyboard is not edited.
- A URL press creates no conversation row. Telegram opens the link itself.
- `consume_callback` returns whether the running scenario handled the callback. Command callbacks run only when it returns false. A `cmd:` value must not match the scenario pattern `{cursor}:{row}:{col}`.
- The same stored update must not queue a second reply. Use idempotency key `callback-reply:{bot_id}:{update_id}` on the queued reply.
- The editor sets the label, the row, and the order. There is no separate back or main-menu button type.

## Acceptance Criteria
- A saved keyboard with 15 buttons and rows of 3 persists ids, labels, rows, and order, and a 16th button or a 4th button in a row returns the Russian limit detail.
- Moving a button to another row keeps its id. A press after the move still performs the original action.
- Saving A → B and B → A succeeds. Pressing the button queues the target command's current reply.
- A missing command name is rejected on save. A button aimed at a disabled command is saved.
- An `https` URL is stored as a URL button. An `http` URL and a URL with userinfo are rejected. A URL press adds no conversation message.
- A `contact_clinic` press queues exactly the fixed acknowledgement, does not edit the previous Telegram message, and does not create a visit request.
- A second delivery of the same callback update does not queue a second acknowledgement or a second command reply.
- A scenario callback of the form `{cursor}:{row}:{col}` is not handled as a command button.

## Dependencies
- `docs/issues/interactive-bot-commands/formatted-command-replies.md` — the reply document and the command save path must exist so the keyboard is saved with the rendered reply.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/models.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/dialog.py`
- `apps/api/alembic/versions/0062_command_reply_buttons.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/command-keyboard-editor.tsx`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Add `0062_command_reply_buttons.py` with `down_revision = "0061_command_reply_documents"`. Add `buttons` JSONB on `clinic_bot_commands`, default `[]`. If that revision id is taken, use the next free id and chain `down_revision` from the current head.
- [ ] Validate the keyboard inside the command save path with the Russian details in Requirements. Preserve client-supplied ids when they are unique UUIDs; assign a new UUID when `id` is absent.
- [ ] When a command reply is queued, attach `reply_markup` built from the saved buttons. Leave URL buttons without `callback_data`.
- [ ] Change `consume_callback` so it returns `True` only when the running scenario handled the callback. In `_consume_update`, when it returns `False` and `callback_data` starts with `cmd:`, resolve the button id and queue the command reply or the fixed acknowledgement.
- [ ] Set `idempotency_key` to `callback-reply:{bot_id}:{update_id}` and rely on the existing unique `(bot_id, update_id)` update row so a repeat delivery does not insert another outbound row.
- [ ] Add `command-keyboard-editor.tsx` to the command fieldset: label, row, order, and action. Include `/start` in the command-target list. Do not add a back or main-menu action.
- [ ] Run `pnpm api:generate` at the repo root.
- [ ] Walk through a cycle, a URL button, a clinic-request press, and a repeated callback.

## Verification
- Save a two-command cycle and press each button once. Confirm each press queues the other command's current text from «Бот клиники».
- Reorder a button, press it, and confirm the action is unchanged.
- Press `contact_clinic` and confirm the exact acknowledgement, no visit-request row, and no edit of the previous message.
- Save a URL button and confirm a press does not add a conversation row.
- Repeat the same callback update and confirm one outbound reply.
- Confirm a 16th button, a fourth button in a row, a bad label, a missing target, and a non-`https` URL each return the Russian `422`.
- Run `pnpm api:check` at the repo root.
