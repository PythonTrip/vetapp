---
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
title: Clinic Inbox
created: 2026-11-28
filename: docs/prd/2026-11-28_clinic-inbox_prd.md
project_doc: docs/PROJECT.md
status: draft
scope_type: cycle
source: product-discovery
related_issue_batch: null
---

# PRD: Clinic Inbox

## Cycle Summary

Roadmap **#14**, stage **Pro**, status **⬜ Planned** while this PRD is a draft. Predecessor is Client Contacts and Messaging Domain (#13). Specialty Depth stays #15 and does not start in this cycle.

This cycle adds the staff workspace for conversations the domain already stores. It does not add a channel, a client application, or a second clinical record.

The reviewed static reference (`clinic-inbox.html` and `clinic-inbox.css`, 2026-11-28) is the visual contract for composition, hierarchy, density, and the states in its template blocks. Q1–Q7 are the functional contract. The reference is adapted to the existing clinic shell, shared components, semantic tokens, and API. It is not copied as a page.

## Goal

A staff member opens «Сообщения» and handles the clinic's Telegram conversations in one sitting: find a thread, read it, reply with text or one allowed file, and see who the person is in the clinic. Incoming messages show up without a full page reload. Replies leave through that clinic's bot. Each staff member has a private read state. From a patient card, an authorized staff member opens the relevant conversation. From the client context, they reach an existing patient card and the existing appointment flow.

## Current Project Context

The clinician workspace is the system of record. Clinic web is Next.js, TypeScript, and Tailwind. The existing shell is the navigation: desktop sidebar, compact section nav on the narrow breakpoint, theme toggle, and Russian labels. Sections today are Пациенты, Расписание, Приём, Питание, and Настройки. There is no messaging screen. The home page still offers patients, schedule, and nutrition, and the patients shortcut still says «коммуникации».

The domain from #13 is in place. One clinic contact is one Telegram person and exactly one conversation. Inbound private updates become messages. Staff with a write role can rename the contact locally, link or clear a Client, create a Client from the local name, tag a message with one Patient, and send a reply. Viewers can read. Delivery is queued, sent, failed, or unconfirmed. Sent means Telegram accepted the message. A failed send can be retried as the same record. An unconfirmed send cannot. Disconnecting the bot blocks a new send. A blocked recipient is a failed delivery, not a new status.

There is no per-staff read state yet. The contact list does not carry a latest-message preview, unread state, or activity order. Clients are not a separate page. The patient card is the record, and a new appointment is created from the schedule flow for an existing patient.

Visual language for this workspace is Clinical Calm, documented in [docs/design-system.md](../design-system.md). That specification is the light theme. The production dark theme stays as it is.

## New Functionality

### Inbox workspace

«Сообщения» is a workspace inside the existing shell, with the description «Связь с владельцами». On a wide workspace it is three panels: conversation list, chat, and client context. The context can be hidden. When the width no longer fits three panels but the desktop shell is still in use, the list and chat remain and the context opens on demand over the workspace. On the shell's existing narrow breakpoint, one panel is active: list, then chat, then context. Back returns to the list. The reference pixel widths are estimates, not a second breakpoint system. The reference's icon rail and bottom tab bar do not replace the shell.

The open workspace refreshes the list, the thread, and delivery status without a page reload. Refresh keeps the selected conversation, the scroll position the staff member is reading, and any unsent draft.

### Conversation list

The list is every conversation in the clinic, newest message first. Each row shows the contact's local name, the time of the latest message, a one-line preview, unread state, and link state.

The preview is the latest message text. An image or PDF previews as that attachment, not as an empty line. A message with no text and no stored file still has a readable preview. Times use Russian day labels: a clock time today, «Вчера», then a date.

A linked row shows the current Client's patient names and the status «Связан». An unlinked row shows «Не привязан». Patient names on the row are presentation. Search does not query them.

Search matches the local name, the Telegram profile name, the Telegram username, and the linked Client name. It does not search message text. The field placeholder is «Имя, клиент или Telegram».

Filters are «Все», «Непрочитанные», and «Не привязаны». An empty clinic shows «Пока нет сообщений» and explains that threads appear after the first message to the clinic bot. A search or filter with no rows shows «Диалоги не найдены».

The list heading reports how many conversations are unread for this staff member, with correct Russian plural forms. The same count appears on the «Сообщения» navigation item. The count is conversations, not messages. Zero hides the badge.

### Chat

Choosing a row opens that conversation. With nothing chosen, the chat shows «Выберите переписку». A conversation with no messages shows «В переписке пока нет сообщений».

