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

# Bot commands

## Implementation Status
Status: Not Started

## Description
Each clinic keeps its own bot command set. `/start` and `/help` always exist, the clinic may add up to ten more commands, and an exact command in a private chat receives that clinic's current text as an ordinary outbound message from «Бот клиники». Saving the set also publishes the Telegram command menu.

## Requirements
- Store commands per clinic in PostgreSQL. `/start` and `/help` are built in: their menu label and reply can change, and they cannot be removed or reused as an extra command. The clinic may add at most 10 extra commands.
- A command name is 1–32 characters of Latin letters, digits, and underscore, stored lowercase because Telegram `setMyCommands` accepts only that form. Matching stays case-insensitive. The menu label is required and is 1–256 characters. The reply is required and is 1–4096 characters, the existing Telegram text limit in `apps/api/src/vetdietderm_api/messaging/content.py`. Reject a value outside those bounds with a Russian reason. An empty reply cannot be saved.
- Until the clinic saves a set, the active commands are these defaults, including on a connect that happens before anyone opens the editor:

  | Command | Menu label | Reply |
  | --- | --- | --- |
  | `/start` | Начать разговор | Здравствуйте. Напишите, что случилось с питомцем, и клиника ответит в этом чате. |
  | `/help` | Как написать в клинику | Напишите сообщение в этот чат. Клиника увидит его и ответит здесь. |

- Menu order is `/start`, `/help`, then extra commands in the order kept in settings.
- `GET /clinic-bot/commands` and `PUT /clinic-bot/commands` live on the staff API. Non-GET `/clinic-bot/*` is already limited to organization owner and admin in `require_clinical_access`. A member or viewer cannot save. The token and webhook secret stay off the response, the screen, logs, and stored errors.
- `PUT` replaces the clinic's set in one save. On success the reply texts are used immediately. The API then calls Telegram `setMyCommands` for the connected bot. If Telegram rejects the menu, the texts stay saved, replies still use them, and the response tells the screen to say «Меню Telegram не обновлено». Saving again retries the menu update.
- A successful connect or replace in `save_clinic_bot` publishes the current menu, using the defaults when the clinic has never saved a set. A menu failure does not roll back the connect. Disconnect keeps the stored texts, sends no new automatic reply, and does not answer commands that arrived while sending was refused. The next successful connect or replace publishes the menu again.
- While the bot is disconnected, a save still stores the texts and does not call Telegram.
- Reply only when a newly accepted private inbound message is exactly one command and has no file. The match is case-insensitive. `command@username` matches only when the username is this clinic's bot. Any text after the command, an unknown command, a caption that is only a command, and a file on the message stay ordinary inbound messages with no automatic reply.
- Decide the reply when the inbound row is first accepted. An edit, including an edit that later makes the text an exact command, does not send a reply.
- The first private message, including `/start`, still creates one contact and one conversation through `open_contact`. A later exact match replies again with the current text and does not create a second contact or conversation.
- The reply is one outbound text message on the existing delivery path: `author_label` is «Бот клиники», `author_user_id` is null, there is no file, button, or keyboard, and `delivery_status` starts at `queued` with `target_bot_id` set to the bot that received the command. Use the inbound message id as `idempotency_key` so the same inbound row cannot enqueue a second reply. Do not enqueue a reply when the clinic bot is missing or not `connected`.
- A queued bot reply then follows the existing disconnect rule in `process_next_delivery`. A write-role staff member retries a `failed` reply through the existing `POST /messages/{message_id}/retry`. Changing a command later does not rewrite stored messages.
- The owner's command stays unread under the current inbox rule. The automatic reply does not mark the conversation unread by itself: `_unread_conversations` ignores outbound rows with `author_user_id` null and `author_label` «Бот клиники», and intake does not advance the read cursor for that reply.
- «Настройки» shows the editor beside `ClinicBotSettings`. Owner and admin can edit labels, replies, add an extra command, remove an extra command, and reorder extras. Member and viewer do not see the save controls. Russian UI. The shipped default copy above is what the editor shows until the clinic replaces it.

## Acceptance Criteria
- A connected clinic that has never opened the editor answers an exact `/start` and `/help` with the default Russian text, and Telegram receives those two menu entries in that order.
- Owner or admin can change both built-in replies and labels, add up to 10 extra commands, and see a repeated exact command answered with the saved text. The eleventh extra command, a duplicate of `/start` or `/help`, an empty reply, an empty label, a too-long name, label, or reply, and a name outside Latin letters, digits, and underscore are rejected in Russian and leave the previous set in place.
- When Telegram rejects `setMyCommands`, the saved texts still answer the next exact command and «Настройки» shows «Меню Telegram не обновлено». Saving again retries the menu update. A successful connect or replace publishes the current menu.
- `/Start`, `/help@ThisBot`, and the same with the clinic bot username in any letter case reply. `/start please`, `/unknown`, a command caption on a file, and an edit that turns older text into `/start` do not reply. A command that arrives while the bot is disconnected is stored and is not answered after reconnect.
- The reply appears in the thread as an outbound message from «Бот клиники» with the existing queued, sent, failed, and unconfirmed states. A failed reply retries as that same row. The conversation becomes unread because of the owner's command and does not become unread only because the bot reply was stored.
- Member and viewer cannot save commands. The screen and stored menu error do not contain the bot token or webhook secret.

