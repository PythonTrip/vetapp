---
source_prd: docs/prd/2026-12-10_bot-editor-tools_prd.md
prd_id: 2026-12-10-bot-editor-tools
cycle_id: 2026-12-10-bot-scenario-editor
cycle_slug: bot-editor-tools
project_doc: docs/PROJECT.md
status: Not Started
complexity: S
criticality: High
---

# Find a step

## Implementation Status
Status: Not Started

## Description

Search already filters the open draft by step name and text. This issue adds the missing result context and the incoming-link list so an author can tell two identically named questions apart and open every source of a shared handoff. The PRD has no `New Functionality` headings; this issue is the table row «Найти шаг».

## Requirements

- Keep the existing case-insensitive search over `name` and `text` in `IntakeNavigation`. An empty query keeps today's outline: the full step list and the outgoing routes of the selected step only.
- A non-empty query lists only matching steps. Each hit shows the step type from `stepTypes` and a context excerpt. Two steps with the same trimmed name stay distinct by type and by a text excerpt, using the same disambiguation rules as `intakeStepLabels`.
- On each search hit, list incoming links computed from the open draft. A choice option shows the source step and that option's text. A `target` link shows the source step and the fixed label «Далее». The draft's `first` step shows the source label «Первый шаг» with no answer variant. Do not list a step's own outgoing links as incoming.
- Each incoming row opens that source step and focuses the linking control: `intake-first`, `intake-target`, or `intake-target-{index}`. Opening a source does not change any transition.
- Clearing the search field restores the full list and does not change the selected step, the editor text, or the simulator run.
- A query with no hits shows «Шаги не найдены» and leaves the editor selection in place.
- The list works for a draft of 40 steps, the existing maximum. Viewers can search and open sources. Search does not mark the draft dirty and does not write to the API.

## Acceptance Criteria

- On a 40-step draft, two questions that share a name appear as two hits with different type or text context. The author can open each one.
- A handoff reached by two different answers lists both sources with the source name and the answer text. Activating each row opens that source step.
- Clearing the search field keeps the step that was selected before the clear.
- A query that matches nothing leaves the open step selected and shows «Шаги не найдены».
- Searching, clearing, and opening a source do not change option targets, the undo stacks, or the simulator transcript.

## Dependencies

- No other issue in this cycle.
- Shipped editor on `/settings/bot-builder`: `IntakeNavigation` search and `incomingReferences` in `intake-step-removal.tsx`.
- Assumption: incoming links are derived from the open draft in the browser. This issue does not add a server endpoint.

## Files Likely Touched

- `apps/clinic-web/src/features/owner-cabinet/components/intake-navigation.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/intake-step-removal.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/guided-intake-settings.tsx`
- `apps/clinic-web/src/features/owner-cabinet/components/intake-references.ts`

## Implementation Steps

- [ ] Move `incomingReferences` into `intake-references.ts` and keep `IntakeStepRemoval` on that helper so deletion still lists the same links.
- [ ] When the search query is non-empty, render each hit with its type, a text excerpt, and the incoming rows from `incomingReferences`.
- [ ] Pass an open-source callback from `ScenarioSettings` that selects the source step, leaves the map, shows the editor, and focuses the linking control without changing the flow.
- [ ] Leave `selected` untouched when the query changes or becomes empty. Keep the existing empty-result copy.
- [ ] Walk through the checks in Verification on a draft of 40 steps.

## Verification

- In the clinic editor, build or load a 40-step draft with two questions of the same name and one handoff targeted by two different choice options. Confirm both questions are distinct in the results and both handoff sources open the correct step and field.
- Clear the search field and confirm the previously selected step stays selected. Enter a query that matches nothing and confirm the editor step stays open.
- Confirm a source click does not change the option target. Run `pnpm --filter vetdietderm-web typecheck`.