The header shows the local name and «Telegram · @username» when a username exists. The thread is chronological, oldest at the top among the loaded messages, grouped by day. The thread opens on the latest messages. Earlier history loads on demand without a reload. The page size is an engineering choice.

Inbound messages are visually distinct from outbound messages. An outbound message shows the staff author label. Inbound and outbound text keep their line breaks. An edited inbound message shows that it was edited. A message migrated from the Owner Cabinet stays in the thread, keeps its original time and author, and does not show a Telegram delivery status.

An image is shown in the thread and can be downloaded. A PDF is shown as a file and can be downloaded. A stored file that cannot be loaded says «Вложение недоступно». An inbound file the domain did not store says that a file arrived and was not kept. Chat files are not lesion-gallery records.

The message menu can set or clear the one Patient tag. A new tag is only a Patient of the contact's current Client in this clinic. A tag that no longer belongs to the current Client remains visible as «историческая метка» and cannot be chosen again until that Patient belongs to the current Client. Viewers see tags and cannot change them.

Delivery on an outbound Telegram message uses the existing states, in Russian, and never claims the person read it:

- Queued: «Ожидает отправки».
- Sent: «Отправлено».
- Failed: «Не удалось отправить», plus a safe cause. A recipient who blocked the bot is named as such. Other definite failures get equally safe Russian copy. Tokens and webhook secrets never appear. A write-role staff member can retry that record.
- Unconfirmed: «Отправка не подтверждена». The copy says Telegram may have accepted it and that this record cannot be sent again.

The composer is labeled as a reply to Telegram. It accepts text, one image or PDF, or both. The draft shows the chosen file and can drop it before send. Limits and types stay the domain rule: 8 MiB, JPEG, PNG, WebP, GIF, and PDF. A send with neither text nor a file is rejected. Staff cannot edit or delete a stored message.

### Client context

The context is staff-only. It shows the Telegram contact: local name, username, and profile name. A write-role staff member can change the local name. Profile name and username continue to follow Telegram, as they do now.

When a Client is linked, the context shows that Client, the status «Клиент привязан», and the actions «Сменить клиента» and «Снять связь». When no Client is linked, it shows «Клиент не привязан», «Привязать клиента», and «Создать клиента». Linking uses the clinic's existing client search. Creation is the existing one-step action: the Client name starts as the local name, and no Patient is created. Every link change remains in the contact's audit, and the context can show that history to anyone who can read the conversation.

Patients are the animals of the current Client. Each row offers «Карточка» and «Запись». «Карточка» opens that patient's existing card. «Запись» opens the existing new-appointment flow with that patient already chosen. The staff member still sets the time, duration, and visit type as they do on the schedule. If the Client has no patients, both actions are absent and the context explains that a patient is added in «Пациенты» first, with a link there. A viewer can open a card and cannot create an appointment, rename, link, tag, send, or retry.

The channel block shows the clinic bot as connected or not. It does not show the token. A disconnected or errored bot shows «Бот отключён» and «Отправка сообщений недоступна». History stays readable. Reply and attach are disabled. Owner and admin get «Перейти в настройки». Member and viewer do not. A viewer who is allowed to read also sees «Только просмотр» and «В вашей роли отправка сообщений недоступна».

### Read state

Read state is stored per staff member and per conversation. Opening a conversation marks as read every message then visible to that staff member. A later inbound message, or another staff member's reply, makes the conversation unread again. The author's own send marks it read for the author. Viewers have the same read state and still cannot write.

### Entry from the patient card

The client block on the patient card gains «Сообщения». It does not add a Client page.

- One contact linked to that Client opens the inbox on that conversation. On the narrow shell, the chat panel is the active one.
- Several contacts open «Переписки владельца». The staff member picks one. A conversation with a current tag for this patient is marked, for example «Есть сообщения о Бонни». A historical tag does not count as that mark.
- No linked contact shows «Нет связанного Telegram-контакта» and explains that the thread appears after a contact is linked to the client. The action does not create a contact.

## Changed Existing Functionality

The clinic navigation and the home shortcuts gain «Сообщения». The unread conversation count is part of that navigation item. The home patients shortcut no longer promises «коммуникации», because that journal is already gone.

The patient card's client block is the only new entry into a conversation. Patient, appointment, and bot-settings screens otherwise keep their current jobs. The inbox calls them. It does not redefine them.

No domain status, send rule, role, or file rule changes. The inbox reads and writes the existing contact, message, link, tag, retry, and bot-status contracts. Per-staff read state is the new persisted fact this workspace needs.