## Dependencies
Existing clinic bot connect and replace in `apps/api/src/vetdietderm_api/owners/clinic_bots.py`, private-update intake in `apps/api/src/vetdietderm_api/messaging/intake.py`, outbound delivery in `apps/api/src/vetdietderm_api/messaging/delivery.py`, and inbox read state in `apps/api/src/vetdietderm_api/messaging/read_state.py`. No other issue in this cycle. Chain the Alembic revision from the current head, `0053_conversation_read_states`, or from a later head already on the branch.

## Files Likely Touched
- `apps/api/alembic/versions/` — new revision after the current head
- `apps/api/src/vetdietderm_api/messaging/models.py`
- `apps/api/src/vetdietderm_api/messaging/schemas.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/messaging/read_state.py`
- `apps/api/src/vetdietderm_api/owners/telegram.py`
- `apps/api/src/vetdietderm_api/owners/clinic_bots.py`
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/api/src/vetdietderm_api/owners/router.py`
- `apps/clinic-web/src/app/_components/settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/clinic-bot-settings.tsx`
- `packages/api-contract/`
- `docs/PROJECT.md` — the sentences that say command replies are not shipped
- Existing intake tests that send `/start` and expect no outbound reply, including `apps/api/tests/integration/postgres/test_conversation_intake.py`

## Implementation Steps
- [ ] Add an Alembic revision chained from the current head. Create `clinic_bot_commands` with `uuid`, `clinic_id`, lowercase `name`, `menu_label`, `reply_text`, `sort_order`, and `is_builtin`, unique on (`clinic_id`, `name`). On `clinic_bots`, add `command_menu_status` constrained to `unsent`, `synced`, and `failed`, plus nullable `command_menu_error`.
- [ ] Add the SQLAlchemy model and Pydantic read/write schemas. `GET /clinic-bot/commands` returns the saved rows, or the two defaults when the clinic has no rows, in menu order, with the menu status. `PUT /clinic-bot/commands` accepts the full set.
- [ ] Validate the set on the server: both built-ins present, at most 10 extras, unique lowercase names, name pattern `^[a-z0-9_]{1,32}$`, label 1–256 characters, reply 1–4096 characters. Return a Russian 422 and do not replace the stored rows when validation fails.
- [ ] Add `set_my_commands` in `apps/api/src/vetdietderm_api/owners/telegram.py`. Publish `/start`, `/help`, then extras. Scrub tokens and webhook secrets from any stored Telegram description with the existing `scrub_secrets` helper.
- [ ] On a valid save, persist the texts first. Call `setMyCommands` only when that clinic's bot is `connected`. Set `command_menu_status` to `synced` or `failed`. A failed menu update keeps the new texts.
- [ ] After a successful connect or replace in `_save_clinic_bot`, publish the saved menu or the defaults. Keep the bot connected when the menu call fails, and record `failed` with «Меню Telegram не обновлено» available to the settings screen. Do not clear command rows on disconnect.
- [ ] In `_consume_update`, after the inbound row is first accepted and the update is not an edit, match the whole text with no file. On a match for a `connected` bot, insert one queued text reply authored «Бот клиники» with `idempotency_key` equal to the inbound message id and `target_bot_id` equal to `update.bot_id`. Skip the insert when the bot is not connected.
- [ ] Exclude those bot replies from `_unread_conversations`. Do not call `advance_read_cursor` for them.
- [ ] Add the command editor beside `ClinicBotSettings` in `apps/clinic-web/src/app/_components/settings.tsx`. Owner and admin load and save the set. Show «Меню Telegram не обновлено» when `command_menu_status` is `failed`. Hide save controls from member and viewer.
- [ ] Regenerate `packages/api-contract` from the updated OpenAPI schema.
- [ ] Update the `docs/PROJECT.md` sentences that say bot command replies are not shipped, so they describe clinic-configured `/start`, `/help`, and up to 10 extra commands.
- [ ] Update existing intake tests that treat `/start` as a normal inbound message with no reply, so they expect one bot reply only for an exact command accepted while the bot is connected.
- [ ] Walk through the acceptance criteria: defaults on connect, a saved extra command, a rejected eleventh command, a menu failure that still replies, no reply for extra text or a disconnected bot, and no unread flip from the bot reply alone.

## Verification
- Call `PUT /clinic-bot/commands` as owner with the two defaults plus one extra command and confirm the following exact `/start` is stored inbound and one outbound row exists with author «Бот клиники».
- Repeat the same command and confirm a second reply on the same conversation. Send `/start extra`, an unknown command, and a file whose caption is `/start`; confirm no new outbound row.
- Force `setMyCommands` to fail and confirm the texts remain, the next exact command still replies, and the settings payload exposes the menu failure without a token or webhook secret.
- Disconnect the bot, send `/help`, reconnect, and confirm that old command gained no reply. Confirm a member `PUT` returns 403.
- Run `pnpm --dir apps/clinic-web typecheck` and `pnpm --dir packages/api-contract check:generated`.
- In «Настройки», as owner, change `/help`, save, and confirm the screen shows the new text. As viewer, confirm the save controls are absent.
