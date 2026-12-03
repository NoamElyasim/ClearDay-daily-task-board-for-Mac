# Linked tasks (ClearDay 0.14)

## Why
The user splits big deliverables into several tasks. Example: "Company Intro
Slides - Vega Section" and "D-Fend Solutions to the Andromeda sensors slide"
end up in the same deck. The tasks belong together, and in the user's words
"linked tasks start and end at the same time". They want to link up to 4
tasks so they sit together on the board and change status together, with
one click instead of four.

## Goals
- Link 2 to 4 tasks from a row's hover tools, picking the others on the
  board.
- Linked tasks show as one joined block in their section.
- Linked tasks always share one status. Changing one changes all,
  including Done and reopening.
- Moving one between today's board and Ongoing, or between Work and
  Personal, moves all of them. Dragging one drags the block.
- Priority, due date, notes, bold and text stay separate for each task.
- Claude and Codex see the links, and a status, list or space change they
  make applies to the whole group.

## Non-goals (maybe later)
- Linking from Claude or Codex (`add_task`/`update_task` can't link).
- Reordering tasks inside a block.
- Linking across lists (board and Ongoing) or across spaces.
- Links in quick add (⌘⌘), the widget and search results.
- The phone app.

## Anti-goals
- Rows that feel busier: nothing new on a row until the pointer is over it,
  apart from the joined shape.
- Linked tasks that drift apart in status, even briefly.
- New colours.

## Constraints
- No runtime dependencies; vanilla JS ES modules, Electron 44.
- Light and dark, Preferences → Text size, the compact (narrow) layout and
  reduced motion.
- The task model stays sync-ready: shared, pure functions in
  `src/shared/model.mjs`, a field that syncs on its own.
- Every writer gets the same rule: the board, Claude/Codex (MCP through
  `src/mcp/backend.mjs`), and later the phone.

## Approaches
1. **Each task carries a link mark.** Chosen. A new `link` field holds a
   group id shared by the linked tasks. The store applies a status, list or
   space change to every live task with the same id. That one rule covers
   the board, Claude/Codex and a future sync, which goes field by field.
2. A separate list of link groups beside the tasks
   (`links: [{ id, taskIds }]`). Dropped: two records must stay in step
   through deletes, Undo and a future sync, and Claude/Codex would need a
   second kind of record.

## What the user decided
Drawings: `link-tasks/index.html` in the session scratchpad, v2, shown on
the canvas and approved.

- **Share one status, always** (option (a) of the discussion).
- **Up to 4 tasks** in a link.
- **The link icon: B, "Level link"**: two halves joined by a bar, on the
  16-point grid at the app's 1.5 line weight. It differs from the Notes
  panel's web-link sign (`ICONS.link`).
  ```
  <path d="M6.2 11.3H4.7a3.3 3.3 0 0 1 0-6.6h1.5M9.8 4.7h1.5a3.3 3.3 0 0 1 0 6.6H9.8M5.4 8h5.2"/>
  ```
  The menu's "Unlink this task" uses the same sign without its bar:
  `<path d="M6.2 11.3H4.7a3.3 3.3 0 0 1 0-6.6h1.5M9.8 4.7h1.5a3.3 3.3 0 0 1 0 6.6H9.8"/>`
- **Where the icon sits**: in the row's hover tools, after the calendar:
  Bold, Delete, Calendar, Link.
- **Picking**, as drawn:
  - Clicking the link icon starts picking. That row gets a moving dashed
    outline in the accent colour (2 px, about 3 px outside the row,
    dashes 7/5 moving about 12 px per 0.7 s). Its status circle becomes
    the link sign.
  - Every task that can be linked gets a tick circle, like Select mode.
  - The board's tools, where Select mode shows Delete and Cancel, show:
    "Up to N more" (dim), **Link N** (filled with the accent, where N
    counts every task in the link) and **Cancel**.
  - **Linking in the Ongoing tab**: the same three controls sit at the
    top of the Ongoing tab, right-aligned where the Done tab shows "Clear
    done", above the first heading. The board's tools stay as they are.
    In the narrow window, the Ongoing drawer stays open while you pick:
    clicks inside it tick tasks, and only Cancel, Esc or Link end picking.
- **The linked look: Joined.** The block's rows close up to a 2 px gap.
  The corners where rows meet are square (90°). Only the block's outer
  corners stay round: the top of the first row and the bottom of the last.
- **Hover**: pointing at any linked task outlines the whole block, a soft
  ring in the accent colour (about 45%), like the drawing's section 4.
- **The link menu**: on a linked task, the link icon opens a menu:
  - **Add tasks…** (only while the link has fewer than 4): back to picking
    with this link.
  - **Unlink this task**: takes this task out. If one task is left, the
    link ends.
  - **Unlink all**: ends the link.

  Every task keeps its status, place and everything else.
- **What follows the link**:
  - Status: always shared, Done included. The group goes to Done
    together, and reopening one from the Done tab reopens all.
  - List (today ↔ Ongoing) and space (Work ↔ Personal): moving one moves
    all.
  - Dragging one moves the whole block.
  - In "By priority" sort, the block sits where its highest-priority task
    would.
  - Priority, due date, notes, bold and text stay per task.
- **Deleting** a linked task leaves the others linked if at least 2 remain.
  Undo puts it back in its link.
- **Claude and Codex** see which tasks are linked, and a status change
  they make applies to the group. Linking itself stays in the app for now.

## My calls (correct any)
- **The field**: `link` is a UUID string or `null`.
  - Validated in `applyPatch` (added to `EDITABLE`) and `validateTask`;
    any other value reads as `null`.
  - `createTask` always starts it as `null`. Older tasks read as `null`.
  - The schema version stays 1, since the field is only added.
- **A link needs 2 live tasks.** With fewer than 2 live tasks sharing an id,
  the remaining task shows and behaves as unlinked. Its `link` value is
  left in place, so Undo after a delete rejoins the link. A link that has
  grown past 4 that way still works, but offers no "Add tasks…".
- **Undo rejoins on the link's terms.** A restored task takes the current
  status, list and space of the live tasks it rejoins, even if they changed
  after the delete. Restoring goes through the same shared-field rule as
  any other update, so linked tasks never drift. The task may then come
  back in another view (Done, Ongoing or the other space); the Undo toast
  says where, as the move toasts do.
- **Shared fields are applied in the store.** `status`, `list` and `space`
  patches go to every live task in the link, in one update:
  - Pure helper in the model, used by `src/main/store.mjs` `update()`, so
    the board, Claude/Codex and the bridge all follow it.
  - `doneAt` is set to the same moment for all.
  - The renderer is told about every changed task, not only the one it
    asked about.
- **Gathering**: the arrange functions (`arrangeBoard`, `arrangeOngoing`,
  `arrangeDone`) pull each link's tasks together behind its first task in
  the section's order. That gives the block's place in any sort:
  - drag order for Default and Manual;
  - the highest priority for "By priority";
  - the earliest created for "By creation time".

  Inside a block, the tasks keep their link order.
- **Link order**: the task you started from comes first, then the others in
  the order you ticked them. Tasks added later go to the end. On Link, the
  picked tasks get `order` values right after the first task, so the block
  stays together on its own (gathering is the safety net).
- **What you can pick**: tasks in the same space and the same list as the
  task you started from, not done, and not already in another link.
  - Rows you can't pick dim to about half and ignore clicks. This covers
    the other list's tasks, for example the Ongoing tab while you link on
    the board.
  - Once 4 tasks are in, the rest of the circles fade the same way.
- **Statuses on Link**: the picked tasks take the starting task's status.
- **Linking can be undone.** After Link, a toast says "2 tasks linked" with
  Undo (⌘Z). Undo ends the link and puts back each task's earlier status
  and order. Unlinking needs no Undo: nothing else changes.
- **Picking, the rest**:
  - **Link N** is disabled until one task is ticked.
  - Esc or Cancel stops picking; Enter links once one task is ticked.
  - While picking, Collapse and Select are hidden, as in Select mode, and
    the board's other tools stay out of the way.
  - Starting Select mode ends picking, and the other way round.
- **Add tasks…** starts picking with every task already in the link
  outlined together (dashed, as one block). "Up to N more" counts what is
  left of the 4.
- **Dropping** a dragged block inside another block puts it after that
  block. A block can't be split by a drop.
- **Done tab**: linked done tasks show joined too. They finished at the
  same moment, so they sit together.
- **Narrow window**: the row's ⋯ menu gets "Link tasks…". On a linked
  task it gets "Add tasks…", "Unlink this task" and "Unlink all".
- **Tooltips**: the icon says "Link to other tasks", or "Linked: add or
  unlink" on a linked task. The board tools' tips follow Select mode's.
- **Claude and Codex (MCP)**:
  - `list_tasks` lines add `· linked with [abcd1234], [efgh5678]` (the
    other tasks' short ids).
  - `update_task` with `status`, `list` or `space` on a linked task
    reports every task it changed.
  - The server instructions say that linked tasks share their status and
    move together.
  - `delete_task` deletes only the task named.
- **Export** already writes whole tasks, so links are included.
- **Reduced motion**: the dashed outline stands still.

## Left to the builder
- How the store's group update reaches the renderer: return the changed
  tasks, or send `tasks:changed` and reload.
- Open notes on a linked task: the notes open under that row, and the block
  should still read as one piece, as far as is reasonable.
- How the dashed outline is drawn (an SVG over the row, as in the drawing,
  or something else), provided it hugs the row's rounded shape.
- How the dragged block is lifted and shown while it moves.
- The Undo after Link: how the earlier statuses and orders are kept.

## Done when
- Unit tests for the model helpers (link validation, gathering, the shared
  patch, picking rules) and the MCP changes.
- e2e:
  - link two tasks and see the joined block;
  - change status from one and see both change, through Done and back;
  - move list and space;
  - drag the block;
  - delete one and Undo;
  - Add tasks…, Unlink this task, Unlink all;
  - Undo a link;
  - the compact ⋯ menu.
- Screenshots in light and dark: picking, a joined block, hover with the
  menu open. Checked by eye against the drawing.
- README section and CHANGELOG entry; released as 0.14.0 the usual way,
  after the user tries it.
