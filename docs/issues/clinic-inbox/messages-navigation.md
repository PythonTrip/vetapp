---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Done
complexity: S
criticality: Blocker
---

# Messages Navigation and Home Shortcuts

## Implementation Status
Status: Done

## Description
The clinic shell and the home shortcuts gain «Сообщения», described as «Связь с владельцами». The patients shortcut stops promising the removed communications journal. Patient, appointment, and bot-settings screens keep their current jobs. No domain status, send rule, role, or file rule changes in this issue.

## Requirements
- Add a navigation item to `NAV_ITEMS` in `apps/clinic-web/src/app/_components/app-shell.tsx`: `id` `messages`, `href` `/messages`, label «Сообщения», description «Связь с владельцами», placed immediately after «Пациенты». Use the Lucide `MessageCircle` icon. Extend `AppSection` and `sectionFromPathname` so `/messages` and any `/messages/...` path resolve to `messages`.
- Show that item in the desktop sidebar and in the existing compact section nav. Change the compact nav from `grid-cols-5` to `grid-cols-6`. Keep the current compact-nav pattern. Do not replace it with a new tab bar. Each compact item keeps a target at least 44px tall. The full label «Сообщения» is available to assistive tech if the visible label truncates.
- On `apps/clinic-web/src/app/page.tsx`, add a home shortcut «Сообщения» with the description «Связь с владельцами» linking to `/messages`. Change the patients shortcut description from «Карточки, приёмы, галерея и коммуникации.» to «Карточки, приёмы и галерея.» Leave the schedule and nutrition shortcuts in place. Lay the four shortcuts out as a grid that remains readable below 640px.
- Do not render the unread count in this issue. Keep one `NAV_ITEMS` array, and render the «Сообщения» label in its own element so `docs/issues/clinic-inbox/conversation-list.md` can add the badge as a sibling of that label in both the sidebar and the compact nav.
- Do not change the patient card, the schedule create/reschedule/cancel flow, the encounter screen, or the bot settings screen in this issue. The patient-card entry is `docs/issues/clinic-inbox/patient-card-entry.md`. The schedule `patient` query is `docs/issues/clinic-inbox/client-context.md`.
- Do not change delivery statuses, send rules, role gates, file-type rules, or Alembic history. The only new persisted inbox fact is `docs/issues/clinic-inbox/read-state.md`.

## Acceptance Criteria
- The sidebar and the compact nav both include «Сообщения» / «Связь с владельцами» after «Пациенты», and the item is current on `/messages`.
- The home page links to `/messages` with that same description, and the patients shortcut text is «Карточки, приёмы и галерея.» The word «коммуникации» is gone from `apps/clinic-web/src/app/page.tsx`.
- «Пациенты», «Расписание», «Приём», «Питание», and «Настройки» still route to `/patients`, `/schedule`, `/encounter`, `/nutrition`, and `/settings`.
- This issue's diff does not modify messaging send, retry, tag, link, or file routes, and it does not add a migration.
- `pnpm --filter vetdietderm-web check` passes.

## Dependencies
- `docs/issues/clinic-inbox/inbox-workspace.md` so `/messages` exists before the navigation item points at it.
- Existing `NAV_ITEMS`, `AppSection`, and the home shortcut grid.

## Files Likely Touched
- `apps/clinic-web/src/app/_components/app-shell.tsx`
- `apps/clinic-web/src/app/_lib/navigation.ts`
- `apps/clinic-web/src/app/page.tsx`

## Implementation Steps
- [ ] Step 1: Add `messages` to `AppSection` and map `/messages` in `sectionFromPathname`.
- [ ] Step 2: Insert the «Сообщения» item after «Пациенты» in `NAV_ITEMS` and change the compact nav to six columns.
- [ ] Step 3: Add the home shortcut and replace the patients shortcut description.
- [ ] Step 4: Confirm the other five destinations and the excluded screens are unchanged.
- [ ] Step 5: Run `pnpm --filter vetdietderm-web check` and click each shell item and each home shortcut.

## Verification
- Signed in, open the home page and confirm the four shortcuts and the new patients description.
- At a desktop width and below 768px, activate «Сообщения» and confirm it opens `/messages` and shows the current-section state.
- Activate the other five navigation items and confirm their existing pages open.
- Search `apps/clinic-web/src/app/page.tsx` and confirm it does not contain `коммуникации`.
- Run `pnpm --filter vetdietderm-web check`.

## SDD evidence
- issue=messages-navigation profile=standard attempt=0 fixes=0/2 reformat=not used. Named profile mega-implementer. No fallback.
- Prerequisite inbox-workspace is Done. Chat is Done and must not be reverted.
- Development DONE_WITH_CONCERNS. Verification limited. HEAD d2fe6733bfb707cee45284552f6e7ad49c264e49, worktree dirty.
- Passed: pnpm --filter vetdietderm-web check. page.tsx has no коммуникации.
- Skipped: signed-in home, messages at desktop and below 768px, and the other five navigation items. Docker daemon is not running and localhost:3000 is down.
- Review attempt 0: Spec PASS, Standards PASS, 0 findings. Fixes 0/2. Reformat not used. Named profiles mega-implementer and mega-reviewer. No fallback. Issue Done.
- Cycle 2026-11-28-clinic-inbox stays In Progress. read-state, conversation-list, client-context, and patient-card-entry are not Done.
