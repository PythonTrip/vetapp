---
source_prd: docs/prd/2026-11-28_bot-commands-templates-files_prd.md
prd_id: 2026-11-28-bot-commands-templates-files
cycle_id: 2026-11-28-bot-commands-templates-files
cycle_slug: bot-commands-templates-files
project_doc: docs/PROJECT.md
status: Not Started
complexity: L
criticality: High
---

# Reply templates

## Implementation Status
Status: Not Started

## Description
A reply template is a clinic-wide title and text body. Organization owner and admin keep the list in «Настройки». A staff member who can write in «Сообщения» inserts one template into the draft and still sends the message themselves.

## Requirements
- A reply template is a different record from a bot command. It has a title and a body, both required, shared by the clinic, with no placeholders. The stored body is the exact text inserted into the draft.
- Title length is 1–120 characters. This cabinet limit is fixed here because the PRD requires a title and does not set a length. The body is 1–4096 characters, one Telegram message. Reject an empty title, an empty body, or a too-long value with a Russian reason and do not write the row.
- PostgreSQL is the source of truth. Create `clinic_reply_templates` with `uuid`, `clinic_id`, `title`, `body`, `created_at`, and `updated_at`.
- `GET /reply-templates` returns the clinic's templates, oldest first, to organization owner, admin, and member. A viewer receives 403.
- `POST /reply-templates`, `PATCH /reply-templates/{template_id}`, and `DELETE /reply-templates/{template_id}` are owner and admin only. Add that check in `require_clinical_access`, the same way non-GET `/visit-questionnaires/` is limited. Member and viewer receive 403 on those writes.
- Delete removes the template from the list only. Messages already sent stay as they were sent. There is no template foreign key on `conversation_messages`.
- In the «Сообщения» composer, a staff member with `canWrite` opens the clinic list and inserts one template. An empty draft becomes that body. A draft that already has text keeps that text and gains a newline plus the template body. Insert does not send, does not clear typed text, and does not attach a file. The staff member can edit the draft and send it through the existing send action.
- A viewer does not see the insert control. Refresh and the existing per-conversation draft in `inbox-context.tsx` stay in force: insert writes into that draft, and a later refresh keeps it until send or navigation clears it the way Clinic Inbox already does.
- «Настройки» shows the template editor beside the bot connection. Owner and admin can create, edit, and delete. The list can be empty. Russian UI. Tokens and webhook secrets stay off this screen.

## Acceptance Criteria
- Owner or admin can create a template with a title and body, edit both, and see it in `GET /reply-templates`. An empty title, an empty body, a title over 120 characters, and a body over 4096 characters are rejected in Russian and do not change the stored list.
- Delete removes the template from settings and from the composer list. A message that was sent after an earlier insert still shows the text that was sent.
- In «Сообщения», a write-role member with an empty draft inserts a template and sees that body in the draft, unsent. With text already in the draft, insert keeps that text, adds a newline, then the template body. The member can edit the draft and send it as a normal reply.
- A viewer does not see the insert control, and `GET /reply-templates` returns 403. A member `POST`, `PATCH`, or `DELETE` returns 403.
- An empty template list opens without changing the draft and says «Шаблонов пока нет».

## Dependencies
Existing «Настройки» screen in `apps/clinic-web/src/app/_components/settings.tsx`, the inbox composer draft in `apps/clinic-web/src/features/inbox/inbox-context.tsx`, and `require_clinical_access` in `apps/api/src/vetdietderm_api/auth.py`. No other issue in this cycle. Chain the Alembic revision from the current head, `0053_conversation_read_states`, or from a later head already on the branch.

## Files Likely Touched
- `apps/api/alembic/versions/` — new revision after the current head
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/router.py`
- `apps/api/src/vetdietderm_api/auth.py`
- `apps/clinic-web/src/app/_components/settings.tsx`
- `apps/clinic-web/src/features/inbox/components/composer.tsx`
- `apps/clinic-web/src/features/inbox/api.ts`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `packages/api-contract/`
- `docs/PROJECT.md` — the sentence that says shared reply templates are not shipped

## Implementation Steps
- [ ] Add an Alembic revision chained from the current head that creates `clinic_reply_templates` with `uuid`, `clinic_id`, `title`, `body`, `created_at`, and `updated_at`.
- [ ] Add the SQLAlchemy model and Pydantic schemas. Title is 1–120 characters. Body is 1–4096 characters. Both are required.
- [ ] Add `GET /reply-templates`, `POST /reply-templates`, `PATCH /reply-templates/{template_id}`, and `DELETE /reply-templates/{template_id}` on the staff API. Scope every query by the caller's clinic. Return 404 when the template is not in that clinic.
- [ ] In `require_clinical_access`, reject non-GET `/reply-templates` unless `org_role` is `owner` or `admin`. In the GET handler, reject `viewer` with 403. Return the clinic rows oldest first to owner, admin, and member.
- [ ] Add the template editor beside `ClinicBotSettings` in `apps/clinic-web/src/app/_components/settings.tsx`. Owner and admin create, edit, and delete. Show the Russian validation error from the API and leave the list unchanged when the save or delete fails.
- [ ] In `apps/clinic-web/src/features/inbox/components/composer.tsx`, show an insert control only when `canWrite` is true. Load `GET /reply-templates`. Insert writes into the existing draft: replace an empty draft with the body, or append a newline plus the body when the draft already has text. Do not call send.
- [ ] When the list is empty, show «Шаблонов пока нет» and leave the draft unchanged.
- [ ] Regenerate `packages/api-contract` from the updated OpenAPI schema.
- [ ] Update the `docs/PROJECT.md` sentence that says shared reply templates are not shipped, so it describes clinic-shared title-and-body templates inserted into the composer.
- [ ] Walk through the acceptance criteria: create, insert into an empty draft, insert below typed text, send the edited draft, delete the template, and confirm the sent message is unchanged. Confirm viewer and member permissions.

## Verification
- As owner, `POST` a template and `GET` it back. `POST` an empty body and confirm 422 with a Russian reason and no new row.
- As a write-role member, open «Сообщения», insert into an empty draft, then insert again after typing, and confirm the typed text is still there on its own line. Send the draft and confirm one normal outbound message.
- `DELETE` the template and confirm the sent message body is unchanged and the composer list no longer includes it.
- As viewer, confirm the insert control is absent and `GET /reply-templates` returns 403. As member, confirm `POST /reply-templates` returns 403.
- Run `pnpm --dir apps/clinic-web typecheck` and `pnpm --dir packages/api-contract check:generated`.
