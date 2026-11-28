---
prd_id: 2026-11-28-bot-commands-templates-files
cycle_id: 2026-11-28-bot-commands-templates-files
cycle_slug: bot-commands-templates-files
title: Bot Commands, Templates, and Files
created: 2026-11-28
filename: docs/prd/2026-11-28_bot-commands-templates-files_prd.md
project_doc: docs/PROJECT.md
status: draft
scope_type: cycle
source: product-discovery
related_issue_batch: null
---

# PRD: Bot Commands, Templates, and Files

## Cycle Summary

Roadmap **#15**, stage **Pro**, status **⬜ Planned** while this PRD is a draft. Predecessor is Clinic Inbox (#14). Specialty Depth moves to **#16** and does not start in this cycle.

This cycle makes the clinic bot answer configured commands, gives staff shared reply text, and widens the files a conversation can keep. It does not add a channel, a client application, or a booking flow.

## Goal

An owner who sends `/start` or `/help` to the clinic bot receives that clinic's reply in the same chat. An organization owner or admin edits those replies, the Telegram command menu, and the clinic's extra commands in «Настройки». A staff member who can write in «Сообщения» inserts a shared template into the draft, attaches one allowed file, and sends when ready. Voice, audio, office documents, and ordinary video travel in both directions. A circle or a sticker the owner sends is kept and shown in the thread.

## Current Project Context

The clinician workspace is the system of record. Clinic web is Next.js, TypeScript, and Tailwind. «Настройки» already connects, checks, and disconnects the clinic's one Telegram bot. Organization owner and admin perform those actions. The token and webhook secret stay off the screen.