## Product Architecture Impact

The workspace lives in clinic web, in the current app shell, and talks to the existing FastAPI staff API through the same-origin contract. Tenant scope, roles, Client links, Patient tags, delivery, and read marks are enforced on the server. The browser does not decide them.

The inbox is clinic density: list plus detail, 44 px controls, Clinical Calm color roles, type scale, and spacing from the design system. Shared components and semantic tokens carry it. The reference stylesheet is not a second theme. This cycle does not restyle the rest of the clinic and does not define new dark-theme colors.

No new process, broker, owner route, or client application is added. Realtime transport may stay inside the existing API process. The product rule is that the open inbox updates in place and does not discard the selection or the draft.

## Functional Nuances

- Write actions follow the current clinical policy. Owner, admin, and member may send, attach, retry a failed message, rename, link, unlink, relink, create a Client, tag a Patient, and create an appointment. A viewer may read the inbox, open a patient card, and maintain a personal read state.
- Bot connect, replace, verify, and disconnect stay limited to organization owner and admin. The settings link is shown only to them.
- The composer payload is only the text and the one file. Author, delivery, tags, link state, audit, and bot errors stay outside that payload and look like staff chrome, not like part of the Telegram message.
- The inbox does not promise delivery or a read receipt. «Отправлено» means Telegram accepted the message.
- Queued messages for the same bot survive a disconnect. A new composition is refused until a bot is connected, with the existing refusal. Replacing the bot does not give old queued messages a new route.
- An unconfirmed message has no retry. A new composition is a different message.
- Historical Patient tags survive relink. New tags consult only the current Client.
- Refresh, filter, and loading older history must not send the draft or clear the selected thread.
- Empty, unlinked, disconnected, blocked, failed, unconfirmed, and missing-file states use the reference copy and remain understandable without color alone.
- Russian UI. Singular and plural unread labels follow Russian number rules.

## Data, Integrations, and Constraints

PostgreSQL remains the source of truth for contacts, conversations, messages, attachments, link audit, and delivery. This cycle adds a per-staff read mark for a conversation. It does not add a channel, a payment, an email notice, or a booking integration.

The current clinic bot remains the bot that delivers replies. File bytes stay on the existing attachment disk. Clinical records and appointments stay on their current Patient and Appointment records. A Client created from a contact is an ordinary Client with no Patient.

The list needs, for the current staff member, the latest message preview, its time, the link state, the current Client's patient names, and whether the conversation is unread. Those are inbox facts. They do not change who may send.

## Out of Scope for This Cycle

- Search by patient name or by message text.
- Internal notes, message edit, and message delete.
- Creating a Patient from a contact or a message.
- Copying a chat file into the lesion gallery.
- Assigning a responsible staff member, or a workflow status on a conversation.
- A separate Client page, an owner route, or a client-facing application.
- Replacing the clinic shell, restyling the other sections, or defining a new dark palette.
- New delivery statuses. Blocked, disconnected, and missing-file states are presented with the statuses the domain already has.
- Visit notices, chat notices, and booking inside Telegram.
- Group chats, channels, command menus, Mini Apps, and inline keyboards.
- A clinic-wide audit console, a replacement for journal follow-up, and dropping the retained Owner Cabinet tables.
- Treating a stored Telegram user id as permission to send.

## Open Questions

- The history page size and the refresh transport are engineering choices. The product rules are fixed: the thread opens on the latest messages, earlier messages load on demand, and an open inbox updates without a reload while keeping the selection and the unsent draft.

## Execution Slices

| Slice | Issues | Depends on | Why this cut |
| --- | --- | --- | --- |
| slice-1 | `docs/issues/clinic-inbox/inbox-workspace.md` | None | The workspace has no in-cycle dependency, and the next issues depend on it, so the dependency-wave boundary starts a new slice before the six-issue cap. |
| slice-2 | `docs/issues/clinic-inbox/chat.md`, `docs/issues/clinic-inbox/messages-navigation.md`, `docs/issues/clinic-inbox/read-state.md` | slice-1 | These three issues depend only on the workspace and fit under the six-issue cap, while the next issues depend on issues in this slice. |
| slice-3 | `docs/issues/clinic-inbox/client-context.md`, `docs/issues/clinic-inbox/conversation-list.md`, `docs/issues/clinic-inbox/patient-card-entry.md` | slice-2 | Client context, the conversation list, and the patient-card entry depend on issues already in slice-2, so they start the next slice under the six-issue cap. |
