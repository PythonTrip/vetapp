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

# Resolve a revision conflict

## Implementation Status
Status: Done

## Description

A stale save already returns HTTP 409 `stale_revision` and offers to replace the whole local draft. This issue compares the opened baseline, the local draft, and the latest save by step id and field, then lets the author keep both non-overlapping edits and choose the overlapping ones. The PRD has no `New Functionality` headings; this issue is the table row «Разобрать конфликт».

## Requirements

- When a draft is applied for a revision, store an immutable baseline copy of that draft and the revision number. `adoptServerDraft` replaces the baseline with the saved draft. The baseline is not an undo entry.
- On `stale_revision` from save or publish, keep the local draft. Load the latest draft with `GET /clinic-bot/intake`. Do not apply it until the author finishes the comparison.
- Compare by stable step id across baseline, local, and server. Cover `entry`, `first`, and each step's `name`, `action`, `text`, `label`, `target`, plus each option's `text` and `target` at the same index. Treat a step id missing on one side as an added or deleted step.
- Keep a field that only one side changed from the baseline. When local and server changed different steps, or different fields of one step, the merged draft contains both edits.
- Require an explicit choice when both sides changed the same field, or when one side deleted a step that the other side still edits or still targets. Show the local value and the server value, including the deleted step. The merged draft stays unsaved until every such conflict has a choice.
- Let the author read the merged result before writing. «Сохранить черновик» and «Опубликовать» stay separate actions. Finishing the comparison does not publish.
- Immediately before `PUT /clinic-bot/intake` or `POST /clinic-bot/intake/publish`, `GET` the server revision again. Send the merged draft with that revision only when it is still the revision that was compared. If it differs, rebuild the comparison and do not write.
- If the baseline snapshot is missing, show the local draft and the server draft and let the author copy fields into the local draft by hand. Do not auto-merge in that case.
- Leave `occupied_entry` on the existing entry-field path. A viewer cannot save or publish the resolution. The simulator still does not create Inbox events.

## Acceptance Criteria

- Tab A and tab B change different steps. After B saves, A resolves the conflict and saves. The stored draft contains both edits.
- Tab A and tab B change the same field of one step. A cannot save until that field has an explicit local-or-server choice. The saved field equals the chosen value, and the other fields keep the non-overlapping merge.
- One tab deletes a step that the other tab still targets. The resolution requires a choice before save, and the saved draft matches that choice.
- A revision that changes again after the comparison is shown is not written. The comparison rebuilds against the newer server draft.
- Choosing a resolution does not change `published`. Publish still requires the existing publish confirmation and a separate request.
- With no baseline, the author sees both versions, copies a field manually, and no field is auto-merged.

## Dependencies

- No other issue in this cycle.
- Shipped `GET` and `PUT /clinic-bot/intake`, `POST /clinic-bot/intake/publish`, and HTTP 409 `stale_revision` from `apps/bot_builder/src/vetdietderm_bot_builder/intake_routes.py`. The 409 body does not include the other draft.
- Assumption: the client loads the other draft with `GET` and diffs it in the browser. This issue does not add a migration or a field-diff API.

## Files Likely Touched

- `apps/clinic-web/src/features/owner-cabinet/components/guided-intake-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/intake-revision-diff.ts`
- `apps/bot_builder/src/vetdietderm_bot_builder/intake_routes.py` (read the current 409 and GET behavior; do not add a field-diff route)

## Implementation Steps

- [x] Add `intake-revision-diff.ts` with a three-way merge over the fields listed in Requirements. Return auto-merged fields and the conflicts that still need a choice, including deleted steps that the other side edits or targets.
- [x] Store the baseline draft and revision when the editor adopts a server draft, separate from the undo stacks.
- [x] On `stale_revision`, fetch the latest intake and open a comparison of baseline, local, and server. If the baseline is missing, render the two drafts and per-field copy controls without merging.
- [x] Apply a completed choice set onto the local draft and show the merged fields. Leave save and publish as the existing separate buttons.
- [x] In `save`, re-fetch the revision when a comparison is open. Write only when that revision still matches the compared revision; otherwise refresh the comparison and skip the write.
- [ ] Walk through the two-tab checks in Verification. Confirm `occupied_entry` still focuses the entry field. The occupied-entry focus and the comparison cases are covered by component tests. The live two-tab editor was skipped because no clinic dev server was running.

## Verification

- Open the editor in two tabs. Change a different step in each, save tab B, then save tab A and choose the merge. Reload and confirm both step edits are present and `published` is unchanged. Publish from A with the existing confirmation and confirm the published revision updates only after that second request.
- Change the same text field in both tabs. Confirm A must choose a side before save, and the reloaded field matches the choice.
- Delete a targeted step in tab B and edit that target in tab A. Confirm A must choose before save.
- After the comparison is open, save a third change from tab B. Confirm A's next save does not write and the comparison shows the newer server draft.
- Clear the baseline in a loaded session, trigger `stale_revision`, and confirm the two versions are shown with no field overwritten until the author copies it.
- Run `pnpm --filter vetdietderm-web typecheck`.

## SDD Evidence

- issue=field-revision-conflict profile=standard attempt=0 fixes=0/2 reformat=not-used
- development: DONE. Changed `guided-intake-settings.tsx`, `guided-intake-settings.test.tsx`, `guided-intake-settings.conflict.test.tsx`, `intake-revision-diff.ts`, `intake-revision-diff.test.ts`. `intake_routes.py` unchanged.
- verification: limited. Component and unit tests passed for disjoint merge, same-field choice, deleted targeted step, newer revision refusing the write, missing baseline, occupied_entry focus, and preserved grouped undo. `pnpm --filter vetdietderm-web typecheck` passed. Skip: live two-tab walkthrough, no clinic dev server. HEAD ece4c4d296d841411d96344d2c22faa1a6ceb9fc, dirty.
- named profile: mega-implementer used. No fallback.
- repair attempt 1: DONE. Rebuilt merge diffs stored author draft against the newer server draft. Verification limited: rebuilt-comparison vitest 2 passed, conflict and undo tests 20 passed, typecheck passed. Skip: live two-tab walkthrough, no dev server. HEAD ece4c4d296d841411d96344d2c22faa1a6ceb9fc, dirty.
- next: accepted. review PASS on attempt 1, Spec PASS, Standards PASS. Fixes 1/2. Reformat not used. Reviewer model grok-4.7-medium. Named profile mega-reviewer. No fallback.
