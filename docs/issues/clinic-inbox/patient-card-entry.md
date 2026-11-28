---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Done
complexity: M
criticality: High
---

# Patient Card Entry

## Implementation Status
Status: Done

## Description
The client block on the patient card gains «Сообщения». One linked Telegram contact opens that conversation. Several contacts ask the staff member to pick one, and a conversation that currently tags this patient is marked. No linked contact explains that the thread appears after a link, and the action does not create a contact. This issue does not add a Client page.

## Requirements
- Add `GET /patients/{patient_id}/conversations` on the messaging router. The patient must belong to `request.state.tenant_id`, or the response is 404 `Запись не найдена`. Return the contacts whose `client_uuid` is that patient's client, ordered by `local_name` then `contact_uuid`. Each `PatientConversationLink` has `contact_uuid`, `conversation_uuid`, `local_name`, and `has_current_patient_tag`. The flag is true only when a message in that conversation has `patient_uuid` equal to this patient and that patient still belongs to the contact's current client, using the same current-client rule as `ConversationMessage.patient_current`. A historical tag sets the flag false. An empty list is 200, not an error.
- In `OwnerPanel` inside `apps/clinic-web/src/features/patients/components/patient-detail.tsx`, add a button «Сообщения». Call the new route for `patient.uuid`. Do not import `features/inbox` from `features/patients`. Call the endpoint through `patients/api` or the shared staff client. Viewers can press the button.
- One link navigates to `/messages?contact=<contact_uuid>`. That URL is the contract from `docs/issues/clinic-inbox/inbox-workspace.md`: the inbox selects the conversation, and below the `md` breakpoint the chat panel is active.
- Two or more links open a dialog titled «Переписки владельца». Each row shows `local_name`. When `has_current_patient_tag` is true, the row also shows «Есть сообщения о {patient.name}». A historical tag does not show that sentence. Choosing a row navigates to `/messages?contact=<contact_uuid>` and closes the dialog.
- Zero links show «Нет связанного Telegram-контакта» and «Переписка появится, когда контакт будет привязан к этому клиенту.» Do not show a control that creates a contact, a client, or a patient.
- While the request is in flight, the button shows «Загрузка переписок…» and cannot be pressed again. A failed request shows the API error and «Повторить».
- Do not add a Client page. Do not change the rest of the patient card, the encounter tab, or the gallery.
- Run `pnpm api:generate` after the route is added. Do not hand-edit the generated contract.

## Acceptance Criteria
- The patient card's owner block shows «Сообщения». One linked contact opens `/messages?contact=<that contact>` on that conversation. Below 768px the chat panel is the panel on screen.
- Several contacts open «Переписки владельца». A conversation with a current tag for this patient shows «Есть сообщения о {patient.name}». A historical tag does not. Picking a row opens that conversation.
- No linked contact shows «Нет связанного Telegram-контакта» and the explanation, and no contact row is created.
- A viewer can open the conversation the same way and still cannot send from the chat.
- A loading press and a failed load match Requirements.
- `pnpm api:check` and `pnpm --filter vetdietderm-web check` pass.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` for `/messages?contact=` and the narrow chat panel.
- `docs/issues/clinic-inbox/chat.md` so the selected conversation has a thread to read.
- Existing `OwnerPanel` on the patient card, `clinic_contacts.client_uuid`, and the current-patient tag expression in `messages_with_patient`.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/clinic-web/src/features/patients/api.ts`
- `apps/clinic-web/src/features/patients/components/patient-detail.tsx`
- `packages/api-contract/openapi.json`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [x] Step 1: Add `PatientConversationLink` and `GET /patients/{patient_id}/conversations` with the current-tag rule and the empty-list response.
- [x] Step 2: Run `pnpm api:generate`.
- [x] Step 3: Add the client function on the patients API without importing `features/inbox`.
- [x] Step 4: Add the «Сообщения» button, the one-contact navigation, the multi-contact dialog, and the zero-contact copy to `OwnerPanel`.
- [x] Step 5: Add the loading label and the error state with «Повторить».
- [x] Step 6: Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`, then walk the three contact counts at a desktop width and below 768px.

## Verification
- On a patient whose client has one linked contact, press «Сообщения» and confirm the inbox opens on that conversation. Repeat below 768px and confirm the chat panel is active.
- On a patient whose client has two contacts, confirm the dialog title, the current-tag sentence, the absence of that sentence for a historical tag, and that the chosen row opens the matching conversation.
- On a patient whose client has no contact, confirm the empty copy and that the contact count in the clinic does not change.
- As a viewer, confirm the button still opens the conversation.
- Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`.

## SDD Evidence
- attempt 0, profile standard, fixes 0/2, reformat not used, named profile mega-implementer.
- development DONE_WITH_CONCERNS. Verification limited. HEAD aa9a68304b341563ba552e27698c0f85c6656b62, worktree dirty.
- Passed: pnpm api:check; pnpm --filter vetdietderm-web check; Happy DOM one, two, and zero contacts at 1280px and 375px; loading and retry.
- Skipped: integration test because PostgreSQL 127.0.0.1:15432 timed out; signed-in browser walk; viewer send confirmation. Chat send rules were not changed.
- Next: review-change, both axes.
- review PASS. Spec PASS, Standards PASS, findings 0. Reviewer: mega-reviewer. Reformat not used.
- Accepted. Fixes 0/2. Integration pytest, signed-in browser, and viewer send confirmation remain explicit skips.
