---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: Not Started
complexity: S
criticality: High
---

# Command menu and stored commands

## Implementation Status
Status: Not Started

## Description
The command ceiling is 100, and the previous command guarantees stay in force on the new reply path. Exact matching, the «Бот клиники» label, unread behavior, edited updates, and a disconnected bot do not change. Owner and admin remain the only people who can edit commands, the unknown-command reply, and the simulator draft.

## Requirements
- The saved set accepts 100 commands in total and rejects a 101st with `Можно сохранить не более 100 команд`. The previous cap of ten extra commands must not remain. This cap is implemented by the command-list issue; this issue checks it and fixes it only if a lower cap is still in `validated_commands`.
- A plain reply that was stored before the document migration still sends the same characters. The migration itself belongs to the formatted-reply issue.
- Matching stays an exact, case-insensitive private command through `EXACT_COMMAND.fullmatch`. `command@username` matches only this clinic bot. A repeated exact command queues the current reply again and does not create a second contact or conversation.
- Automatic command parts, including file parts and the unknown reply, keep `author_label` `Бот клиники`. A bot reply does not mark the conversation unread. Navigation system lines that use `Бот клиники` stay unread-exempt. A `Запрос клиента` line still counts as unread.
- An `edited_message` does not queue a second automatic reply.
- A disconnected bot does not queue a new command reply. A command whose update is consumed while the bot cannot send is not answered after the bot connects again.
- Owner and admin are the only roles who can save commands, save the unknown-command reply, upload a command file, or edit the simulator draft. Member and viewer cannot. Staff who can already read «Сообщения» can read the new bot parts and system lines.
- A failed menu update still leaves the saved commands in force and the settings screen still shows `Меню Telegram не обновлено`.

## Acceptance Criteria
- Saving 100 commands succeeds and saving 101 returns the Russian cap detail. `/start` and `/help` still cannot be deleted.
- A migrated plain reply sends the same characters it had before the document migration.
- `/Hours`, `/hours@ThisBot`, and a second `/hours` behave as exact matches for this bot. `/hours@otherbot`, `/hours please`, and an edited copy of `/hours` do not queue another automatic reply.
- File parts and text parts from «Бот клиники» do not mark the conversation unread. A clinic-request system line does.
- Disconnect the bot, deliver a command, reconnect, and confirm that command still has no automatic reply.
- A member receives `403` on command save, unknown-command save, and command-file upload, and cannot edit the simulator draft. A viewer can open the thread and see the new bot lines.
- After a failed menu publish, the new command text is still the text that a typed command queues, and the settings screen shows `Меню Telegram не обновлено`.

## Dependencies
- `docs/issues/interactive-bot-commands/formatted-command-replies.md` — plain `reply_text` must already be migrated without changing characters.
- `docs/issues/interactive-bot-commands/command-list.md` — the 100-command cap, enabled flag, and menu publish filter must already be in the save path.
- `docs/issues/interactive-bot-commands/unknown-command-reply.md` — the unknown reply must already be off by default and admin-only.
- `docs/issues/interactive-bot-commands/settings-simulator.md` — the simulator draft must exist so this issue can confirm that member and viewer cannot edit it.
- `docs/issues/interactive-bot-commands/inbox-record-of-replies-and-presses.md` — bot parts and system lines must already be visible in «Сообщения», with the unread split this issue preserves.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/messaging/read_state.py`
- `apps/api/src/vetdietderm_api/auth.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`

## Implementation Steps
- [ ] Read `validated_commands` and confirm the cap is 100 including builtins, hidden, and disabled commands. Remove a remaining extra-10 cap if one is still there.
- [ ] Read `_queue_command_reply` and the callback reply path. Confirm exact `fullmatch`, case-insensitive names, this-bot username, no reply on `edited_message`, and no reply when `ClinicBot.status` is not `connected` or `bot_id` differs. Confirm a consumed update is not answered after reconnect.
- [ ] Confirm automatic parts use `author_label` `Бот клиники` and that `_unread_conversations` still excludes those rows and still includes `Запрос клиента`.
- [ ] Confirm `require_clinical_access` still calls `require_bot_admin` for every non-read `/clinic-bot/` path, including file upload and unknown-command save. Confirm the simulator draft controls stay disabled unless the role is owner or admin.
- [ ] Confirm a failed `setMyCommands` does not roll back saved commands and the existing alert `Меню Telegram не обновлено` still renders.
- [ ] Repair only the check that failed. Do not add a new menu publisher or a second unread rule.
- [ ] Walk through the acceptance cases as owner, member, and viewer.

## Verification
- Save 100 commands and confirm the 101st is rejected in Russian. Type a migrated plain `/help` and confirm the characters match the pre-migration text.
- Send `/Hours`, `/hours@otherbot`, `/hours please`, the same command again, and an edit of that message. Confirm only the two exact this-bot commands queue a reply, and that the second exact command does not create another contact.
- Disconnect, deliver `/help`, reconnect, and confirm `/help` from that update has no outbound row.
- As a member, confirm command save, unknown-command save, and file upload return `403`, and that the simulator controls are not editable.
- As a viewer, open «Сообщения» and confirm the bot reply and the system line are readable.
- Force a failed menu update and confirm the saved reply still sends and the settings alert is visible.
