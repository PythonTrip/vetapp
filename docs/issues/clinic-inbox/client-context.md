---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Not Started
complexity: M
criticality: High
---

# Client Context

## Implementation Status
Status: Not Started

## Description
The context panel tells the staff member who the Telegram contact is in this clinic. A write-role member can rename the contact locally, link or replace or clear the Client, and create a Client from the local name. Patients of that Client open the existing card and the existing appointment flow. The panel also shows whether the clinic bot can send, without revealing the token.

## Requirements
- Fill the context slot from `docs/issues/clinic-inbox/inbox-workspace.md`. The panel is staff-only because the page is already behind the clinical session. When no conversation is selected, the slot stays empty. The panel scrolls inside itself.
- Show the contact `local_name`, `username`, and `profile_name` from `GET /contacts/{contact_id}`. A write role (`owner`, `admin`, `member`) can save a new local name through `PATCH /contacts/{contact_id}` with `{ "local_name": string }`. The name is required after trim. Profile name and username are read-only. A viewer sees the local name as text and has no save control.
- When `client_uuid` is set, load that client with `GET /clients/{client_uuid}` and show the client name, the status «Клиент привязан», and the actions «Сменить клиента» and «Снять связь». When it is null, show «Клиент не привязан», «Привязать клиента», and «Создать клиента».
- «Привязать клиента» and «Сменить клиента» use the existing client search (`useClientsQuery` from `features/patients/hooks`). Choosing a row calls `PUT /contacts/{contact_id}/client` with `{ "client_uuid": uuid }`. «Снять связь» sends `{ "client_uuid": null }` on that same route. «Создать клиента» calls `POST /contacts/{contact_id}/client` with an empty body. The created client name is the current local name, and no Patient is created. Show the API error text on 404 or 422. A viewer does not see these actions.
- Load link history from `GET /contacts/{contact_id}/link-events` for every role that can open the conversation. Render each event with `actor_label`, the local date and time in `ru-RU`, and one of these lines: «Привязан клиент» when `previous_client_uuid` is null and `new_client_uuid` is set; «Связь снята» when `new_client_uuid` is null; «Клиент изменён» when both are set. When the new client still loads, append that client's name. This is the contact's own history, not a clinic-wide audit console.
- Patients are `GET /patients?client_uuid=<current client>`, the query added by `docs/issues/clinic-inbox/chat.md`. Each row shows the patient name, «Карточка», and «Запись». «Карточка» links to `/patients/{patient_uuid}`. «Запись» links to `/schedule?patient={patient_uuid}` for a write role and is absent for a viewer. In `ScheduleBoard`, read `patient` once: for a non-viewer, open the existing create dialog with that patient selected, duration `30`, visit type `consultation`, and empty start time. Do not change visit types, payment, reschedule, or cancel. A viewer opening that URL does not get the create dialog. If the client has no patients, omit both actions and show «Сначала добавьте пациента в разделе «Пациенты».» with a link to `/patients`.
- The channel block reads `GET /clinic-bot`. `status` `connected` shows «Бот подключён». `disconnected`, `error`, or a missing bot shows «Бот отключён» and «Отправка сообщений недоступна». Do not show `token`, `last_error`, `bot_id`, or the webhook secret. Owner and admin also get a link «Перейти в настройки» to `/settings`. Member and viewer do not. A viewer additionally sees «Только просмотр» and «В вашей роли отправка сообщений недоступна». History in the chat panel stays readable when the bot is disconnected. This panel does not implement the composer. The chat issue disables reply and attach.
- Keep controls at least 44px tall and use the existing semantic tokens. Do not add a Client page.

## Acceptance Criteria
- A linked contact shows the client name and «Клиент привязан». An unlinked contact shows «Клиент не привязан» and the two actions that attach or create a client.
- Renaming the local name persists after refresh. Profile name and username stay as returned by the API. A viewer cannot rename, link, unlink, relink, or create a client.
- Creating a client uses the local name and adds no patient. Link, unlink, and relink each append a row that this panel shows to a viewer who can read the conversation.
- Each current patient has «Карточка» opening `/patients/{id}`. A write role's «Запись» opens the existing schedule dialog with that patient selected and the time still empty. A client with no patients shows the «Пациенты» explanation and neither action. A viewer can open the card and cannot start an appointment.
- A disconnected or errored bot shows «Бот отключён» and «Отправка сообщений недоступна» without the token. «Перейти в настройки» is visible to owner and admin only. A viewer also sees «Только просмотр» and «В вашей роли отправка сообщений недоступна».
- `pnpm --filter vetdietderm-web check` passes.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` for the context slot and the selected contact.
- `docs/issues/clinic-inbox/chat.md` for `GET /patients?client_uuid=`.
- Existing contact, client-link, link-event, client, and clinic-bot routes. Existing `ScheduleBoard` create dialog and `/patients/{id}` card.
- Role names from the staff profile: `owner`, `admin`, `member`, and `viewer`.

## Files Likely Touched
- `apps/clinic-web/src/features/inbox/components/client-context.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/appointments/components/schedule-board.tsx`
- `apps/clinic-web/src/app/schedule/page.tsx`

## Implementation Steps
- [ ] Step 1: Add inbox client functions for get contact, patch local name, put client link, create client, list link events, get client, list patients by `client_uuid`, and get clinic bot.
- [ ] Step 2: Build the contact identity block and the write-role local-name editor.
- [ ] Step 3: Build the linked and unlinked client states, the existing client search, and the create-client action.
- [ ] Step 4: Render the link-event history with the three Russian lines and `ru-RU` timestamps.
- [ ] Step 5: Render patient rows with «Карточка» and write-role «Запись», and the empty-patient explanation linking to `/patients`.
- [ ] Step 6: Teach `ScheduleBoard` to open the existing create dialog from `?patient=` for a non-viewer, with the patient selected and the start time empty.
- [ ] Step 7: Add the bot channel block and the viewer sentences. Hide the settings link from member and viewer.
- [ ] Step 8: Run `pnpm --filter vetdietderm-web check` and walk the Acceptance Criteria as a write role and as a viewer.

## Verification
- Link a client through search, clear the link, and create a client. Confirm the audit lines appear for a second staff member with the viewer role, and that the viewer has no write controls.
- Open «Карточка» and confirm the existing patient card. Open «Запись» and confirm the schedule dialog has that patient and an empty time. Repeat with a client that has no patients.
- Set the bot to `disconnected` or `error` and confirm the channel copy, the absence of the token, and that owner/admin see «Перейти в настройки» while member and viewer do not.
- Run `pnpm --filter vetdietderm-web check`.
