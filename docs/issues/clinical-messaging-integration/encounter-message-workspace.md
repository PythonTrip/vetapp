---
source_prd: docs/prd/2026-11-29_clinical-messaging-integration_prd.md
prd_id: 2026-11-29-clinical-messaging-integration
cycle_id: 2026-11-29-clinical-messaging-integration
cycle_slug: clinical-messaging-integration
project_doc: docs/PROJECT.md
status: Done
complexity: S
criticality: High
---

# Encounter-side message workspace

## Implementation Status
Status: Done

## Description
The encounter workspace shows the messages linked to that visit and a collapsible conversation panel. The panel opens on the current patient's tags, can widen to the client conversation, and reuses the inbox actions for reply, gallery save, and encounter link. The clinician writes complaint, anamnesis, and plan in the encounter form.

## Requirements
- Add a collapsible panel on `apps/clinic-web/src/app/_components/encounter-workspace.tsx`, rendered while an encounter and its patient are open. The control is «Переписка». The first open state shows messages whose `patient_uuid` is the encounter patient.
- A second control, «Вся переписка клиента», loads every message in conversations of contacts currently linked to that patient's client. Switching back returns to the patient-tagged subset. Do not create a second thread or a per-encounter chat record.
- Above the live feed, list messages returned by `GET /encounters/{encounter_id}/message-links`, including their files. Each row links to `/messages?contact={contact_uuid}&message={message_uuid}`.
- Load contacts with the existing `GET /patients/{patient_id}/conversations` and messages with the existing `GET /contacts/{contact_id}/messages`. Refetch on the inbox interval `INBOX_REFRESH_MS`. Render delivery status, retry, and bot disconnection with `MessageBubble` and `BotStatus`. Do not add a transport.
- From the panel, a member, admin, or owner can reply through `Composer`, open `gallery-save-dialog.tsx`, and open `encounter-link-dialog.tsx` with this encounter preselected. A viewer sees the feed and the links without those write controls. The panel has no action that writes complaint, anamnesis, exam, plan, or diagnoses.
- Reply, gallery save, and link keep the contracts of those issues. The panel does not send on its own.
- Keep the panel inside the current encounter route. Closing it leaves the clinical form as it was.

## Acceptance Criteria
- Opening «Переписка» shows only messages tagged with this encounter's patient. «Вся переписка клиента» shows the other messages of the linked client, and the patient filter returns.
- Linked messages and their files are listed even when they are outside the current filter, and each link opens the original inbox message.
- Reply from the panel queues through the existing composer and shows the existing delivery state after refresh.
- Gallery save and encounter link are available to a writing role and hidden from a viewer.
- The panel does not create a conversation and does not change complaint, anamnesis, exam, plan, or diagnoses.
- A disconnected bot uses the same composer block as the inbox.

## Dependencies
- docs/issues/clinical-messaging-integration/messages-to-gallery.md
- docs/issues/clinical-messaging-integration/messages-to-encounters.md

## Files Likely Touched
- `apps/clinic-web/src/app/_components/encounter-workspace.tsx`
- `apps/clinic-web/src/features/encounters/components/encounter-messages.tsx`
- `apps/clinic-web/src/features/inbox/components/message-bubble.tsx`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/inbox/components/gallery-save-dialog.tsx`
- `apps/clinic-web/src/features/inbox/components/encounter-link-dialog.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`

## Implementation Steps
- [x] Add `encounter-messages.tsx` and mount it from `EncounterWorkspace` under the «Переписка» disclosure.
- [x] Default the feed to the patient tag filter. Add the client-wide switch using `GET /patients/{patient_id}/conversations` and `GET /contacts/{contact_id}/messages`, refreshed every `INBOX_REFRESH_MS`.
- [x] Render the linked-message list from `GET /encounters/{encounter_id}/message-links` with file markers and inbox links.
- [x] Embed `Composer` for the active contact, and pass the current encounter id into `gallery-save-dialog.tsx` and `encounter-link-dialog.tsx`.
- [x] Hide the write controls when `org_role` is `viewer`.

## Verification
- Open an in-progress encounter. Confirm the panel starts on that patient's tags, widens to the client conversation, and narrows again.
- Link a message from the panel and confirm it appears in the linked list and that complaint, anamnesis, exam, plan, and diagnoses stay unchanged.
- Save an eligible attachment to the gallery from the panel and confirm «В галерее» on the source message.
- Reply with the bot connected and confirm a queued outbound message. Disconnect the bot and confirm the composer blocks send.
- Sign in as a viewer and confirm the feed is readable and the write controls are absent.
- `pnpm typecheck` from the repo root.
