---
source_prd: docs/prd/2026-12-07_interactive-bot-commands_prd.md
prd_id: 2026-12-07-interactive-bot-commands
cycle_id: 2026-12-07-interactive-bot-commands
cycle_slug: interactive-bot-commands
project_doc: docs/PROJECT.md
status: Done
complexity: M
criticality: High
---

# Running Bot Builder scenario

## Implementation Status
Status: Done

## Description
`GET/PUT /clinic-bot/flow` and `PUT /clinic-bot/runtime` stay in place. While a scenario is running, it still handles the command entries and callback values it already recognizes. Every other exact command, and every command-button callback, uses the command path. The command settings screen only explains that some commands may be answered by the scenario first.

## Requirements
- Do not remove or replace `GET/PUT /clinic-bot/flow` or `PUT /clinic-bot/runtime`. Do not add a flow editor, a start control, or a stop control to «Настройки».
- Before changing intake, read `apps/bot_builder/src/vetdietderm_bot_builder/router.py` and `apps/bot_builder/src/vetdietderm_bot_builder/dialog.py`. Leave the flow document, revision, and `flow_running` behavior in place.
- While `flow_running` is true, `transition` still claims an exact command whose name is in `flow.entries`, and a callback whose data is `{cursor}:{row}:{col}` for the current dialog state. Those updates do not also queue a command-path reply.
- Every other exact command uses the command path, including hidden and disabled commands under the rules already implemented. A `cmd:` callback is never read as a scenario button.
- When `flow_running` is true, the command settings screen shows `Часть команд может сначала отвечать по запущенному сценарию.` The notice has no start or stop action.
- Expose `flow_running` on `BotCommandsRead` so the screen can show the notice without calling the flow editor routes.
- Keep the existing save guard that refuses to drop a command name still referenced by `flow.entries`. Do not translate that guard into a start/stop control.

## Acceptance Criteria
- `GET/PUT /clinic-bot/flow` and `PUT /clinic-bot/runtime` still return their current responses. The settings screen has no control that calls the runtime route.
- With a scenario running, an exact command that is a flow entry queues the scenario state text and does not also queue the command-path reply.
- With a scenario running, an exact command that is not a flow entry queues the command-path reply.
- A scenario callback `{cursor}:{row}:{col}` still moves the scenario. A `cmd:` callback still runs the command button and does not move the scenario.
- When `flow_running` is true, the command card shows the Russian notice and no start or stop button. When it is false, the notice is absent.

## Dependencies
- `docs/issues/interactive-bot-commands/command-list.md` — the command path must already distinguish enabled, hidden, and command-button callbacks so this issue only keeps the scenario ahead of that path.

## Files Likely Touched
- `apps/bot_builder/src/vetdietderm_bot_builder/router.py`
- `apps/bot_builder/src/vetdietderm_bot_builder/dialog.py`
- `apps/api/src/vetdietderm_api/messaging/intake.py`
- `apps/api/src/vetdietderm_api/owners/bot_commands.py`
- `apps/api/src/vetdietderm_api/owners/schemas.py`
- `apps/clinic-web/src/features/owner-cabinet/components/bot-commands-settings.tsx`
- `packages/api-contract/src/generated.ts`

## Implementation Steps
- [ ] Read the flow and runtime handlers and `transition` / `consume_callback`. Do not delete those routes or add a settings control that posts to `/clinic-bot/runtime`.
- [ ] Confirm `transition` returns true only for a recognized entry or a recognized scenario callback, and that `_consume_update` queues a command-path reply only when that return is false.
- [ ] Confirm a `cmd:` callback cannot satisfy the `{cursor}:{row}:{col}` match.
- [ ] Add `flow_running` to `BotCommandsRead` and to the command card notice. The notice text is exactly `Часть команд может сначала отвечать по запущенному сценарию.`
- [ ] Run `pnpm api:generate` at the repo root.
- [ ] With a running scenario, send one entry command, one other exact command, one scenario callback, and one `cmd:` callback.

## Verification
- Call `GET /clinic-bot/flow` and confirm the definition, revision, and running flag still load. Confirm «Настройки» does not render a start or stop button.
- Start a scenario that owns `/hours`. Send `/hours` and confirm only the scenario reply is queued. Send an enabled command that is not an entry and confirm only the command-path reply is queued.
- Press a scenario button and a command button. Confirm each press follows only its own path.
- Load the command screen while `flow_running` is true and confirm the Russian notice. Load it while false and confirm the notice is gone.
- Run `pnpm api:check` at the repo root.

## Attempt evidence
- Attempt 0, quality profile `standard`, fixes 0/2, reformat not used. Named profile `mega-implementer` returned `DONE_WITH_CONCERNS`.
- Developer verification `limited` at HEAD `457888ba92473cc617ba4198afb7279284ab20d8`, worktree dirty. Flow routes, `/hours`, a non-entry command, both callback paths, the Russian notice, and `pnpm api:check` passed. Signed-in browser walkthrough of «Настройки» was skipped; Vitest loaded the command card.
- Review attempt 0 PASS. Spec PASS, Standards PASS, findings none. Fixes 0/2. Reformat not used. Reviewer model was a faster session tier; named profile `mega-reviewer`.
- Signed-in browser walkthrough remains an explicit skip. Next action: none for this issue. Cycle stays In Progress.
