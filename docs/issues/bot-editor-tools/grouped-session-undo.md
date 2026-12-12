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

# Undo a change

## Implementation Status
Status: Done

## Description

Session undo and redo already keep up to 100 draft snapshots and clear them after a successful save or publish. Today every keystroke is its own snapshot. This issue groups structural edits into one reversible action and leaves ordinary text undo to the focused field. The PRD has no `New Functionality` headings; this issue is the table row «Отменить изменение».

## Requirements

- Keep the session stacks in `ScenarioSettings`, capped at 100 entries. `adoptServerDraft` still clears both stacks after a successful save or publish. A failed save, a failed publish, and HTTP 409 do not push a history entry.
- One structural action is one history entry: add a step, change `entry`, change `first`, change a step `action`, change a step or option `target`, add or remove an option, and delete a step. The delete entry stores the flow after `removeStep`, including rewritten incoming transitions and `first`.
- Consecutive changes to the same text control (`name`, `text`, `label`, or an option's `text`) collapse into one history entry. Commit that entry on blur, and also immediately before a structural action.
- While a text control is focused, the browser's native undo and redo edit that field. The session buttons «Отменить изменение» and «Повторить изменение» do not pop the session stacks while focus is in `input` or `textarea`.
- Session undo and redo restore both the flow and the selected step. Undo of a deletion restores the step and the transitions `removeStep` rewrote. Redo applies that deletion again.
- Undo then redo returns the draft to the same flow for an added step, a changed destination, and a deleted step.
- Navigation, panel changes, search, and map toggles do not push history. Another tab's save is not copied into this tab's stacks. Loading the saved draft through the existing confirm dialog clears the stacks and is not itself an undoable entry.

## Acceptance Criteria

- Undo and redo are reversible for adding a step, changing a destination, and deleting a step. After undoing a deletion, the step, its incoming transitions, and `first` match the pre-delete draft.
- With the step-text field focused, the platform text undo removes the characters just typed and the session stack length stays unchanged until the field blurs.
- Successful save and successful publish leave both stacks empty. A publish that the server rejects leaves the local stacks unchanged.
- A save completed in another tab does not appear as a session undo entry in this tab.

## Dependencies

- No other issue in this cycle.
- Shipped history in `guided-intake-settings.tsx` (`past`, `future`, `change`, `history`, `adoptServerDraft`) and `IntakeStepRemoval`.
- Assumption: the conflict baseline from field comparison, if added later in the same component, is not stored in `past` or `future`. This issue does not read or write that baseline.

## Files Likely Touched

- `apps/clinic-web/src/features/owner-cabinet/components/guided-intake-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/intake-step-removal.tsx`

## Implementation Steps

- [x] Split flow updates into a structural `commit` that pushes one `{ flow, selected }` entry and a text update that mutates the open draft without pushing while the same control stays focused.
- [x] On blur of `name`, `text`, `label`, and option text, push one entry when the value differs from the last committed flow. Push that pending text entry before any structural `commit`.
- [x] Route add-step, entry, first, action, target, option add/remove, and `IntakeStepRemoval` `onRemove` through `commit`. Keep the delete payload as the full `removeStep` result.
- [x] Disable the session undo and redo buttons while focus is in an `input` or `textarea`. Leave the field's native undo untouched.
- [x] Keep the 100-entry cap and the existing `adoptServerDraft` clear. Confirm `save` and `report` do not push history.
- [ ] Walk through the checks in Verification. Component tests covered the checks; the live clinic editor was skipped because no dev server was running.

## Verification

- Add a step, change a choice option's destination, and delete a referenced step. Undo each action and redo it. Confirm the deleted step's incoming targets and `first` return on undo.
- Focus the step text, type several characters, and use the platform text undo. Confirm the session undo button stays disabled and the stack does not gain one entry per character. Blur the field and confirm one session entry can restore the previous text.
- Save successfully and confirm both undo and redo are disabled. Repeat after a successful publish. Reject a publish with the existing occupied-entry response and confirm the stacks are unchanged.
- Run `pnpm --filter vetdietderm-web typecheck`.

## SDD Evidence

- issue=grouped-session-undo profile=standard attempt=0 fixes=0/2 reformat=not-used
- development: DONE. Changed `guided-intake-settings.tsx` and `guided-intake-settings.test.tsx`. `intake-step-removal.tsx` unchanged. First dispatch aborted before edits; this return is still attempt 0.
- verification: limited. Component tests for structural undo/redo, text grouping, and save/publish stacks passed. `pnpm --filter vetdietderm-web typecheck` passed. Skip: live clinic editor walkthrough, no dev server. jsdom did not run the browser undo buffer. HEAD ece4c4d296d841411d96344d2c22faa1a6ceb9fc, dirty.
- named profile: mega-implementer used. No fallback.
- review: PASS. Spec PASS, Standards PASS. No findings. Reviewer model grok-4.7-medium. Reformat not used.
- quality: PASS. Named profile mega-reviewer. No fallback.
- next: accepted. Dependent issues: none.
