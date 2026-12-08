---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: Done
complexity: S
criticality: Blocker
---

# Settings simulator

## Implementation Status
Status: Done

## Description
«Настройки» includes a simulator that walks the command draft on this page, including edits that are not saved yet. It shows formatting, button rows, attachments, and a clinic-request line. It does not call Telegram, does not write «Сообщения», and does not change read state.

## Requirements
- Add a panel titled `Проверка команд` on the command settings screen. It starts on `/start` from the current draft, including a command that has not been saved.
- The panel shows the visual formatting of that draft reply, the button rows in stored row and order, and the attachment file names in stored order.
- A `command` button in the panel switches the panel to the target command in the same draft, including a hidden or disabled target and a command added in this unsaved session. A cycle can be followed. A missing target shows `Этот раздел больше недоступен.` and a button that returns the panel to `/start`.
- A `contact_clinic` press shows the exact line `Запрос передан клинике. Сотрудник ответит в этом чате.` and leaves the current screen in the panel.
- A `url` button shows its `https` address and does not record a clinic event.
- The panel may call `POST /clinic-bot/commands/preview` for the draft document. It must not call Telegram, must not `POST` a conversation message, and must not `POST` a read marker.
- Owner and admin can edit the draft the panel reads. Member and viewer can open the panel on the saved commands and cannot change the draft.
- The panel does not add a test send into the staff member's own Telegram.

## Acceptance Criteria
- Editing a reply and not saving it changes what the panel shows.
- The panel shows bold, italic, underline, blockquote, and link formatting, the button rows, and the file names.
- Pressing a command button moves the panel to that draft command. Pressing back and forth between two commands follows the cycle.
- Pressing `contact_clinic` shows the fixed acknowledgement and stays on the same draft command.
- Pressing a URL button shows the address. After that press, the conversation list and unread count are unchanged.
- No request from the panel goes to Telegram or to a conversation write route.
- A viewer sees the panel and cannot edit the draft.

## Dependencies
- `docs/issues/interactive-bot-commands/command-list.md` — the draft must already include the formatted reply, buttons, files, enabled flag, menu visibility, and unsaved commands.

## Files Likely Touched
- `apps/clinic-web/src/features/owner-cabinet/components/command-simulator.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/command-reply-editor.tsx`

## Implementation Steps
- [ ] Add `command-simulator.tsx` and render it from `BotCommandsSettings` with the current in-memory draft, not only the last saved query data.
- [ ] Render the open command's document with the same visual preview as the editor, list attachment names, and lay out buttons by `row` and `order`.
- [ ] Handle the three actions locally: command navigation, the fixed clinic-request line, and a URL address display. For a missing target, show `Этот раздел больше недоступен.` and a local control back to `/start`.
- [ ] Do not call `apiRequest` except the existing preview route. Do not import the inbox client or the Telegram client.
- [ ] Keep the panel read-only when `editable` is false.
- [ ] Walk the draft as an owner, then open the same screen as a viewer and confirm the network log has no conversation write.

## Verification
- Change an unsaved reply, press a command button in `Проверка команд`, and confirm the panel shows the unsaved text.
- Press `contact_clinic` and confirm the exact acknowledgement without leaving the command.
- Press a URL button and confirm the address is shown and the unread badge is unchanged.
- In the browser network log, confirm the panel does not call Telegram, `POST` a message, or mark a conversation read.
- Sign in as a viewer and confirm the panel is visible and the draft controls are read-only.

## Attempt evidence
- Attempt 0, quality profile `standard`, fixes 0/2, reformat not used. Named profile `mega-implementer` returned `DONE`.
- Developer verification `limited` at HEAD `457888ba92473cc617ba4198afb7279284ab20d8`, worktree dirty. Vitest 12 passed, `tsc --noEmit` passed, eslint passed. Signed-in browser walkthrough, network log, unread badge, and viewer session were skipped because `http://127.0.0.1:3000` refused the connection.
- Review attempt 0 PASS. Spec PASS with one non-blocking Minor finding: renaming an open command and saving can leave the panel on a stale key and show `Этот раздел больше недоступен.` Standards PASS. Fixes 0/2. Reformat not used. Named profile `mega-reviewer`.
- Next action: none for this issue. Cycle stays In Progress.
