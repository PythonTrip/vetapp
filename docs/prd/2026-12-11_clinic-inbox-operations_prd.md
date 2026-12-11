---
prd_id: 2026-12-11-clinic-inbox-operations
cycle_id: 2026-12-11-clinic-inbox-operations
cycle_slug: clinic-inbox-operations
title: Clinic Inbox Operations
created: 2026-12-11
filename: docs/prd/2026-12-11_clinic-inbox-operations_prd.md
project_doc: docs/PROJECT.md
status: draft
scope_type: cycle
source: product-discovery
related_issue_batch: null
---

# PRD — Clinic Inbox Operations

## Cycle Summary

Roadmap #20, stage Pro, status ⬜ Planned. The current roadmap order places this after Specialty Depth (#19). The functional foundation is Clinic Inbox (#14), Clinical Messaging Integration (#16), and Guided Clinic Bot Scenarios (#18).

## Goal

Staff can handle a Telegram conversation from intake through shift handoff. They can reply to a specific message, correct or withdraw their own message at the owner's end, and leave a colleague the context and ownership needed to respond.

## Current Project Context

«Сообщения» shows private Telegram conversations with per-staff unread state and delivery status. The inbox marks a confirmed questionnaire handoff «Требует ответа». Normal inbound messages do not yet drive that indicator. Conversation messages and their files can be linked to encounters and saved to a patient's gallery.

## New Functionality

### Reply to a message

- «Ответить» opens the existing composer with a removable preview of the author and message text or attachment label. The message can include any content already supported by the composer.
- An outgoing reply references a Telegram message in the same conversation. An incoming Telegram reply displays its reference in the VetApp transcript. Selecting a reference opens the source in the transcript, loading older messages if needed. If the source is unavailable or deleted, display that state without exposing its former content. If Telegram cannot send the requested reply, preserve the draft and show the error. The employee can clear the reference and send an ordinary message explicitly. [Telegram reply parameters](https://core.telegram.org/bots/api#replyparameters)

### Edit a sent message

- Staff with write permission can edit the text or attachment caption of their own confirmed outgoing message. Editing preserves its original position, reply reference, and attachment. The updated content and «изменено» appear after Telegram confirms. An error leaves the old content visible and the proposed edit available to retry. [Telegram message editing](https://core.telegram.org/bots/api#updating-messages)

### Delete a sent message for the client

- Staff with write permission can request deletion of their own confirmed outgoing message. The confirmation describes removal from the client's Telegram chat. There is no local-only delete action.
- Once Telegram confirms deletion, VetApp replaces the message content with «Сообщение удалено». Its replies can still reference that entry. Files already saved to the patient gallery and links already added to encounters remain available. If Telegram rejects deletion or the result is unconfirmed, show the outcome without marking the message deleted. Explain when deletion is unavailable because the Telegram window has expired. [Telegram deletion rules](https://core.telegram.org/bots/api#deletemessage)

### Leave an internal note

- Staff with write permission can use the separate «Внутренняя заметка» mode in the inbox composer. The action is labeled «Добавить заметку». The note appears in the staff conversation timeline with the «Внутренняя заметка» label, author, and time. Keep its draft separate from the draft addressed to the client.
- Notes are clinic-only text. They never enter the Telegram delivery queue, Telegram replies or quotes, or client-facing material. Staff with access to the clinic conversation can read them. A note does not clear «Требует ответа» or interrupt a bot questionnaire.

### Assign a conversation

- A conversation can have one responsible staff member. Staff with write permission can assign themselves or another active staff member of their clinic who can reply, reassign the conversation, or clear the assignment.
- Show the current assignee in the conversation header and list, with «Без ответственного» when there is no active assignee. Assignment does not restrict the rest of the clinic team from responding.

## Changed Existing Functionality

### Filter conversations that require a reply

- Add «Требует ответа» alongside the existing inbox filters. A new ordinary client message or confirmed bot handoff enters the filter. For an active questionnaire, the handoff enters the filter when the owner confirms it.
- A staff reply accepted by Telegram clears requests that were pending when the staff member submitted it for sending. A later request remains pending even if an earlier reply is confirmed afterward. Queued, failed, or unconfirmed sends, automatic bot replies, internal notes, assignment, and opening the conversation do not clear the flag.
- If deletion withdraws the only staff reply that cleared an outstanding request, that request returns to the filter. Keep read and unread state independent of whether the clinic still owes a reply.

## Product Architecture Impact

Keep the existing clinic inbox and Telegram conversation as the staff and owner surfaces. Use the existing Telegram delivery and synchronization workflow for client-visible messages. Keep internal notes, assignment, and operational status in clinic data. The active Telegram bot and chat identity determine which message can be replied to, edited, or deleted.

## Functional Nuances

- The reply, edit, and delete controls respect existing write permissions. Clients' messages and automatic bot messages can be replied to when they have an available Telegram source. Staff edit and delete apply to their own confirmed outgoing messages.
- An archived message, disconnected bot, missing Telegram message reference, or superseded bot identity must produce an accurate unavailable state where relevant. A failed action preserves the staff draft and avoids presenting a change as confirmed.
- Clinic staff can still access clinical materials saved from a message after it is withdrawn. An encounter that displays the referenced message shows the removed-message state.

## Data, Integrations, and Constraints

- Staff notes and assignment are scoped to the clinic. Only eligible members of the same clinic can be assigned.
- Keep existing conversations readable after rollout. Historical conversations with no assignment show «Без ответственного». Preserve existing pending questionnaire handoffs. Ordinary historical messages alone do not immediately enter the new queue at rollout.
- Retries, callback ordering, and overlapping actions must not duplicate messages, resurrect deleted content, or clear a newer unanswered request. Record the employee and time for confirmed edits and deletions.

## Out of Scope for This Cycle

- Search within a conversation, note attachments and mentions, assignee notifications, bulk message actions, and unpublishing clinical records.

## Open Questions

- The draft assumes a single assignee with reassignment available to any staff member who can write in the inbox.
- The draft assumes that ordinary client messages start requiring a reply after rollout, alongside existing pending questionnaire handoffs.
