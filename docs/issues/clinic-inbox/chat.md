---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Done
complexity: M
criticality: Blocker
---

# Chat

## Implementation Status
Status: Done

## Description
Choosing a conversation opens its Telegram thread in the inbox chat panel. The staff member reads the history, sees delivery on outbound Telegram messages, and replies with text, one allowed file, or both. A message can carry one Patient tag. The composer never sends staff metadata, and a stored message cannot be edited or deleted.

## Requirements
- Fill the chat slot from `docs/issues/clinic-inbox/inbox-workspace.md`. When `contactId` is null, keep «Выберите переписку». When the conversation has no messages, show «В переписке пока нет сообщений».
- Add `GET /contacts/{contact_id}/messages/page` on the existing messaging router. Query `before` is an optional message UUID in that conversation, and `limit` defaults to 50 and accepts 1 through 50. The response model is `ConversationMessagePage` with `messages: list[ConversationMessageRead]` and `has_earlier: bool`. Without `before`, return the latest page, ordered by `occurred_at` then `uuid` ascending. With `before`, return the page strictly older than that message, in the same order. `has_earlier` is true when an older message remains. Leave `GET /contacts/{contact_id}/messages` returning the full list so existing callers stay intact. A foreign contact returns 404 with detail `Запись не найдена`.
- The thread opens on the latest page, grouped by the local calendar day, oldest loaded message at the top. A control «Ранее» loads the next older page when `has_earlier` is true and keeps the scroll offset on the message that was at the top. The page size 50 is the engineering choice for history.
- Inbound and outbound messages are distinct by alignment and an explicit label («Входящее» / «Исходящее»), not by color alone. An outbound message shows `author_label`. Text uses `whitespace-pre-wrap`. An inbound message with `edited_at` set shows «изменено». A message with `origin` `owner_cabinet` stays in the thread, shows its original `occurred_at` and `author_label`, and does not show a delivery status.
- An image with `has_attachment` is shown from `GET /messages/{message_id}/file` through the same-origin `/api` client and can be downloaded. A PDF is a file row with «Скачать PDF» and the same endpoint. If that request fails, the row says «Вложение недоступно». When `unsupported_attachment` is true and `has_attachment` is false, the row says «Пришёл файл, он не сохранён». These files are not written to the lesion gallery and do not call the patient attachment API.
- The message menu can set or clear the one Patient tag through the existing `PATCH /messages/{message_id}` body `{ "patient_uuid": UUID | null }`. The choices are the patients returned by `GET /patients?client_uuid=<current client>`. Add that optional query to `list_patients` in `apps/api/src/vetdietderm_api/patients/router.py`. When `client_uuid` is set, filter `Patient.client_uuid` and `Patient.tenant_id` to the current clinic, order by `Patient.name`, and limit 200. When `client_uuid` is absent, keep the current name search and the 50-row cap. A tag whose `patient_current` is false stays visible as «историческая метка» and is not offered again until that patient belongs to the current client. The existing 422 detail `Пациент не относится к текущему клиенту контакта` is shown on a rejected tag. A viewer sees the tag and does not get the menu actions.
- Delivery on an outbound message with `origin` `telegram` uses only the stored status, in Russian, and never says the person read it:
  - `queued`: «Ожидает отправки».
  - `sent`: «Отправлено».
  - `failed`: «Не удалось отправить». If `delivery_error` contains `blocked by the user`, also show «Получатель заблокировал бота». Otherwise also show «Сообщение не принято». Do not render `delivery_error`, the bot token, or the webhook secret.
  - `unconfirmed`: «Отправка не подтверждена» and «Telegram мог принять сообщение. Отправить эту запись ещё раз нельзя.» No retry control.
- A write-role staff member (`owner`, `admin`, or `member`) sees «Повторить отправку» only when `delivery_status` is `failed`. It calls the existing `POST /messages/{message_id}/retry`. A 409 shows the detail `Повторить можно только неудачную отправку`.
- The composer is labeled «Ответ в Telegram». It edits the workspace draft for this contact: text, one file, or both. The chosen file name is shown with «Убрать файл». Accept only JPEG, PNG, WebP, GIF, and PDF, up to 8 MiB. Reject other types with «Допустимы JPEG, PNG, WebP, GIF и PDF» and larger files with «Файл больше 8 МБ» before the request. Send is disabled when there is neither text nor a file.
- Send calls the existing `POST /contacts/{contact_id}/messages` as multipart form `text` and optional `file`, with header `Idempotency-Key`. Generate the key when the staff member presses send, reuse it if that request fails on the network, and generate a new key after the server accepts the message or the draft changes. The payload is only the text and the one file. Do not put author, delivery, tags, link state, or bot errors into the Telegram body.
- Disable reply, attach, and retry when `GET /clinic-bot` has `status` other than `connected`, including a missing bot. The composer then shows «Бот отключён» and «Отправка сообщений недоступна». A viewer (`org_role` `viewer`) also cannot send, attach, tag, or retry. Do not show the bot token, `last_error`, or the webhook secret. Do not add edit or delete of a stored message.
- On each latest-page result, write `newestVisibleMessageId` to the newest loaded message UUID. Set `pinnedToLatest` true when the thread is scrolled to the latest message, and false when the staff member has scrolled up. Loading an older page and refreshing must not send the draft or clear `contactId`.
- After the API change, run `pnpm api:generate` and commit the generated contract files with the code. Do not hand-edit `packages/api-contract/openapi.json` or `packages/api-contract/src/generated.ts`.

