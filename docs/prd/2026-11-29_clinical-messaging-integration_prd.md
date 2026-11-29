---
prd_id: 2026-11-29-clinical-messaging-integration
cycle_id: 2026-11-29-clinical-messaging-integration
cycle_slug: clinical-messaging-integration
title: Clinical Messaging Integration
created: 2026-11-29
filename: docs/prd/2026-11-29_clinical-messaging-integration_prd.md
project_doc: docs/PROJECT.md
status: draft
scope_type: cycle
source: product-discovery
related_issue_batch: null
---

# PRD: Clinical Messaging Integration

## Cycle Summary

Roadmap **#16**, stage **Pro**, status **⬜ Planned** while this PRD is a draft. This cycle follows the current messaging foundations: Client Contacts and Messaging Domain (#13), Clinic Inbox (#14), and Bot Commands, Templates, and Files (#15). Specialty Depth moves to **#17** and does not start here.

This cycle connects three existing surfaces that already exist separately in the product: the clinic inbox, the patient gallery, and the encounter workspace. It does not replace the contact-based conversation model, does not create separate patient chats, and does not introduce a new communication channel.

## Goal

A clinician can take clinically relevant owner messages and files from «Сообщения», save them into the correct patient's gallery without losing source provenance, associate messages with one or more encounters, work with a contextual messaging panel inside the encounter, and send an explicit patient-facing visit summary through the existing message composer with preview and confirmation.

## Current Project Context

