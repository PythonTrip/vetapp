---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Not Started
complexity: L
criticality: Blocker
---

# Read State

## Implementation Status
Status: Not Started

## Description
Each staff member has a private read cursor for each clinic conversation. Opening the visible latest messages marks them read for that person only. A later inbound message, or another staff member's reply, makes the conversation unread again. The author's own send marks it read for the author. A viewer has the same read state and still cannot write.

## Requirements
- Add Alembic revision `0053_conversation_read_states` with `down_revision = "0052_outbound_delivery"`. Create `conversation_read_states` with `uuid` UUID primary key (UUIDv6), `clinic_id` UUID not null, `conversation_uuid` UUID not null foreign key to `clinic_conversations.uuid` ON DELETE CASCADE, `user_id` UUID not null, `read_through_occurred_at` timestamptz null, `read_through_message_uuid` UUID null foreign key to `conversation_messages.uuid` ON DELETE SET NULL, and `updated_at` timestamptz not null. Unique constraint `uq_conversation_read_states_user` on `(clinic_id, conversation_uuid, user_id)`. Do not alter delivery statuses, contact columns, or file columns. Staff accounts stay in module-auth, so `user_id` has no local user foreign key.
- A conversation is unread for a user when it has a message whose `(occurred_at, uuid)` is strictly after that user's cursor. Compare `occurred_at` first, then `uuid`. No cursor and at least one message means unread. No messages means not unread, whether or not a cursor exists. Put this comparison in `apps/api/src/vetdietderm_api/messaging/read_state.py` as `unread_message_exists(session, clinic_id, user_id, conversation_uuid) -> bool` and `unread_conversation_count(session, clinic_id, user_id) -> int`. The count is conversations, not messages.
- Add `POST /contacts/{contact_id}/read` with body `{ "through_message_uuid": UUID | null }` and `extra = forbid`. The message must belong to that contact's conversation in `request.state.tenant_id`, or the response is 404 `Запись не найдена`. A non-null id sets the caller's cursor to that message's `occurred_at` and `uuid`. Null is accepted only when the conversation has no messages, and it stores a cursor with both read-through fields null so the empty conversation stays read. Another staff member's cursor does not move.
- In `require_clinical_access`, after the existing `/v1/staff` prefix strip, let a viewer call only this mark route. Treat a POST whose path matches `/contacts/{uuid}/read` like the assessments exception: skip the viewer write denial for that path alone. Viewer POST to send, retry, tag, rename, link, and client create still returns 403 `Роль наблюдателя разрешает только просмотр`.
- Inside `send_contact_message`, after the new outbound row is flushed and before commit, advance the author's cursor to that message in the same transaction. A rolled-back send must not advance the cursor. Replaying the same `Idempotency-Key` advances the author's cursor if it is still behind that message, and does not advance anyone else's cursor.
- From the inbox workspace, when `contactId` is set, `pinnedToLatest` is true, and `newestVisibleMessageId` is set, POST the mark for that contact and message. Do this when the selection changes and when a newer visible id appears while the thread stays pinned to the latest message. When `pinnedToLatest` is false, do not advance the cursor. The request uses the shared staff API client. A refresh that does not change the visible id does not send a chat message and does not clear the draft.
- Run `pnpm api:generate` after the route is added. Do not hand-edit the generated contract.

## Acceptance Criteria
- Two staff members in the same clinic can have different cursors for one conversation. Marking read as one of them leaves the other unread.
- Opening the latest visible message marks every message at or before that `(occurred_at, uuid)` read for the caller. A message that arrives later, including another staff member's outbound reply, makes `unread_message_exists` true again.
- The author's successful send leaves the conversation read for the author and unread for a colleague who had already read the older history.
- A viewer can POST the mark and still receives 403 on send, retry, rename, link, tag, and client create.
- With the thread pinned to the latest message, the workspace posts the mark. Scrolled up, a newer polled message does not move the cursor. The draft is not sent.
- A conversation with no messages does not increment `unread_conversation_count`.
- `pnpm api:check` passes.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` for `contactId`, `pinnedToLatest`, `newestVisibleMessageId`, and the inbox context. Those two flags are fields on that context. This issue posts the mark from their values. It does not require another issue to create the table or the route.
- Existing `conversation_messages`, `clinic_conversations`, and `send_contact_message` in `apps/api/src/vetdietderm_api/messaging/router.py`.
- Current Alembic head `0052_outbound_delivery`.

## Files Likely Touched
- `apps/api/alembic/versions/0053_conversation_read_states.py`
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/read_state.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/auth.py`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/use-read-state.ts`
- `packages/api-contract/openapi.json`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Step 1: Add the Alembic revision and the `ConversationReadState` model with the columns and unique constraint in Requirements.
- [ ] Step 2: Add `unread_message_exists` and `unread_conversation_count` using the `(occurred_at, uuid)` comparison.
- [ ] Step 3: Add `POST /contacts/{contact_id}/read` and the viewer exception limited to that path.
- [ ] Step 4: Advance the author's cursor inside `send_contact_message` before commit, including an idempotent replay that is still behind.
- [ ] Step 5: Run `pnpm api:generate`.
- [ ] Step 6: Add `markConversationRead` on the inbox API client and `use-read-state.ts` that posts when the workspace is pinned to a visible message id.
- [ ] Step 7: Confirm a scrolled-up thread does not post a newer cursor and that the draft is untouched.
- [ ] Step 8: Run `pnpm api:check` and walk the two-user, viewer, and own-send cases in Acceptance Criteria.

## Verification
- Apply the migration on a local database and confirm `conversation_read_states` exists with the unique user constraint.
- As two users, mark one conversation read for the first and confirm the second still counts as unread. Insert or send a later message and confirm the first user becomes unread until they mark the new id.
- Send as the author and confirm only the author's cursor moves to that message.
- Call the mark route as a viewer and confirm 200. Call send as that viewer and confirm 403.
- In the open inbox, pin the thread to the bottom and confirm one mark request. Scroll up, let the poll run, and confirm the cursor stays put.
- Run `pnpm api:check`.