## Acceptance Criteria
- Selecting a conversation shows the latest 50 messages, oldest at the top among them, with day groups. «Ранее» prepends the older page without jumping away from the message the staff member was reading and without sending the draft.
- Inbound and outbound messages are distinguishable without color. Line breaks survive. An edited inbound message shows «изменено». An `owner_cabinet` message has no delivery status.
- An image displays and downloads. A PDF downloads. A missing stored file shows «Вложение недоступно». An unstored inbound file shows «Пришёл файл, он не сохранён». No lesion-gallery row is created.
- A write-role user can tag a patient of the current client, clear the tag, and cannot choose a patient of another client. A historical tag remains visible as «историческая метка». A viewer sees the tag and cannot change it.
- Queued, sent, failed, and unconfirmed copy matches Requirements. A blocked recipient is named. Retry is offered only for `failed` and only to a write role. Unconfirmed has no retry.
- A send with text, with one allowed file, and with both, creates one outbound message. An empty send stays disabled. A second file is refused. A viewer and a disconnected bot cannot send or attach. Refresh and «Ранее» keep the unsent draft.
- `pnpm api:check` and `pnpm --filter vetdietderm-web check` pass.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` for the chat slot, draft state, `pinnedToLatest`, `newestVisibleMessageId`, and the message query key.
- Existing messaging routes in `apps/api/src/vetdietderm_api/messaging/router.py`: full message list, send, retry, patient tag, and file download.
- Existing `GET /clinic-bot` and `require_clinical_access` write gate. This issue does not change role rules.
- `GET /patients?client_uuid=` is added here and is reused by `docs/issues/clinic-inbox/client-context.md`.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/patients/router.py`
- `apps/api/src/vetdietderm_api/patients/repository.py`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/components/chat-panel.tsx`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/patients/api.ts`
- `packages/api-contract/openapi.json`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Step 1: Add `ConversationMessagePage` and `GET /contacts/{contact_id}/messages/page` with the 50-message window described in Requirements. Leave the full-list route unchanged.
- [ ] Step 2: Add optional `client_uuid` to `GET /patients` with the clinic filter, name order, and 200-row limit, without changing the current search when the parameter is absent.
- [ ] Step 3: Run `pnpm api:generate`.
- [ ] Step 4: Add inbox API functions for the message page, file download, send, retry, tag update, and `GET /clinic-bot`, using the shared staff client so the cookie and CSRF header are included.
- [ ] Step 5: Build the thread UI: day groups, direction labels, author, line breaks, edited mark, owner-cabinet messages, images, PDFs, and the two missing-file sentences.
- [ ] Step 6: Add the patient-tag menu with current-client choices and the historical-tag label. Hide the actions from a viewer.
- [ ] Step 7: Add delivery copy and the failed-only retry control.
- [ ] Step 8: Bind the composer to the workspace draft, enforce the file rules, and send with `Idempotency-Key`. Disable it for a viewer and for a bot whose status is not `connected`.
- [ ] Step 9: Publish `newestVisibleMessageId` and `pinnedToLatest` from the scroll position. Confirm «Ранее» and refresh do not send or clear the draft.
- [ ] Step 10: Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`, then walk the Acceptance Criteria.

## Verification
- Load a conversation with more than 50 messages and confirm the first view is the latest page and «Ранее» loads older messages without a reload or a send.
- Send text, send one PNG under 8 MiB, and confirm a second file and an empty composer cannot be submitted.
- Compare queued, sent, failed, blocked, and unconfirmed rows with the Russian copy in Requirements. Retry a failed row and confirm an unconfirmed row has no retry.
- Tag a current patient, confirm a foreign patient is rejected, and confirm a viewer cannot open the tag actions.
- Disconnect the bot from settings and confirm the composer shows «Бот отключён» and «Отправка сообщений недоступна» without the token.
- Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`.

## SDD evidence
- issue=chat profile=standard attempt=0 fixes=0/2 reformat=not used. Named profile mega-implementer. No fallback.
- Development report DONE_WITH_CONCERNS. Developer verification limited. HEAD d2fe6733bfb707cee45284552f6e7ad49c264e49, worktree dirty.
- Passed: pnpm api:check; pnpm --filter vetdietderm-web check; inbox tests 19; api-client tests 11.
- Skipped: API integration tests because PostgreSQL timed out and the Docker daemon is not running. Signed-in browser, live Telegram, a clinic with more than 50 messages, and disconnecting the bot in settings were not run.
- Review attempt 0: Spec FAIL (SPEC-1 Important). Standards PASS. Do not mark Done.
- SPEC-1: pinnedToLatest is inbox-global and is not reset when contactId changes, so the next conversation can stay at the top of the latest page.
- Diagnosis attempt 0: READY_FOR_FIX. Root cause: one inbox-wide pinnedToLatest is not reset by setContactId, and the remounted ChatPanel scrolls to the latest message only when that flag is already true. Two red tests remain in apps/clinic-web/src/features/inbox/chat.test.tsx.
- Repair attempt 1, fixes 1/2: DONE. setContactId sets pinnedToLatest when the contact id changes. chat vitest 15 passed. clinic-web check passed. Verification remains limited: API integration, signed-in browser, live Telegram, a 50+ clinic, and settings bot disconnect were not run. HEAD d2fe6733bfb707cee45284552f6e7ad49c264e49, worktree dirty.
- Review attempt 1: Spec PASS, Standards PASS, 0 findings. SPEC-1 closed. Fixes 1/2. Reformat not used. Named profiles mega-implementer, mega-reviewer, mega-diagnoser. No fallback. Issue Done.
- Cycle 2026-11-28-clinic-inbox stays In Progress. Other cycle issues are not Done.
