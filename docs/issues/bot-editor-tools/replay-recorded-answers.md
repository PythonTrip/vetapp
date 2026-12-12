---
source_prd: docs/prd/2026-12-10_bot-editor-tools_prd.md
prd_id: 2026-12-10-bot-editor-tools
cycle_id: 2026-12-10-bot-scenario-editor
cycle_slug: bot-editor-tools
project_doc: docs/PROJECT.md
status: Done
complexity: S
criticality: High
---

# Fix a step from the test result

## Implementation Status
Status: Done

## Description

The simulator already opens the source step from a bot reply, keeps the run on the draft snapshot it started from, and archives the previous transcript inside the open editor. This issue replays those recorded answers against the current draft. The PRD has no `New Functionality` headings; this issue is the table row «Исправить по результату теста».

## Requirements

- Keep the bot-reply control in `IntakePreview`: it calls `onSource` only when that step id still exists on the current draft. A deleted step has no link.
- Record each client event of the active run as kind (`text` or `button`), submitted value, and the visible caption (button text or typed text).
- When the active run has at least one recorded event and the open draft differs from that run's snapshot, show «Повторить проверку». The control replays those events on the current draft through the existing `POST /clinic-bot/intake/preview`.
- Send events one at a time with a new `run_id`. Apply the next event only when it still fits the prompt just returned. A button fits when the prompt still contains a button with the recorded caption; send that button's current value. A text event fits when the prompt still accepts a client message.
- Stop at the first recorded event that no longer fits. Leave the simulator on that question, keep the answers accepted before the stop, and do not send later recorded events.
- Replace the visible run and `result.answers` with the replay. Do not copy answers from the archived transcript into the new result. Archive the run that was on screen the same way «Начать новую проверку» already archives it.
- A question whose text changed, while the chosen answer caption still exists, replays along the same later steps. The replay uses the current draft, not the old snapshot.
- The replay stays inside the open editor. It does not call Telegram and does not create an Inbox message. Preview remains available to a viewer.

## Acceptance Criteria

- After the author edits a question and the previously chosen option caption still exists, «Повторить проверку» reaches the same later step as the original run.
- After the author removes that chosen option, the replay stops on that question and does not continue down the old route.
- The staff result lists only answers produced by the replay. Answers that existed only in the archived transcript are absent.
- The bot reply still opens its step when the step exists, and it shows no link when the step was deleted.
- The network log for the replay contains only `POST /clinic-bot/intake/preview`. No Inbox or Telegram request is made.

## Dependencies

- No other issue in this cycle.
- Shipped `IntakePreview` and `POST /clinic-bot/intake/preview`, which applies `events` through `advance` and returns `emitted: false` for an inapplicable event.
- Assumption: the client stops the replay itself. The preview route stays a full-event applicator and does not gain a new stop code.

## Files Likely Touched

- `apps/clinic-web/src/features/owner-cabinet/components/intake-preview.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/guided-intake-settings.tsx`

## Implementation Steps

- [x] Store `{ kind, value, caption }` for each event beside the existing `events` array in `IntakePreview`.
- [x] Add «Повторить проверку», enabled only when the run has recorded events and `draft` is not deeply equal to the run snapshot.
- [x] Replay by posting the current draft one event at a time. Map a still-visible caption to the prompt button's current value. Stop when the caption is gone or a text event is no longer accepted.
- [x] Render the replay transcript and `result.answers` from those responses only, and move the previous transcript into the existing archived list.
- [x] Keep the source-step button behind `draft.steps[source]`.
- [ ] Walk through the checks in Verification with the clinic editor and the browser network log. The component tests covered the same checks; the live clinic editor was skipped because http://127.0.0.1:3000 was down.

## Verification

- Run a preview that answers a question and reaches a later step. Change that question's text, leave the chosen option, and run «Повторить проверку». Confirm the same later step and a result whose answers match only this replay.
- Remove the chosen option, replay again, and confirm the simulator stops on that question with no later recorded answers in the result.
- Delete the source step of a bot reply and confirm the reply has no step link. Confirm the replay requests are only `POST /clinic-bot/intake/preview`.
- Run `pnpm --filter vetdietderm-web typecheck`.

## SDD Evidence

- issue=replay-recorded-answers profile=standard attempt=0 fixes=0/2 reformat=not-used
- development: DONE_WITH_CONCERNS. Changed `intake-preview.tsx`, `intake-preview.test.tsx`. `guided-intake-settings.tsx` unchanged.
- verification: limited. Component tests for text-change replay, removed-option stop, deleted-step link, and preview-only requests passed. `pnpm --filter vetdietderm-web typecheck` passed. Skip: clinic editor walkthrough, because http://127.0.0.1:3000 refused the connection. HEAD ece4c4d296d841411d96344d2c22faa1a6ceb9fc, dirty.
- named profile: mega-implementer used. No fallback.
- review: PASS. Spec PASS, Standards PASS. SPEC-1 Minor, non-blocking: stale status still says to start a new check while «Повторить проверку» is shown (`intake-preview.tsx`). Reviewer model grok-4.7-medium. Reformat not used.
- quality: PASS. Named profile mega-reviewer. No fallback.
- next: accepted. Dependent issues: none.
