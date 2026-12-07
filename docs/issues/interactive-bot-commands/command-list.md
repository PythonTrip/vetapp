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

# Command list

## Implementation Status
Status: Not Started

## Description
A clinic stores up to 100 commands, including `/start`, `/help`, hidden commands, and disabled commands. Enabled and menu visibility are separate. The Telegram menu receives only enabled visible commands, in the stored order. Duplicate makes a disabled hidden copy, and delete is blocked while another command's button still points at the target.

## Requirements
- Raise the cap in `validated_commands` from `/start`, `/help`, and ten extra commands to 100 commands in total. Reject 101 with `Можно сохранить не более 100 команд`.
- Add `enabled` and `show_in_menu` booleans on `clinic_bot_commands`. Existing rows migrate as enabled and visible.
- `/start` and `/help` are always enabled and cannot be deleted or disabled. Reject those edits with `Команды /start и /help всегда включены и их нельзя удалить`. Their `show_in_menu` flag can be turned off.
- A hidden enabled command is omitted from `setMyCommands` and still answers when the client types it or presses a button that targets it. A disabled command does not answer as itself on the command path. Leave the running-scenario entry check unchanged: it still compares flow entries with the saved command names, not with the enabled subset.
- Menu description is required only when `show_in_menu` is true, and it stays 1 to 256 characters. A hidden command may have an empty description. A visible command with an empty description returns `Название в меню должно содержать от 1 до 256 символов`.
- `publish_menu` sends only enabled and visible commands, in `sort_order`. An empty filtered menu is published as an empty command list. A failed Telegram menu update still keeps the saved rows and sets `command_menu_status` to `failed`.
- Stop pinning `/start` and `/help` to the first positions. The submitted order is the stored order.
- The editor searches by name and menu description and filters to all, enabled, disabled, in the menu, or hidden. Search and filter do not reorder the array that save sends. Reorder actions change that full stored order even when a filter hides other rows.
- Duplicate copies `reply_document`, files (new storage keys), and buttons (new button ids, same targets) into a new command. The copy is `enabled: false` and `show_in_menu: false`. The server assigns the next free name by appending `_2`, `_3`, and so on, trimmed so the name still matches `^[a-z0-9_]{1,32}$`. If no unique name fits, return `Не удалось подобрать уникальное имя копии`.
- Delete is refused while any button on another command has `action: command` and `command_name` equal to the target. Return `422` with `Команду нельзя удалить: на неё ссылаются` followed by those command names with a leading slash, in stored order. Disable does not remove those buttons. Deleting an unreferenced command does not update `conversation_messages`.
- Command names stay Latin letters, digits, and underscore, 1 to 32 characters. `/start` and `/help` cannot be reused as an extra command.

## Acceptance Criteria
- A clinic can save 100 commands and cannot save 101. The old extra-10 cap is gone.
- `/start` and `/help` cannot be removed or disabled. Each can be hidden from the menu and still answers to a typed command.
- A hidden enabled command is absent from the published menu and still queues its reply when typed. A disabled command does not queue its own reply.
- The published menu lists only enabled visible commands in stored order. After a failed `setMyCommands`, the saved commands remain and the settings screen shows `Меню Telegram не обновлено`.
- Search and filter change only the visible rows. Saving after a search sends the full stored order.
- Duplicate creates one disabled hidden command with the same reply, files, and button actions, and a new unique name.
- Delete of a command that is the target of another command's button fails and names that other command. Delete of an unreferenced command leaves previously sent conversation rows unchanged.

## Dependencies
- `docs/issues/interactive-bot-commands/command-reply-files.md` — duplicate and delete must copy and preserve the reply document, buttons, and files that issue stores.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/models.py`
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/alembic/versions/0064_command_list_flags.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Add `0064_command_list_flags.py` with `down_revision = "0063_command_reply_files"`. Add `enabled` and `show_in_menu`, both not null, default true, and backfill existing rows to true. If that revision id is taken, use the next free id and chain from the current head.
- [ ] Replace the extra-10 cap and the builtin-first reorder in `validated_commands` with the 100-command cap, the builtin enabled/delete rules, the visibility rule for menu labels, and the submitted order.
- [ ] Change `publish_menu` to send only enabled visible commands in `sort_order`. Keep the existing failed-menu status and the settings alert.
- [ ] On the command path, match only enabled commands. Do not change `transition` or the flow-entry subset check in `replace_commands`.
- [ ] Implement duplicate and the button-target delete refusal with the Russian details in Requirements. Copy file bytes to new storage keys and assign new button ids.
- [ ] Extend `bot-commands-settings.tsx` with search, the five filters (Все, Включённые, Выключенные, В меню, Скрытые), enabled and menu-visibility controls, duplicate, and delete. The save body is always the full ordered list.
- [ ] Run `pnpm api:generate` at the repo root.
- [ ] Walk through the cap, a hidden command, a disabled command, duplicate, blocked delete, and a failed menu update.

## Verification
- Save 100 commands and confirm the 101st returns `Можно сохранить не более 100 команд`.
- Hide `/start`, publish the menu, and confirm `/start` is absent from the menu payload and still replies when typed.
- Disable a custom command and confirm typing it does not queue that command's reply.
- Duplicate a command that has a file and a button. Confirm the copy is disabled and hidden, the file bytes are a new key, and the button id is new.
- Point another command's button at `/hours`, delete `/hours`, and confirm the `422` names the referring command. Delete an unreferenced command and confirm an already sent message row is unchanged.
- Filter the list, reorder one visible command, save, and confirm the stored order of hidden commands is unchanged except for that move.
- Run `pnpm api:check` at the repo root.