Clinic Inbox (#14) is in progress. «Сообщения» is the staff workspace for one conversation per Telegram contact. Write roles send text and one file. Viewers read. Delivery is queued, sent, failed, or unconfirmed. Sent means Telegram accepted the message. A failed send can be retried as the same record. A disconnected bot refuses a new send. There is no command menu and no automatic reply. `/start` is stored as an ordinary inbound message and creates the contact when that person is new.

A conversation file is one image or PDF up to 8 MiB. Any other inbound file still creates the message, shows that a file arrived, and does not store the bytes. Chat files are not lesion-gallery records. The patient gallery and visit-request files stay at 8 MiB. Stored messages cannot be edited or deleted.

Command menus, Mini Apps, and inline keyboards are outside cycles #12, #13, and #14. Visit notices and booking inside Telegram stay later.

## New Functionality

### Bot commands

Each clinic has its own command set for its own bot. `/start` and `/help` are always present. Their reply text and menu label can change. Those two commands cannot be removed. The clinic may add up to 10 more commands. A command name is Latin letters, digits, and underscore, as Telegram requires. The menu label and the reply are Russian. `/start` and `/help` cannot be reused as an extra command. An empty reply cannot be saved. The menu label is required.

Defaults are active as soon as the bot is connected, even when nobody has opened the editor:

| Command | Menu label | Reply |
| --- | --- | --- |
| `/start` | Начать разговор | Здравствуйте. Напишите, что случилось с питомцем, и клиника ответит в этом чате. |
| `/help` | Как написать в клинику | Напишите сообщение в этот чат. Клиника увидит его и ответит здесь. |

Saving in «Настройки», beside the existing bot connection, stores the texts and updates that bot's Telegram command menu. The reply text is used as soon as the save succeeds. If Telegram does not accept the menu, the texts stay saved, replies still use them, and the settings screen says the Telegram menu was not updated. Saving again retries the menu update. A successful connect or replace pushes the clinic's current menu, including these defaults when the clinic has never edited them.

While the bot is disconnected, the texts stay stored. A new automatic reply is not sent. Connecting again pushes the menu and does not answer old commands afterwards.

The owner receives a reply only when the whole message is the command and the message has no file. The match is case-insensitive. `command@username` matches when the username is this clinic bot. A message with any text after the command is stored as a normal owner message and gets no automatic reply. An unknown command is stored the same way and gets no automatic reply.

A matching command still follows the current contact rule: the first private message, including `/start`, creates the contact and the one conversation. Every later exact match replies again with the current text. The reply is sent without staff approval.

The reply is an ordinary outbound message in that conversation. Its author label is «Бот клиники». It uses the existing delivery states. A write-role staff member can retry a failed reply as that same record. Changing a command later does not rewrite messages already stored. The owner's command marks the conversation unread under the existing inbox rule. The automatic reply does not mark the conversation unread by itself.

The reply is text only. It does not attach a file, a button, or a keyboard.

### Reply templates

A reply template is a title and a text body, shared by the clinic. It is a different object from a bot command. There are no placeholders. The stored text is the text that gets inserted.

Organization owner and admin create, edit, and delete templates in «Настройки». A title and a body are both required. Deleting a template removes it from the list only. Messages already sent stay as they were sent.

In the «Сообщения» composer, a staff member who can write opens the clinic's template list and inserts one. An empty draft becomes that text. A draft that already has text gains the template on a new line, and the typed text stays. The template does not send itself. The staff member can edit the draft and then send it as a normal reply. A viewer does not see the insert action.

### Conversation files

One conversation message still holds at most one file. The conversation limit becomes 20 MiB for every conversation file, including images and PDF. The patient gallery and visit-request files stay at 8 MiB. A file over the conversation limit, or outside the lists below, still creates the message, shows that a file arrived, and stores no bytes.

These types are stored and can be sent by staff from the existing composer:

- Images already allowed: JPEG, PNG, WebP, GIF
- PDF
- A Telegram voice message, and an ogg/opus file sent onward as a voice message
- Audio: mp3 and m4a, sent onward as audio
- Documents: Word (doc, docx), Excel (xls, xlsx), plain text, and CSV, shown with the file name
- An ordinary video (mp4, webm), sent onward as a video

A voice message, an audio file, and a video can be played in the thread and downloaded. A document shows its file name and can be downloaded. A video caption remains the message text, as a photo caption does today.

These types are stored when the owner sends them. The composer does not offer them:

- A video note (circle), played as a round video and available to download
- A static sticker and a video sticker, shown in the thread
- An animated Telegram sticker (`.tgs`), stored and available to download, without playing the animation

The conversation list preview uses a short Russian label: «Голосовое», «Аудио», «Видео», «Кружок», or «Стикер». A document previews as its file name, or «Документ» when the name is missing. Image and PDF previews stay as they are in Clinic Inbox.

There is no in-browser recorder for voice, video, or circles, and no sticker picker. Staff attach a file. A conversation file is still not copied into the patient gallery.

## Changed Existing Functionality

«Настройки» gains the command editor and the template editor next to the existing bot connection. Bot connect, replace, verify, and disconnect stay owner and admin actions. A successful connect or replace also publishes the command menu.

The inbox composer can insert a template and can attach the wider outbound file list. The thread and the conversation-list preview render the new stored types. Inbound files of those types are stored instead of being marked as an unstored file. The conversation size limit becomes 20 MiB. Gallery and visit-request limits stay 8 MiB.

An exact `/start` or other saved command adds one outbound bot message when a send is allowed. A `/start` with extra text, a file caption that is only a command, and an unknown command stay ordinary inbound messages.

No delivery status, role, Client link, Patient tag, or read-state rule changes except the one unread exception for an automatic bot reply. Patient, appointment, and clinical screens keep their current jobs.

## Product Architecture Impact

Commands and templates are clinic-scoped records in PostgreSQL. The clinic web settings screen and the inbox composer talk to the existing FastAPI staff API. The server decides who may edit, which command matches, and which file may be stored. The browser does not decide those rules.

The existing API process publishes the command menu to that clinic's bot and sends the automatic reply through the existing outbound delivery path. New file kinds use the same disk store as conversation files. No new process, broker, owner route, or client application is added.

Telegram limits bind the cabinet: a command name fits a Telegram command, the menu label fits a command description, and a reply or template body fits one Telegram message. A value that does not fit is rejected on save with a clear Russian reason. Tokens and webhook secrets stay off the screen, out of logs, and out of stored errors.

## Functional Nuances

- Organization owner and admin edit commands and templates. A member who can already send in the inbox can insert a template, attach an allowed outbound file, and retry a failed bot reply. A viewer can read the thread, including bot replies and new file types, and cannot insert, send, or edit these settings.
- The command menu order is `/start`, `/help`, then the extra commands in the order the clinic keeps them in settings.
- A repeated exact command sends the current reply again. It does not create a second contact or a second conversation.
- A queued bot reply follows the existing rule for queued sends across a disconnect. A new automatic reply is refused until a bot is connected, and missed commands are not answered later.
- Replacing the bot does not rewrite stored replies and does publish the current menu to the connected bot.
- An edited inbound command is still just the owner's message. A newer edit that makes the text an exact command does not send a second automatic reply. The reply is decided when the inbound message is first accepted.
- Template insert never clears text the staff member already typed. Refresh and draft behavior from Clinic Inbox stay in force.
- Empty, disconnected, failed, unconfirmed, and missing-file states stay understandable in Russian. The new settings failure is the unread menu update, named in words on that screen.
- Russian UI. The default command copy above is the shipped copy until the clinic replaces it.

## Data, Integrations, and Constraints

PostgreSQL remains the source of truth for contacts, conversations, messages, files, commands, and templates. The clinic bot remains the only Telegram identity that receives commands and delivers replies. File bytes stay on the existing attachment disk. Clinical records stay on their current Patient and Appointment records.

This cycle changes the conversation allow-list and raises only the conversation size limit to 20 MiB, which is the size the bot can download from Telegram. It does not add a payment, an email notice, a booking integration, or a second file store.

## Out of Scope for This Cycle

- Text placeholders for the client, patient, clinic, or staff name
- Personal templates per doctor, and a template that sends itself
- A file, button, or inline keyboard on a command reply
- Staff sending a circle or a sticker, and a sticker pack picker
- Recording voice, video, or a circle in the browser
- Playing an animated `.tgs` sticker inside the thread
- Telegram GIFs, locations, contacts, polls, and any other type outside the lists above
- Copying a conversation file into the lesion gallery, or raising the gallery or visit-request limit
- Group chats, channels, Mini Apps, and in-Telegram booking or visit notices
- Message edit, message delete, internal notes, and a clinic-wide audit console
- Answering a command that arrived while the bot could not send
- Specialty Depth (#16)

## Open Questions

None. Matching, defaults, menu failure, template insert, file direction, and the 20 MiB conversation limit are decided above.