The clinician workspace is the system of record. Messaging already stores one clinic-scoped conversation per Telegram contact, supports one Patient tag per message, and delivers replies through the clinic bot. Clinic Inbox (#14) is the staff workspace for reading, tagging, linking a client, and replying. Bot Commands, Templates, and Files (#15) broadens the stored conversation file types and the outbound composer payload.

The patient gallery already stores originals on disk with metadata such as caption, anatomical region, VAS, and optional encounter link. Encounters already store structured clinical text with separate complaint, anamnesis, exam, plan, diagnoses, and status. An appointment can prefill the first empty complaint from the owner problem text, but existing clinician-written text is preserved.

Today there is no product bridge from message attachments into gallery records, no explicit message-to-encounter association, no encounter-side message panel, and no encounter-side patient-facing summary send flow.

## New Functionality

### Messages to gallery

Compatible message attachments gain an action «Добавить в галерею» in the inbox, available for a single message or a selected group. The action opens one gallery-save flow that preserves the original file and records its source message, sender, and received timestamp.

If the message already has a Patient tag, that patient is preselected. If it has no Patient tag, the staff member must choose a patient from the linked client's animals before saving. Saving to the gallery also assigns that Patient tag to the source message when it was previously absent. If the conversation has no linked client, saving is blocked with clear guidance to link the contact first.

The gallery-save flow allows optional clinical comments, optional anatomical region, and optional encounter association. It prevents duplicate gallery entries for the same source attachment and patient. The gallery record and the message keep independent lifecycles: removing or editing one does not silently rewrite the other, and unnecessary physical file duplication is avoided.

After save, the source message shows «В галерее» with navigation to the saved gallery record. The gallery card shows that the file came from a message and links back to the original conversation message.

### Gallery to messages

The patient gallery gains «Отправить владельцу» for one item or a selected group. This opens the existing conversation composer with those attachments prepared and an editable draft message.

If the client has one contact who has written to the current clinic bot, that recipient is preselected. If the client has multiple eligible contacts, the sender must choose the recipient before composition continues. If no eligible contact exists, sending is blocked with a clear reason. Clinical-only metadata such as anatomical region, VAS, internal comments, and encounter links are never exposed automatically in the outbound payload.

### Messages to encounters

Messages gain «Связать с приёмом» for one message or a selected group. This action only creates or removes a source link. It never changes complaint, anamnesis, exam, plan, diagnoses, or any other clinical text by itself.

One message may be linked to many encounters, and one encounter may be linked to many messages. The product shows the relationship simply, for example «Связано с приёмами · 2», without overloading the main thread. A message may only link to encounters of its tagged patient. The product keeps the existing rule that one message has at most one Patient tag.

Inbox patient context also gains «Создать приём» and «Запланировать визит» with the patient preselected. Selected messages may prepare a draft complaint input, but only as a separate explicit action, not as part of linking.

### Add owner text into clinical fields

Selected message text can be moved into editable encounter fields: complaint, anamnesis, or plan. This is separate from linking and requires a clinician-confirmed action such as «Добавить в жалобы», «Добавить в анамнез», or «Добавить в план».

When multiple messages are chosen, the system assembles one editable draft from the owner's original wording in chronological order. It does not paraphrase, summarize, or reinterpret the owner's words. Source metadata is preserved separately from the clinical text and does not clutter the complaint field with dates, timestamps, or technical references.

Adding owner text never overwrites existing clinician-written content. The clinician confirms the insertion target and can edit the resulting text before saving. Objective findings, exam content, and diagnoses are never auto-populated from message content.

### Encounter-side message workspace

Each encounter shows linked messages and linked message attachments with navigation back to the original conversation. The encounter workspace also gains a collapsible messaging panel.

By default, that panel shows messages tagged with the current patient. The clinician can switch to the full client conversation when needed. From that panel, an authorized staff member can read, reply, save attachments to the gallery, associate messages with the encounter, and transfer selected text into complaint, anamnesis, or plan using the explicit clinician-confirmed actions above.

Real-time updates, delivery states, retry behavior, bot-disconnection handling, and role-based permissions continue to follow the existing inbox and messaging contracts.

### Send visit summary to owner

Completed encounters gain «Отправить владельцу». The clinician explicitly chooses what to include, such as conclusions, treatment plan, prescriptions, and attachments. The system generates a patient-facing document for preview, then prepares it in the existing composer for explicit send confirmation.

The document sent to the owner must be preserved as the exact version that was previewed and sent, not reconstructed later from mutable encounter data. The preserved outbound artifact includes the rendered patient-facing document and the metadata of what sections and files were included. Sending is blocked until a valid recipient is selected and the clinic bot can send.

## Changed Existing Functionality

The inbox thread gains gallery-save, encounter-link, and clinical-transfer actions on compatible messages and on selected groups. The patient gallery gains explicit send-to-owner actions and source provenance display. The encounter workspace gains linked-message display, a collapsible messaging panel, and an encounter-side send flow for completed visits.

The contact-based conversation model, one-Patient-tag-per-message rule, delivery statuses, retry rules, bot-disconnection behavior, staff role boundaries, and real-time update expectations remain intact. Contact relinking must preserve historical source references and clinical associations.

## Product Architecture Impact

This cycle adds integration contracts between existing bounded contexts rather than introducing a new runtime surface. Messaging remains the source of truth for conversation records and delivery state. The patient gallery remains the source of truth for clinical attachment metadata. Encounters remain the source of truth for clinical notes and visit status.

The product needs explicit source-reference records between encounters and messages, and between gallery records and source message attachments, while avoiding unnecessary file duplication. These source references must remain clinic-scoped, survive contact relinking, and preserve patient consistency checks. The browser does not enforce those rules; the server does.

The encounter-side message panel reuses the existing messaging and delivery mechanisms. The patient-facing summary send flow reuses the existing composer and outbound delivery path, but introduces a preserved immutable artifact representing the exact document version sent.

## Functional Nuances

- Gallery-save is only available for message attachments whose type and size are compatible with gallery rules. Conversation storage rules remain broader than gallery rules.
- Saving a message attachment to the gallery must not silently expose internal metadata back to the owner later.
- Duplicate prevention is by source attachment and patient context; the product should not let the same inbound file create repeated gallery records for the same patient by accident.
- “Связать с приёмом” and “Добавить в жалобы/анамнез/план” are separate actions with separate confirmations and separate effects.
- The automatically assembled owner-text draft preserves the original wording and order of selected messages, but stores dates, message ids, and other technical provenance outside the clinician-facing field text.
- A message linked to encounters remains in its one contact-based conversation. This cycle does not create a second thread per patient or per encounter.
- The encounter-side panel defaults to patient-tagged messages so the workspace stays clinically narrow, but the clinician can widen it to the full client conversation when needed.
- Sending anything externally always requires explicit confirmation. A prepared message or prepared visit summary is not sent automatically.
- If multiple contacts exist for a client, recipient selection is required at send time. This cycle does not define a permanent “primary messaging contact”.
- A completed encounter can send a patient-facing summary only through the existing delivery path and only to a recipient who has written to the current clinic bot.

## Data, Integrations, and Constraints

PostgreSQL remains the source of truth for contacts, conversations, messages, gallery metadata, encounters, and source-link records. File bytes stay on the existing attachment disk. Messaging and gallery may reference the same physical original where safe, but their product lifecycles remain independent.

The cycle must enforce clinic isolation, patient consistency, recipient validation, and existing staff permissions. A message without a Patient tag may only be sent into gallery or encounter flows after patient resolution from the linked client's animals. A message may link only to encounters of its tagged patient.

The cycle reuses existing messaging, attachment, encounter, authorization, delivery, and real-time mechanisms. It does not introduce a new bot, a new channel, or a new file store. It must preserve existing delivery statuses, retries, disconnection handling, and source references when contacts are relinked.

## Out of Scope for This Cycle

- Automated follow-ups, reminders, or campaign-like outbound messaging
- Separate patient chats, encounter chats, or any replacement of the contact-based conversation model
- A new communication channel beyond the existing clinic bot conversation flow
- Auto-populating objective findings, exam, or diagnoses from owner messages
- Implicit text transfer as a side effect of linking a message to an encounter
- Sending clinical metadata such as internal comments, anatomical region, VAS, or source references automatically to the owner
- Unrelated encounter-template redesign, specialty-form expansion, or broader Specialty Depth work
- Unrelated architectural refactoring outside the integration needed for this cycle

## Open Questions

None. Cycle placement, owner-text insertion behavior, many-to-many encounter links, source/provenance handling, recipient selection, and immutable sent-document preservation are decided above.
