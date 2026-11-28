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

# Conversation List

## Implementation Status
Status: Done

## Description
The list is every conversation in the clinic, newest message first. Each row shows the contact's local name, the latest message time, a one-line preview, unread state, and whether a Client is linked. Search and the three filters narrow that list. The same unread conversation count is the list heading and the badge on «Сообщения».

## Requirements
- Add `GET /inbox/conversations` on the messaging router. It returns every conversation in `request.state.tenant_id`, ordered by the latest message `(occurred_at, uuid)` descending. A conversation with no messages sorts after those, by `clinic_conversations.created_at` descending. The row model `InboxConversationRead` includes `contact_uuid`, `conversation_uuid`, `local_name`, `profile_name`, `username`, `client_uuid`, `client_name`, `patient_names: list[str]`, `latest_at: datetime | null`, `preview: str | null`, and `unread: bool`. `patient_names` are the names of patients whose `client_uuid` is the contact's current client, ordered by name. They are presentation only.
- `preview` is the latest message body with newlines collapsed to spaces. When the body is empty and `has_attachment` is true, use «Изображение» for an image content type and «PDF» for `application/pdf`. When the body is empty, there is no stored file, and `unsupported_attachment` is true, use «Файл не сохранён». When the body is empty and none of those apply, use «Сообщение без текста». `latest_at` is that message's `occurred_at`.
- `unread` calls `unread_message_exists` from `docs/issues/clinic-inbox/read-state.md` for `request.state.user["user_id"]`. Add `GET /inbox/unread-count` returning `{ "count": int }` from `unread_conversation_count` for that same user. The count is conversations, not messages. Do not change who may send.
- The list slot shows these rows. The heading is the unread count in Russian: «Нет непрочитанных диалогов» at 0; otherwise `1 непрочитанный диалог`, `2 непрочитанных диалога`, `5 непрочитанных диалогов`, with the teen exception (`11`–`14` use «непрочитанных диалогов») and the same rule at 21, 22, and 25. Put that plural in `apps/clinic-web/src/features/inbox/plural.ts`. The heading count is the clinic total from `GET /inbox/unread-count`. A search or filter does not change it.
- On the «Сообщения» item added by `docs/issues/clinic-inbox/messages-navigation.md`, show that same count in the sidebar and in the compact nav. Hide the badge when the count is 0. The badge accessible name uses the same plural string.
- Each row shows the local name, the time, the preview, an unread marker that is not color alone (the word «Непрочитано» or its absence), and the link state. A linked row shows `patient_names` joined by a comma and the status «Связан». An unlinked row shows «Не привязан». Times use the browser local calendar and `ru-RU`: `HH:mm` when `latest_at` is today, «Вчера» when it is yesterday, and a numeric date otherwise. A row with no `latest_at` omits the time.
- Search is client-side. The field placeholder is «Имя, клиент или Telegram». It matches `local_name`, `profile_name`, `username`, and `client_name`, case-insensitive. It does not match message text or `patient_names`.
- Filters are «Все», «Непрочитанные», and «Не привязаны». «Все» is the default. «Непрочитанные» keeps `unread` rows. «Не привязаны» keeps rows whose `client_uuid` is null. The filter and the search both apply.
- When the clinic has no conversations, show «Пока нет сообщений» and «Переписка появится после первого сообщения боту клиники.» When the clinic has conversations but the search or filter leaves none, show «Диалоги не найдены». Loading shows «Загрузка диалогов…». A failed load shows the API error and «Повторить».
- Choosing a row sets the workspace `contactId` and, below the `md` breakpoint, sets `panel` to `chat`. It does not send the draft or drop the draft of another contact. The workspace poll refreshes this list without clearing the selection.

## Acceptance Criteria
- Rows are newest message first. The preview is text, «Изображение», «PDF», «Файл не сохранён», or «Сообщение без текста» according to Requirements. Times follow today, «Вчера», and a date.
- A linked row shows the current client's patient names and «Связан». An unlinked row shows «Не привязан». Searching those patient names returns no match. Searching the local name, the Telegram profile name, the username, or the client name does.
- «Непрочитанные» and «Не привязаны» filter the rows. An empty clinic shows «Пока нет сообщений». A search with no rows shows «Диалоги не найдены».
- The heading and the «Сообщения» badge share `GET /inbox/unread-count`. The badge is absent at 0. The plural strings for 1, 2, 5, 11, and 21 match Requirements. Filtering the list does not change the heading count.
- Selecting a row opens that conversation and keeps any unsent draft. Below 768px the chat panel becomes the active panel.
- `pnpm api:check` and `pnpm --filter vetdietderm-web check` pass.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` for the list slot, `contactId`, and the conversations query key.
- `docs/issues/clinic-inbox/read-state.md` for `unread_message_exists` and `unread_conversation_count`.
- `docs/issues/clinic-inbox/messages-navigation.md` for the «Сообщения» navigation item that receives the badge.
- Existing `clinic_contacts`, `clinic_conversations`, `conversation_messages`, `clients`, and `patients`.

## Files Likely Touched
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/plural.ts`
- `apps/clinic-web/src/features/inbox/components/conversation-list.tsx`
- `apps/clinic-web/src/app/_components/app-shell.tsx`
- `packages/api-contract/openapi.json`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [x] Step 1: Add `InboxConversationRead`, `GET /inbox/conversations`, and `GET /inbox/unread-count` using the read-state helpers and the preview rules.
- [x] Step 2: Run `pnpm api:generate`.
- [x] Step 3: Add the inbox list and unread-count client functions on the conversations query key.
- [x] Step 4: Add `plural.ts` and the list heading.
- [x] Step 5: Render rows, search, filters, empty states, loading, and error with «Повторить».
- [x] Step 6: Show the unread badge on the sidebar and compact «Сообщения» items, hidden at zero.
- [x] Step 7: Selecting a row sets `contactId` and, below `md`, `panel` `chat`, without sending or clearing drafts.
- [x] Step 8: Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`, then walk the Acceptance Criteria.

## Verification
- Seed or use conversations that cover text, image-only, PDF-only, an unstored file, a linked client with patients, and an unlinked contact. Confirm order, previews, times, and link labels.
- Search a patient name and confirm it does not match. Search the client name and the Telegram username and confirm they match.
- Apply each filter, confirm the empty-search sentence, and confirm an empty clinic uses the other sentence.
- Compare the heading and the nav badge at 0, 1, 2, and 5. Confirm a filter does not change the heading.
- Select a row with an unsent draft on another conversation and confirm that draft is still there when returning.
- Run `pnpm api:check` and `pnpm --filter vetdietderm-web check`.

## SDD Evidence
- attempt 0, profile standard, fixes 0/2, reformat not used, named profile mega-implementer.
- development DONE_WITH_CONCERNS. Verification limited. HEAD aa9a68304b341563ba552e27698c0f85c6656b62, worktree dirty.
- Passed: pnpm api:check; pnpm --filter vetdietderm-web check; preview unit test; Happy DOM list, plural, workspace, and chat (30).
- Skipped: integration test because PostgreSQL 127.0.0.1:15432 timed out; signed-in browser walk, covered in Happy DOM instead.
- Self-review SELF-1 Minor: order, patient names, and unread flags were not executed on PostgreSQL.
- Next: review-change, both axes.
- review PASS. Spec PASS, Standards PASS, findings 0. Reviewer: mega-reviewer. Reformat not used.
- Accepted. Fixes 0/2. Integration pytest and signed-in browser remain explicit skips.
