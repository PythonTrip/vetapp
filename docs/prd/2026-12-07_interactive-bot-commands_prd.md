---
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
title: Interactive Bot Commands
created: 2026-12-07
filename: docs/prd/2026-12-07_interactive-bot-commands_prd.md
project_doc: docs/PROJECT.md
status: draft
scope_type: cycle
source: product-discovery
related_issue_batch: null
---

# PRD: Interactive Bot Commands

## Cycle Summary

Roadmap **#17**, stage **Pro**, status **⬜ Planned**. This PRD is a draft. The row becomes `📋 Defined` only after the PRD is approved. Specialty Depth moved from #17 to #18 and stays planned without a PRD.

The cycle extends the shipped command editor from Bot Commands, Templates, and Files (#15). It uses Clinic Inbox (#14), the existing delivery worker, the existing attachment disk, and Telegram Bot Gateway (#12). It does not wait on Clinical Messaging Integration (#16) and does not change that cycle. A node-based scenario builder is not the product. The existing Bot Builder flow API stays in the repository.

## Goal

An organization owner or admin shapes the clinic bot as a set of linked screens. Each command can carry formatted text, up to five files, and inline buttons that open another command, an HTTPS link, or a request for the clinic. A client can move through those screens from the Telegram menu, by typing a command, or from a button. Hidden commands stay out of the menu and still answer. Staff can rehearse the draft in settings, and «Сообщения» keeps the bot replies and the callback presses that actually happened.

## Current Project Context

Owners and admins edit `/start`, `/help`, and up to ten extra commands in «Настройки». A command has a name, a menu description, and plain reply text. `/start` and `/help` cannot be removed. Saving publishes the Telegram menu. If Telegram rejects the menu, the texts stay saved and replies still use them. An exact private command, including `command@username` for this bot, queues one text reply from «Бот клиники». A message with extra text, a file, or an unknown command is stored and gets no automatic reply. Ordinary client text waits for staff.

The gateway stores a private `message`, `edited_message`, or `callback_query` once. Repeat delivery of the same update does not insert a second row. The delivery worker sends queued outbound messages. `sent` means Telegram accepted that message. A later retry skips a message already accepted. Conversation files live on the existing attachment disk, up to 20 MiB. Staff outbound files include JPEG, PNG, WebP, GIF, PDF, Word, Excel, TXT, CSV, MP4, and WebM. Voice, video notes, and stickers are a conversation concern, not a command attachment.

«Сообщения» shows the conversation, including automatic bot replies. A bot reply does not by itself mark the conversation unread. The composer still sends one staff file at a time. Reply templates stay plain text.

Separately, `GET/PUT /clinic-bot/flow` and `PUT /clinic-bot/runtime` store a scenario of states, text transitions, and buttons, and can mark that scenario running. That API has no settings screen. While it is running, it claims the command entries and callback values it recognizes and writes its own outbound message. This cycle does not remove that API.

## New Functionality

### Formatted command replies

The command editor includes a visual rich-text editor. The stored reply is a structured document. The server renders that document to a safe Telegram HTML subset: bold, italic, underline, blockquote, and link. Lists are lines that begin with a text marker. The editor shows a preview of the rendered message before save.

A document with no marks is sent as ordinary text, so an unformatted reply stays compatible with today's plain messages. Existing `reply_text` migrates into one paragraph with the same characters and no marks. Save rejects an empty reply, a document the server cannot render, a link that is not `https` or that contains credentials, and a rendered message that exceeds one Telegram text message. The Russian reason names the problem. Staff do not type raw markup.

### Inline buttons and navigation

Each command reply can include an inline keyboard built in the editor. A reply has at most 15 buttons and at most 3 buttons in a row. The editor sets the label, the row, and the order inside the row.

A button has one of three actions:

| Action | What the client gets |
| --- | --- |
| `command` | The current reply of the chosen command. Back and main menu are this action aimed at a chosen command. |
| `url` | Telegram opens an `https` link. The clinic is not told about the press. |
| `contact_clinic` | The client stays on the same screen and receives one fixed acknowledgement: «Запрос передан клинике. Сотрудник ответит в этом чате.» |

A `command` button stores a stable action, not the button's current row and column. Cycles are valid: command A may open B, and B may open A. A button cannot be saved when its target command is missing. A button may target a disabled command; the press is handled when the client uses it. `/start` remains available as a target.

### Files on a command reply

A command reply can attach up to five files, each up to 20 MiB, from the same photo, document, and video kinds staff can already send: JPEG, PNG, WebP, GIF, PDF, Word, Excel, TXT, CSV, MP4, and WebM. Voice, video notes, and stickers are not command attachments. Bytes stay on the existing attachment disk.

Delivery sends the files first, in the stored order, then the rendered text with the keyboard. When the reply has files and no text, the keyboard is attached to the last file if that caption fits Telegram's caption limit. A reply with neither rendered text nor a file cannot be saved. Buttons alone are not a reply.

A command reply is one logical send made of ordered parts. Each part records whether Telegram accepted it. A retry sends only the parts Telegram has not accepted. Accepted files are not sent again. The conversation keeps the parts that were actually accepted. Editing the command later does not rewrite those messages.

### Unknown-command reply

The clinic has one reply for an unknown command. It is off by default. When it is off, an unknown exact command stays an ordinary inbound message, as it does today. When it is on, the reply uses the same formatted text, buttons, and files as a command. It is sent only when the whole message is an exact `/command` that is not an enabled command of this clinic. Ordinary text, a command with extra words, and a message that is only a file still wait for staff. A disabled command is treated as unknown.

### Command list

A clinic can store up to 100 commands, counting `/start`, `/help`, hidden commands, and disabled commands. Each command has a name, a menu description, an enabled flag, a menu-visibility flag, a position, the formatted reply, files, and buttons.

Enabled and visible in the Telegram menu are independent. A hidden enabled command is omitted from the menu and still answers when the client types it or presses a button that targets it. A disabled command does not answer as itself. `/start` and `/help` are always enabled and cannot be deleted or disabled. Their menu visibility can still be turned off.

The editor can search by name and menu description, filter to all, enabled, disabled, in the menu, or hidden, and change the stored order. Search and filter do not change that order. The Telegram menu receives only enabled and visible commands, in the stored order. A failed menu update leaves the saved commands in force and says so on the settings screen, as it does today.

Duplicate copies the reply, files, and buttons into a new command with a unique name. The copy is created disabled and hidden. The admin can rename it and then enable it.

Delete is refused while any button on another command targets the command being deleted. The refusal names those commands. Deleting an unreferenced command does not rewrite messages already sent.

### Settings simulator

«Настройки» includes an interactive simulator for the command draft, including edits that are not saved yet. It shows rendered formatting, button rows, navigation between commands in that draft, the attachment list, and a simulated clinic-request line when a `contact_clinic` button is pressed. It does not call Telegram, does not create a conversation message, and does not change read state. A link button shows its address and does not record a clinic event.

### Inbox record of replies and presses

A command reply that delivery accepts appears in the existing conversation as an outbound message from «Бот клиники», through the existing delivery states. The stored body and files are the content handed to Telegram for the parts Telegram accepted.

A `command` or `contact_clinic` press adds a compact system line to that conversation. The line names the button and the action. Navigation does not mark the conversation unread and does not ask staff to answer. `contact_clinic` also makes the conversation need attention, using the existing unread rule. It does not create a visit request. A new press is a new request. A second delivery of the same callback does not add a second line or a second acknowledgement.

A press whose target is missing, disabled, or no longer a command still records the system line. The client then receives a short fallback, «Этот раздел больше недоступен.», with one `command` button to `/start`. That fallback is a normal bot reply in the thread.

A URL press does not create a system line.

## Changed Existing Functionality

### Command menu and stored commands

The command ceiling rises from `/start`, `/help`, and ten extra commands to 100 commands in total. Plain replies already stored keep their wording through the formatted-document migration. Exact command matching, the «Бот клиники» author label, and the rule that a bot reply does not mark the conversation unread stay in force. An edited inbound message still does not produce a second automatic reply. A disconnected bot still does not send a new command reply, and a command that arrives while the bot cannot send is still not answered later.

Owner and admin remain the only roles who can edit commands, the unknown-command reply, and the simulator draft. Other roles do not change these settings. Staff who can already read «Сообщения» can read the new bot replies and system lines.

### Running Bot Builder scenario

`GET/PUT /clinic-bot/flow` and `PUT /clinic-bot/runtime` stay. This cycle does not add a flow editor, a start control, or a stop control. Before implementation, read that API and leave it in place unless a later, explicit decision removes it.

While a scenario is running, it keeps handling the command entries and callback values it already recognizes. Every other exact command, and every callback that belongs to a command button, uses the command path in this PRD. Command-button actions use their own stable identity so they are not read as scenario buttons. When a scenario is running, the command settings screen shows a short Russian notice that some commands may be answered by that scenario first. The notice does not offer a way to start or stop it.

## Product Architecture Impact

The clinic web settings screen remains the place where owner and admin edit the bot. The simulator is local to that draft. The staff API remains the authority for who may edit, whether a document renders, whether a button target exists, and which files may be stored. The browser does not decide those rules.

Command replies and callback results go through the existing Telegram gateway, the existing PostgreSQL delivery queue, and the existing attachment disk. No new worker, broker, owner route, or client application is added. No workflow engine is added. Command navigation is a link from one command to another, not a stored dialog state.

Inbox remains one conversation per contact. System lines and bot replies are messages in that conversation. Clinical records, visit requests, and reply templates stay on their current paths.

## Functional Nuances

- Organization owner and admin edit. A member or viewer cannot save commands or the unknown-command reply.
- Command names stay within Telegram's command rules: Latin letters, digits, and underscore. `/start` and `/help` cannot be reused as an extra command. The menu description is required for a command that is visible in the menu.
- The match remains an exact, case-insensitive private command. `command@username` matches only this clinic bot.
- A repeated exact command sends the current reply again. It does not create a second contact or a second conversation.
- A repeated delivery of one callback does not send a second reply, a second system line, or a second clinic request.
- An old button still performs the stable action it stored. If that section is gone or disabled, the client gets the unavailable fallback and a button to `/start`.
- Cyclic navigation is saved and followed. Save does not reject a loop.
- Delete names every command whose button still points at the target and blocks the delete. Disable does not remove those buttons.
- `contact_clinic` uses the fixed acknowledgement above. The button label is what staff see on the system line. Several such buttons may exist; each press uses its own label.
- The unknown-command reply, when enabled, must itself satisfy the non-empty reply rule. When the saved setting is off, an unknown exact command gets no automatic reply.
- The simulator follows the unsaved draft, including a command that has not been saved. It does not mark a conversation unread and does not create a contact.
- Russian UI. Empty, invalid, over-limit, blocked-delete, and menu-sync failures are named in Russian on the settings screen.
- A queued command reply follows the existing rule for queued sends across a disconnect. New automatic replies wait until a bot is connected.

## Data, Integrations, and Constraints

PostgreSQL remains the source of truth for commands, the unknown-command reply, contacts, conversations, and messages. The structured reply document, button rows, and file references belong to the clinic's command configuration. File bytes stay on the existing attachment disk. The clinic bot remains the only Telegram identity that receives the command and delivers the reply.

Telegram limits bind the cabinet: one text message, one caption when a keyboard must ride on a file, button-label length, callback identity length, command name, menu description, and at most 100 menu commands. A value that does not fit is rejected on save with a clear Russian reason. Tokens and webhook secrets stay off the screen, out of logs, and out of stored errors.

The gateway's existing once-only update row is the idempotency boundary for a callback. Delivery's existing accepted state is the boundary that stops a file or text part from being sent twice. History stores that accepted content.

This cycle does not add a payment, an email notice, a booking integration, a second file store, or a second process.

## Out of Scope for This Cycle

- A visual node-based scenario builder, dialog states, and staff controls that start or stop the Bot Builder scenario
- Removing `GET/PUT /clinic-bot/flow` or `PUT /clinic-bot/runtime`
- Variables, personalization, and conditional branches on client or patient data
- Questionnaires inside Telegram, broadcasts, reminders, and visit or chat notices
- Booking a visit or taking payment inside Telegram
- An AI assistant
- A test send into the staff member's own Telegram, and any simulator action that writes Inbox
- Formatted reply templates in «Сообщения»
- Voice, video notes, and stickers as command attachments
- A separate button type for back or main menu
- Recording that a client opened a URL
- Message edit, message delete, internal notes, and a clinic-wide audit console
- Answering a command that arrived while the bot could not send
- Specialty Depth (#18)

## Open Questions

- When a later cycle may remove the Bot Builder flow API, after no clinic depends on a running scenario. This cycle keeps that API and does not add a staff editor for it.

## Execution Slices

| Slice | Issues | Depends on | Why this cut |
| --- | --- | --- | --- |
| slice-1 | `docs/issues/interactive-bot-commands/formatted-command-replies.md` | None | Dependency-wave boundary: every later issue needs the formatted reply document before it can start. |
| slice-2 | `docs/issues/interactive-bot-commands/inline-buttons-and-navigation.md` | slice-1 | Dependency-wave boundary: file replies attach the keyboard introduced by the previous slice. |
| slice-3 | `docs/issues/interactive-bot-commands/command-reply-files.md` | slice-2 | Dependency-wave boundary: the command list copies files, so it waits for ordered file delivery. |
| slice-4 | `docs/issues/interactive-bot-commands/command-list.md` | slice-3 | Dependency-wave boundary: the unknown reply, simulator, inbox, and running scenario all start from the stored command list. |
| slice-5 | `docs/issues/interactive-bot-commands/inbox-record-of-replies-and-presses.md`, `docs/issues/interactive-bot-commands/running-bot-builder-scenario.md`, `docs/issues/interactive-bot-commands/settings-simulator.md`, `docs/issues/interactive-bot-commands/unknown-command-reply.md` | slice-4 | These four issues share the command-list prerequisite, do not depend on each other, and stay under the six-issue cap. |
| slice-6 | `docs/issues/interactive-bot-commands/command-menu-and-stored-commands.md` | slice-5 | Dependency-wave boundary: preserved menu, unread, and role behavior is locked after replies, presses, and the simulator exist. |
