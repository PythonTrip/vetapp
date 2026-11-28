---
source_prd: docs/prd/2026-11-28_clinic-inbox_prd.md
prd_id: 2026-11-28-clinic-inbox
cycle_id: 2026-11-28-clinic-inbox
cycle_slug: clinic-inbox
project_doc: docs/PROJECT.md
status: Not Started
complexity: M
criticality: Blocker
---

# Inbox Workspace

## Implementation Status
Status: Not Started

## Description
«Сообщения» is a staff workspace inside the existing clinic shell. On a wide workspace it shows the conversation list, the chat, and the client context. Narrower desktop widths keep the list and the chat, and open the context over the workspace. The shell's existing narrow breakpoint shows one panel at a time. An open workspace refreshes in place and keeps the selected conversation, the reading scroll position, and any unsent draft.

## Requirements
- Add route `/messages` rendered inside the existing `AppShell`. The page root carries `data-inbox-workspace` and fills the main column (`flex min-h-0 flex-1 flex-col overflow-hidden`). When `main` contains `[data-inbox-workspace]`, that main region uses `overflow-hidden` at every breakpoint so the panels scroll internally. Do not add a second icon rail or a bottom tab bar, and do not restyle the other sections.
- The shell's narrow breakpoint stays the existing `md` cutoff (below `md`, the compact section nav is visible and the sidebar is hidden). Below `md`, the workspace shows exactly one panel: `list`, `chat`, or `context`. Back from `chat` or `context` returns to `list`. The default panel is `list`.
- At `md` and above, the workspace element is a CSS container. When that container is at least 960px wide, show three columns: list, chat, and context. The staff member can hide the context. When the container is narrower than 960px, show list and chat, and open the context on demand as an overlay over the workspace. 960px is an estimate inside this workspace only. It is not a new shell breakpoint and it does not change `navigation.ts` breakpoints.
- Selection state lives above the panel queries: `contactId: string | null`, `panel`, `contextOpen`, `pinnedToLatest: boolean`, `newestVisibleMessageId: string | null`, and `drafts` keyed by contact UUID. A draft is `{ text: string; file: File | null }`. Changing panels, refreshing, filtering, or loading older messages must not replace `drafts` or `contactId`.
- Read `contact` from the page search params. When the value is a UUID of a contact in this clinic, set `contactId` to it. Below `md`, that match also sets `panel` to `chat`. An unknown or foreign id leaves `contactId` null and does not create a contact.
- While the workspace is mounted and `document.hidden` is false, refetch the open inbox queries every 10 seconds. Pause the timer while the document is hidden, and refetch once when it becomes visible. The refetch must not call the send endpoint, must not clear `contactId`, must not reset `drafts`, and must not move the chat scroll position the staff member is holding. This poll is the refresh transport. Do not add a broker, a second process, or a websocket.
- Expose React context from `apps/clinic-web/src/features/inbox/inbox-context.tsx` with the state above and the query keys `["inbox", "conversations"]` and `["inbox", "messages", contactId]`. Later issues in this cycle read and write that context. They do not invent a second selection store.
- Add feature `inbox` to `publicDependencies` in `apps/clinic-web/src/architecture.test.ts` and to the public-dependency table in `apps/clinic-web/ARCHITECTURE.md`. Allowed cross-feature imports are `authentication/auth-provider`, `patients/api`, and `patients/hooks`. The feature must not import `app/`.
- Use the existing shell, shared components, and semantic tokens from `docs/design-system.md`. Interactive controls in this workspace are at least 44px tall. Do not copy a reference stylesheet, do not add a second theme, and do not define new dark-theme colors. The static reference files are not in the repository. Composition comes from this issue and the cycle PRD.
- Empty panel slots are enough for this issue: the list slot, the chat slot, and the context slot. The conversation rows, the thread, and the client context are the later issues. The chat slot shows «Выберите переписку» when `contactId` is null.

## Acceptance Criteria
- A signed-in staff member can open `/messages` and see the workspace inside the current shell, including the existing theme toggle. The other routes still render their current screens.
- At a viewport below 768px, only one panel is visible. Back from chat or context returns to the list.
- At a desktop viewport whose workspace container is at least 960px wide, list, chat, and context are visible together, and hiding context leaves list and chat in place. Between the `md` breakpoint and that container width, list and chat stay visible and context opens as an overlay.
- With a draft typed and a conversation selected, a 10-second refresh leaves the draft text, the chosen file, the selected contact, and the chat scroll offset unchanged, and it does not send a message.
- `/messages?contact=<uuid-of-a-clinic-contact>` selects that conversation. Below 768px the chat panel is the one shown. A UUID that is not a clinic contact does not create a contact and leaves the chat on «Выберите переписку».
- `pnpm --filter vetdietderm-web check` passes.

## Dependencies
- Existing clinic shell: `apps/clinic-web/src/app/_components/app-shell.tsx`, `apps/clinic-web/src/app/_lib/navigation.ts`, and the `md` sidebar breakpoint.
- Existing staff session and same-origin `/api` client. No new environment variable.
- The 10-second poll and the 960px container width are the engineering choices left open by the PRD. Later issues use this contract.

## Files Likely Touched
- `apps/clinic-web/src/app/messages/page.tsx`
- `apps/clinic-web/src/features/inbox/inbox-context.tsx`
- `apps/clinic-web/src/features/inbox/workspace.tsx`
- `apps/clinic-web/src/app/_components/app-shell.tsx`
- `apps/clinic-web/src/architecture.test.ts`
- `apps/clinic-web/ARCHITECTURE.md`

## Implementation Steps
- [ ] Step 1: Add `apps/clinic-web/src/app/messages/page.tsx` that renders the inbox workspace inside the existing shell.
- [ ] Step 2: Create `inbox-context.tsx` with `contactId`, `panel`, `contextOpen`, `pinnedToLatest`, `newestVisibleMessageId`, `drafts`, and the two query keys named in Requirements.
- [ ] Step 3: Create `workspace.tsx` with the three slots, the narrow one-panel flow, the 960px container split, the context overlay, and the «Выберите переписку» empty chat.
- [ ] Step 4: Read the `contact` search param and apply the selection and narrow-panel rules in Requirements.
- [ ] Step 5: Add the 10-second visibility-aware refetch of the inbox query keys without sending or clearing selection, scroll, or drafts.
- [ ] Step 6: Update the shell `main` overflow so `[data-inbox-workspace]` scrolls inside the panels at every breakpoint.
- [ ] Step 7: Register the `inbox` public dependencies in `architecture.test.ts` and `ARCHITECTURE.md`.
- [ ] Step 8: Run `pnpm --filter vetdietderm-web check` and walk the widths and the `contact` param from Acceptance Criteria.

## Verification
- Open `/messages` signed in and confirm the shell, the empty chat copy, and the panel rules below 768px, between 768px and a workspace narrower than 960px, and at a workspace at least 960px wide.
- Type a draft, select a contact query param, scroll the chat slot, wait for a refresh, and confirm the draft, selection, and scroll survive and no send request is made.
- Open `/messages?contact=` with a foreign UUID and confirm no contact is created.
- Run `pnpm --filter vetdietderm-web check`.
