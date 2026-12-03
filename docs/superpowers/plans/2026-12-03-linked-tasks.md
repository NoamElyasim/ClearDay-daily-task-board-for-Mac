# Linked tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Link 2–4 tasks so they sit together as one joined block and always share status, list and space (ClearDay 0.14).

**Architecture:**
- **Data:** each task gets a `link` field, a group id. Pure helpers in `src/shared/model.mjs` do the work:
  - apply a status, list or space change to the whole link;
  - gather a link's tasks into one block when the board is arranged;
  - plan link, unlink and drop orders.
- **Writers:** both writers of `tasks.json` call the same helper. These are `src/main/store.mjs` (the app, and Claude/Codex through the bridge) and `src/mcp/backend.mjs` `fileBackend` (Claude/Codex with the app closed).
- **Renderer:** draws the joined block with per-row attributes; there is no wrapper element, so FLIP and drag keep working.
- **Picking** is a mode like Select mode.

**Tech Stack:** Electron 44, vanilla JS ES modules, `node:test`, the e2e harness `tools/e2e/main.mjs`, shots `tools/shots/main.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-03-linked-tasks-design.md`. Read it with this plan. Drawing v2 is in the session scratchpad, `link-tasks/index.html`.

## Global Constraints

- No runtime dependencies. Vanilla JS ES modules. Comments in the codebase's plain style.
- Light and dark, Preferences → Text size, the compact layout (window < 620 px) and reduced motion.
- `link` is a UUID string or `null`. The schema version stays 1.
- A link holds at most 4 tasks (`LINK_MAX = 4`).
- Shared fields: `status`, `list`, `space`. Everything else stays per task.
- Icon B, verbatim: `<path d="M6.2 11.3H4.7a3.3 3.3 0 0 1 0-6.6h1.5M9.8 4.7h1.5a3.3 3.3 0 0 1 0 6.6H9.8M5.4 8h5.2"/>`. Unlink is the same without the bar: `<path d="M6.2 11.3H4.7a3.3 3.3 0 0 1 0-6.6h1.5M9.8 4.7h1.5a3.3 3.3 0 0 1 0 6.6H9.8"/>`.
- The joined block:
  - 2 px between rows.
  - Inner corners square.
  - Outer corners keep `--radius-row` (20px).
- Hover ring: 2 px, `color-mix(in srgb, var(--accent) 45%, transparent)`, about 3 px outside the block.
- The moving dashed outline:
  - Stroke: accent, 2 px, about 4 px outside the rows, corner radius 23 px.
  - Dashes `7 5`, offset moving −12 px every 0.7 s (linear).
  - It stands still with reduced motion.
- Copy, verbatim:
  - Hover tools: "Link to other tasks" and "Linked: add or unlink".
  - Picking: "Up to N more", with "Four at most" when there's no room left; "Link N"; "Cancel".
  - Menu: "Add tasks…", "Unlink this task", "Unlink all"; "Link tasks…" in the compact ⋯ menu.
  - Toast: "N tasks linked" with Undo.

## Review Focus

1. **A link split across sections or lists.** This can come from an older build, or from a write that skipped the rule. Such rows must show as separate, unjoined rows and must not throw. Pinned in Task 2 (`linkPositions` test).
2. **A task vanishing while picking.** Claude deletes it, or ⌘⌫. A vanished origin ends picking; a vanished pick is dropped. Pinned in Task 5 (e2e).
3. **Switching Work/Personal, or the side tab, while picking.** This ends picking without linking anything. Pinned in Task 5 (e2e).
4. **Undo of a link after one of its tasks was deleted.** Undo skips the missing task and restores the rest without an error. Pinned in Task 5 (e2e).
5. **Long titles that wrap to two lines inside a joined block** (narrow window, large text). The corners, the 2 px gap and the hover ring still line up. Pinned in Task 8 (shot `linked-compact-light`, checked by eye).

---

### Task 1: The `link` field and the shared-field rule

**Files:**
- Modify: `src/shared/model.mjs` (`EDITABLE`, `applyPatch`, `validateTask`, new exports after `applyPatch`)
- Test: `tests/model.test.mjs`

**Interfaces:**
- Produces:
  - `LINK_MAX = 4`
  - `LINKED_FIELDS = ['status', 'list', 'space']`
  - `linkGroups(tasks) → Map<string, Task[]>`: live tasks only, links with ≥ 2 live tasks, each array sorted by `order` (the model's `byOrder`).
  - `linkMates(tasks, id) → Task[]`: the other live tasks in `id`'s link; `[]` when unlinked.
  - `applyLinked(tasks, id, patch, now = Date.now()) → { tasks: Task[], changed: Task[] }`: `tasks` is a new array with replacements, and `changed[0]` is the task named.

- [ ] **Step 1: Write the failing tests**

```js
test('link: a UUID or null; anything else reads as null', () => {
  const t = createTask({ text: 'a' });
  assert.equal(t.link, null);
  const id = uuid();
  assert.equal(applyPatch(t, { link: id }).link, id);
  assert.equal(applyPatch(t, { link: 'nope' }).link, null);
  assert.equal(validateTask({ ...t, link: 42 }).link, null);
  assert.equal(validateTask({ ...t, link: id }).link, id);
});

test('applyLinked: status, list and space go to the whole link, at one moment', () => {
  const L = uuid();
  const [a, b, c] = ['A', 'B', 'C'].map((text, i) => ({ ...createTask({ text, status: 'in_progress', order: i }), link: i < 2 ? L : null }));
  const { tasks, changed } = applyLinked([a, b, c], a.id, { status: 'done' }, 1000);
  assert.deepEqual(changed.map((t) => t.id), [a.id, b.id]);
  assert.ok(tasks.filter((t) => t.link === L).every((t) => t.status === 'done' && t.doneAt === new Date(1000).toISOString()));
  assert.equal(tasks.find((t) => t.id === c.id).status, 'in_progress');
  const moved = applyLinked(tasks, b.id, { list: 'ongoing', space: 'personal' }).tasks;
  assert.ok(moved.filter((t) => t.link === L).every((t) => t.list === 'ongoing' && t.space === 'personal'));
});

test('applyLinked: priority, due, text and notes stay per task', () => {
  const L = uuid();
  const [a, b] = ['A', 'B'].map((text) => ({ ...createTask({ text }), link: L }));
  const { tasks, changed } = applyLinked([a, b], a.id, { priority: 'high', due: '2026-12-09', text: 'A2' });
  assert.equal(changed.length, 1);
  assert.equal(tasks[1].priority, null);
  assert.equal(tasks[1].due, null);
});

test('applyLinked: one live task left reads as unlinked; a bad status does not spread', () => {
  const L = uuid();
  const [a, b] = ['A', 'B'].map((text) => ({ ...createTask({ text }), link: L }));
  const gone = { ...b, deletedAt: new Date().toISOString() };
  assert.deepEqual(linkMates([a, gone], a.id), []);
  assert.equal(linkGroups([a, gone]).size, 0);
  assert.equal(applyLinked([a, b], a.id, { status: 'bogus' }).changed.length, 1);
});

test('applyLinked: a restored task takes its link\'s current status, list and space', () => {
  const L = uuid();
  const [a, b] = ['A', 'B'].map((text) => ({ ...createTask({ text, status: 'todo' }), link: L }));
  const deleted = { ...b, deletedAt: new Date().toISOString() };
  const moved = { ...a, status: 'done', list: 'ongoing', space: 'personal' };
  const back = applyLinked([moved, deleted], b.id, { deletedAt: null }).changed[0];
  assert.deepEqual([back.status, back.list, back.space, back.link], ['done', 'ongoing', 'personal', L]);
  // With no live mate it comes back as it was, keeping its link.
  const alone = applyLinked([{ ...moved, deletedAt: 'x' }, deleted], b.id, { deletedAt: null }).changed[0];
  assert.deepEqual([alone.status, alone.link], ['todo', L]);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/model.test.mjs`
Expected: FAIL (`applyLinked is not exported` / `link` undefined).

- [ ] **Step 3: Implement it in `src/shared/model.mjs`**
  - `createTask` returns `link: null`.
  - `'link'` goes into `EDITABLE`.
  - `applyPatch` and `validateTask` keep `link` only if it matches `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`, else `null`. In `applyPatch` a bad value means `null`, not the old value: unlinking by mistake is safer than a stuck link.
  - `applyLinked`:
    - `next = applyPatch(target, patch, now)`.
    - Its mates are live tasks with `link === next.link`, excluding the target.
    - **Restoring** (the target had `deletedAt`, the patch has `deletedAt: null`, and there are mates): recompute `next` with the first mate's `status`, `list` and `space` merged into the patch.
    - **Otherwise**, if `next` is live and the patch has any key in `LINKED_FIELDS`: each mate gets `applyPatch(mate, sharedSubset, now)`. The values come from `next`, so they are already validated. A mate is included in `changed` only if a value actually differs.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS, all suites (84 + 5).

- [ ] **Step 5: Commit**

```bash
git add src/shared/model.mjs tests/model.test.mjs
git commit -m "Model: a link field, and status, list and space shared across a link"
```

---

### Task 2: Blocks, and planning link, unlink and drops

**Files:**
- Modify: `src/shared/model.mjs` (arrange functions, new exports)
- Test: `tests/model.test.mjs`

**Interfaces:**
- Consumes: `linkGroups`, `linkMates`, `LINK_MAX` (Task 1).
- Produces:
  - `gatherLinks(sorted, groups) → Task[]`: each link's tasks in this list follow its first one, in the link's order. Applied in `arrangeBoard`, `arrangeOngoing` and `arrangeDone`, with `groups = linkGroups(tasks)` built once per call.
  - `linkPositions(list, groups) → Map<id, 'first'|'middle'|'last'>`: only runs of ≥ 2 adjacent tasks of one link.
  - `ordersBetween(before, after, n) → number[]`: `n` ascending values strictly between. A `null` end works like `orderBetween`'s; both null gives `0..n-1`.
  - `canPick(tasks, originId, id) → boolean`: same space and list as the origin, live, not done, not the origin, and in no link (`linkMates(tasks, id).length === 0`).
  - `linkRoom(tasks, originId) → number`: `max(0, LINK_MAX - 1 - linkMates(tasks, originId).length)`.
  - `planLink(tasks, originId, pickedIds, makeId = uuid) → Array<{ id, patch }>`.
  - `planUnlink(tasks, id, all = false) → Array<{ id, patch }>`.
  - `dropSlot(list, prevId, nextId, groups) → { prevId, nextId }`: pulls a drop that falls inside another block out to just after it.

- [ ] **Step 1: Write the failing tests**

```js
test('gatherLinks: the block sits at its first task, in link order, in any sort', () => {
  const L = uuid();
  const t = (text, order, priority = null, link = null) => ({ ...createTask({ text, status: 'in_progress', priority, order }), link });
  const tasks = [t('vega', 1, null, L), t('hub', 2, 'medium'), t('dfend', 3, 'high', L), t('vision', 4)];
  const names = (secs) => secs.flatMap((s) => s.tasks.map((x) => x.text));
  assert.deepEqual(names(arrangeBoard(tasks, 'default')), ['vega', 'dfend', 'hub', 'vision']);
  assert.deepEqual(names(arrangeBoard(tasks, 'priority')), ['vega', 'dfend', 'hub', 'vision']);   // at dfend's High, link order inside
});

test('linkPositions: only adjacent runs in one list join', () => {
  const L = uuid();
  const [a, b, c] = ['a', 'b', 'c'].map((text, i) => ({ ...createTask({ text, order: i }), link: L }));
  const groups = linkGroups([a, b, c]);
  assert.deepEqual([...linkPositions([a, b, c], groups)], [[a.id, 'first'], [b.id, 'middle'], [c.id, 'last']]);
  assert.equal(linkPositions([a], groups).size, 0);   // its mates are in another section: no join, no throw
});

test('ordersBetween spreads n orders inside the gap', () => {
  assert.deepEqual(ordersBetween(1, 2, 3), [1.25, 1.5, 1.75]);
  assert.deepEqual(ordersBetween(5, null, 2), [6, 7]);
  assert.deepEqual(ordersBetween(null, 5, 2), [3, 4]);
});

test('canPick and linkRoom', () => {
  const L = uuid();
  const mk = (o) => ({ ...createTask({ text: 'x', ...o }), link: o.link ?? null });
  const origin = mk({}), ok = mk({}), done = mk({ status: 'done' }), ongoing = mk({ list: 'ongoing' }),
    personal = mk({ space: 'personal' }), inA = mk({ link: L }), inB = mk({ link: L });
  const all = [origin, ok, done, ongoing, personal, inA, inB];
  assert.deepEqual(all.map((t) => canPick(all, origin.id, t.id)), [false, true, false, false, false, false, false]);
  assert.equal(linkRoom(all, origin.id), 3);
  assert.equal(linkRoom(all, inA.id), 2);
});

test('planLink: one id, the starting status, orders right after the first task', () => {
  const tasks = [['vega', 1, 'in_progress'], ['hub', 2, 'in_progress'], ['dfend', 3, 'on_hold']]
    .map(([text, order, status]) => createTask({ text, order, status }));
  const [vega, , dfend] = tasks;
  const patches = planLink(tasks, vega.id, [dfend.id], () => '11111111-1111-4111-8111-111111111111');
  assert.deepEqual(patches, [
    { id: vega.id, patch: { link: '11111111-1111-4111-8111-111111111111' } },
    { id: dfend.id, patch: { link: '11111111-1111-4111-8111-111111111111', status: 'in_progress', order: 1.5 } },
  ]);
});

test('planUnlink: this task, the last one left, or all', () => {
  const L = uuid();
  const [a, b, c] = ['a', 'b', 'c'].map((text, i) => ({ ...createTask({ text, order: i }), link: L }));
  assert.deepEqual(planUnlink([a, b, c], a.id), [{ id: a.id, patch: { link: null } }]);
  assert.deepEqual(planUnlink([a, b], a.id).map((p) => p.id), [a.id, b.id]);
  assert.deepEqual(planUnlink([a, b, c], b.id, true).map((p) => p.id).sort(), [a.id, b.id, c.id].sort());
});

test('dropSlot: a drop inside another block lands after it', () => {
  const L = uuid();
  const [x, a, b, y] = ['x', 'a', 'b', 'y'].map((text, i) => ({ ...createTask({ text, order: i }), link: text === 'a' || text === 'b' ? L : null }));
  assert.deepEqual(dropSlot([x, a, b, y], a.id, b.id, linkGroups([x, a, b, y])), { prevId: b.id, nextId: y.id });
  assert.deepEqual(dropSlot([x, a, b, y], x.id, a.id, linkGroups([x, a, b, y])), { prevId: x.id, nextId: a.id });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/model.test.mjs`
Expected: FAIL (the new exports are missing).

- [ ] **Step 3: Implement**
  - **`planLink`:**
    - Its members are the origin plus its mates, by order.
    - The id is the origin's `link` if it has mates, else `makeId()`.
    - The origin gets `{ link }` only when the id is new.
    - Picked ids are filtered by `canPick` and capped at `linkRoom`.
    - Each picked task gets `{ link, status: origin.status, order }`. The orders come from `ordersBetween(lastMember.order, next?.order ?? null, n)`. `next` is the live task with the smallest order above the last member's, in the same list and space, outside the link and not among the picked.
  - **`planUnlink`:**
    - One task: `[{ id, link: null }]`, plus the single remaining mate when only one is left.
    - `all`: every member.
    - A task with a stale id (no live mates) gets cleared.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/model.mjs tests/model.test.mjs
git commit -m "Model: links gather into one block; planning link, unlink and drops"
```

---

### Task 3: Every writer follows the link; Claude and Codex see links

**Files:**
- Modify:
  - `src/main/store.mjs` (`update`)
  - `src/mcp/backend.mjs` (`fileBackend` `change`)
  - `src/mcp/tools.mjs` (`line`, `update_task`)
  - `src/mcp/server.mjs` (`INSTRUCTIONS`)
- Test: `tests/mcp.test.mjs`

**Interfaces:**
- Consumes: `applyLinked`, `linkMates` (Task 1).
- Produces: `store.update(id, patch)` still returns the named task, but now applies the whole link; `restore` and `remove` go through it.

- [ ] **Step 1: Write the failing test**

```js
test('tools: linked tasks share status, list and space, and say so', async () => {
  const b = fileBackend(tmp());
  const one = (await callTool('add_task', { text: 'Vega section', status: 'in_progress' }, b)).data;
  const two = (await callTool('add_task', { text: 'D-Fend slide', status: 'in_progress' }, b)).data;
  const L = '22222222-2222-4222-8222-222222222222';
  await b.update(one.id, { link: L });
  await b.update(two.id, { link: L });
  assert.match((await callTool('list_tasks', {}, b)).text, new RegExp(`Vega section.* · linked with \\[${two.id.slice(0, 8)}\\]`));
  const up = await callTool('update_task', { id: one.id.slice(0, 8), status: 'done' }, b);
  assert.match(up.text, /Also changed \(linked\): \[.{8}\] D-Fend slide/);
  assert.ok((await b.list()).every((t) => t.status === 'done'));
  await callTool('update_task', { id: two.id.slice(0, 8), priority: 'high' }, b);
  assert.equal((await b.list()).find((t) => t.id === one.id).priority, null);
  await callTool('delete_task', { id: one.id.slice(0, 8) }, b);
  assert.equal((await b.list()).length, 1);   // only the task named
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/mcp.test.mjs`
Expected: FAIL on the `linked with` match.

- [ ] **Step 3: Implement**
  - **`store.update`:** `const r = applyLinked(d.tasks, id, patch); d.tasks = r.tasks; scheduleWrite(); return r.changed[0] || null;`. The bridge needs no change.
  - **`fileBackend` `change`:** the same, on the file.
  - **`tools.mjs`:**
    - `line(t, today, all)` appends `` · linked with [${short}], … `` from `linkMates(all, t.id)`.
    - `update_task`, when the patch has `status`, `list` or `space`: re-list after the update. If there are mates, add the line `Also changed (linked): [short] text, [short] text`.
  - **`INSTRUCTIONS`:** append verbatim: ` Linked tasks (up to 4, linked by the user in the app) share one status, list and space: changing one changes all of them; list_tasks marks them "linked with". Linking itself is done in the app.`

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/store.mjs src/mcp/backend.mjs src/mcp/tools.mjs src/mcp/server.mjs tests/mcp.test.mjs
git commit -m "Store and Claude/Codex: a change to a linked task's status, list or space reaches the whole link"
```

---

### Task 4: The joined block on the board

**Files:**
- Modify:
  - `src/renderer/icons.js` (`linkTasks`, `unlinkTasks`)
  - `src/renderer/state.js` (`updateTask`, `restoreTask`)
  - `src/renderer/board.js` (`createRow`, `signature`, `rowFor`, `render`)
  - `src/renderer/app.js` (hover lighting)
  - `src/renderer/app.css`
  - `tools/e2e/main.mjs`

**Interfaces:**
- Consumes: `linkGroups`, `linkPositions`, `linkMates` (Tasks 1–2). The arrange functions already gather.
- Produces, for later tasks:
  - `.task[data-link="<id>"]` and `.task[data-link-pos="first|middle|last"]`, set only inside a joined run;
  - `.task.link-lit`;
  - the row button `[data-action="link"]`.

- [ ] **Step 1: Write the failing e2e checks**

Add a "Linked tasks" block to `run()`, after the due-date checks. Seed it with `store.update`: two In Progress tasks given one `link`, with a third task between them by order. Then:
- `check('linked tasks sit together, the second right under the first', …)`: their `.task` elements are adjacent in `#sections`.
- `check('a joined block: square inner corners, round outer ones, 2px apart', …)`: computed `border-radius` of the first `.row` is `20px 20px 0px 0px` and of the last `0px 0px 20px 20px`; the gap between the rects is 2 ± 0.5 px.
- `check('the hover tools hold the link button, after the calendar', …)`: `.edit-group` children's `data-action` order is `bold, delete, due, link`, and the button's `svg path` `d` equals icon B.
- `check('pointing at one linked task lights the whole block', …)`: after hovering the first row, both `.task` have `link-lit`; after moving away, neither does.
- `check('a lone task with a stale link shows unlinked', …)`: delete one member (`store.remove`), then the other has no `data-link-pos`. Restore it afterwards.

- [ ] **Step 2: Run e2e to see them fail**

Run: `npm run e2e`
Expected: the five new checks FAIL; the rest pass.

- [ ] **Step 3: Implement**
  - **Icons:** `ICONS.linkTasks` and `ICONS.unlinkTasks` from the Global Constraints paths.
  - **`createRow`:** append `button('ctl', 'link', ICONS.linkTasks, 'Link to other tasks')` to `.edit-group` after the due button.
  - **`rowFor(task, pos)`:**
    - Sets or clears `data-link` and `data-link-pos`.
    - Sets the link button's title to "Linked: add or unlink" when `pos` is set.
    - Hides the link button for an unlinked done task.
    - `signature` adds `pos`.
  - **`render`:**
    - Build `groups` once.
    - For each arranged list (board sections, Ongoing groups, Done), compute `linkPositions` and pass `pos` through `reconcile` to `rowFor`.
  - **`state.updateTask` and `restoreTask`:** after the call, if the returned or previous task has a `link`, `await load()` and return `state.tasks.get(id)`. Mates may have changed too.
  - **CSS** (in `app.css`, next to the row rules):
    - `.task[data-link-pos="first"], .task[data-link-pos="middle"] { margin-bottom: -4px; }` turns the list's 6 px gap into 2 px.
    - Radii: first `20px 20px 0 0`, middle `0`, last `0 0 20px 20px`.
    - `.task.link-lit::before` draws the ring: `position: absolute`, `inset: -3px`, 2 px border in the hover-ring colour, `pointer-events: none`.
      - first: `bottom: -1px`, no bottom border, radius `23px 23px 0 0`;
      - middle: `top: -1px`, `bottom: -1px`, side borders only;
      - last: `top: -1px`, no top border, radius `0 0 23px 23px`.
  - **Hover lighting in `app.js`:** a delegated `pointerover`/`pointerout` on `#pane`. Entering a `.task[data-link-pos]` adds `link-lit` to every `.task[data-link="…"]` in the same `.list`; leaving removes it. Off while dragging or picking.

- [ ] **Step 4: Run e2e**

Run: `npm run e2e`
Expected: all checks PASS. Flaky hover/drag checks that fail with another app active pass on rerun (known).

- [ ] **Step 5: Commit**

```bash
git add src/renderer tools/e2e/main.mjs
git commit -m "Board: linked tasks show as one joined block, lit together on hover"
```

---

### Task 5: Picking the tasks to link

**Files:**
- Modify:
  - `src/renderer/index.html` (`#board-tools`; a `.side-tools.link-tools` row at the top of the Ongoing page)
  - `src/renderer/state.js` (`linking`)
  - `src/renderer/board.js` (row states, tools, the outline overlay)
  - `src/renderer/app.js` (start, pick, finish, cancel, keys, drawer, undo stack)
  - `src/renderer/app.css`
  - `tools/e2e/main.mjs`

**Interfaces:**
- Consumes:
  - `canPick`, `linkRoom`, `planLink`, `linkMates` (Task 2);
  - `[data-action="link"]` (Task 4);
  - `showToast(message, { action, actionTip, onAction })`;
  - `updateTask(id, patch)`.
- Produces:
  - `state.linking = null | { origin: id, members: id[], picked: id[], list: 'today'|'ongoing' }`;
  - `startLinking(id)`, used again by Task 6;
  - `#pane.linking`.
- Undo stack: `undos: Array<{ kind: 'delete', ids, was } | { kind: 'link', before }>`. It replaces `deleted`. `was` and `before` hold each task's `{ id, status, list, space, order, link }`.

- [ ] **Step 1: Write the failing e2e checks**

Use real clicks on the seeded board: Vega, Hub and D-Fend in In Progress, an On Hold task, and one Ongoing project.
- `check('the link button starts picking: dashed outline, link sign, tick circles', …)`:
  - `#pane.linking`;
  - one `svg.link-ants rect` whose box encloses the origin row by 4 ± 1 px;
  - the origin's `.pick` shows the link sign;
  - every other today task in the space has a visible `.pick`;
  - the Ongoing project row has `.unpickable`.
- `check('the tools read "Up to 3 more", Link disabled, and Cancel', …)`: `#board-tools .link-hint` text, `.link-go` disabled, `.link-cancel` visible; Collapse and Select hidden.
- `check('ticking D-Fend counts it: "Up to 2 more", "Link 2"', …)`.
- `check('Link joins them: one id, D-Fend under Vega, Vega\'s status', …)`: after clicking `.link-go`, the store shows both with one `link`, D-Fend `in_progress`, the rows adjacent, and a toast "2 tasks linked".
- `check('⌘Z undoes the link and D-Fend\'s status', …)`: both links are null and D-Fend has its old status and order back.
- `check('Esc stops picking and links nothing', …)`.
- `check('Enter links once a task is ticked', …)`.
- `check('four at most: the other circles fade and the hint says "Four at most"', …)`.
- `check('switching to Personal stops picking', …)` and `check('opening Select stops picking', …)`.
- `check('a task deleted while picking drops out; deleting the first one stops picking', …)`: use `store.remove` plus `win.webContents.send('tasks:changed')`.
- `check('undo of a link skips a task deleted since', …)`.
- `check('linking in Ongoing puts the tools at the top of the Ongoing tab', …)`: `.side-page[data-page="ongoing"] .link-tools` is visible and `#board-tools .link-go` is hidden.
- `check('in the narrow window the Ongoing drawer stays open while picking', …)`: `win.setSize(480, 560)`; open the drawer; start linking an Ongoing project; click a second project; the drawer still has `drawer-open`. Click `.link-go`, then restore `win.setSize(780, 560)`.

- [ ] **Step 2: Run e2e to see them fail**

Run: `npm run e2e`
Expected: the new checks FAIL.

- [ ] **Step 3: Implement**
  - **Markup:**
    - `#board-tools` gets `<span class="tool-hint link-hint">`, `<button class="tool-btn primary link-go">` (link icon plus label) and `<button class="tool-btn link-cancel">` (close icon, "Cancel").
    - The Ongoing page gets `<div class="side-tools link-tools">` with the same three, before `.side-sections`.
    - Tips: "Link these tasks (Enter)" and "Stop linking (Esc)".
  - **`startLinking(id)`:**
    - Commit any edit, close the popover, turn Select off.
    - Members are the task plus its mates, in block order.
    - For an Ongoing task: `setSide('ongoing')`, and `setDrawer(true)` when compact.
    - Render.
  - **Click handling:** while `state.linking`, a click on a `.row` runs `togglePick(id)` when `canPick` passes and there is room. Another click unticks it.
  - **The drawer:** the empty-space handler skips `setDrawer(false)` while linking.
  - **Keys:** Esc → `cancelLinking()`. Enter → `finishLinking()` when ≥ 1 is ticked.
  - **Ending picking without linking:** `setSpace`, `setSide` to the other tab, and `setSelecting(true)` call `cancelLinking()`.
  - **`render` prunes `state.linking`:** a vanished origin cancels; a vanished pick is dropped.
  - **Row states in `rowFor`** (join the signature):
    - `.link-member` shows `ICONS.linkTasks` in `.pick` and no circle;
    - `.linkable` shows the circle;
    - `.unpickable` is `opacity: 0.45` and `pointer-events: none`;
    - `.picked` uses the Select-mode look under `#pane.linking`.
    - Status buttons, grips and the hover tools are hidden while linking, as with `#pane.selecting`.
  - **The outline:** one `svg.link-ants` absolutely placed in the panel that holds the members (`#board`, or the Ongoing `.side-page`, which gets `position: relative`).
    - Its box is the union of the members' rows plus 4 px, relative to the panel's content (`+ scrollTop`).
    - Inner `rect`: 1 px inset, `rx: 23px`, the Global Constraints stroke and dashes, and the `march` animation.
    - Redrawn after every render and on resize while linking; removed when picking ends.
    - `@media (prefers-reduced-motion: reduce)` stops the animation.
  - **Tools:**
    - `.link-hint`: `Up to ${room - picked} more`, or `Four at most` when 0 are left.
    - `.link-go`: `Link ${members + picked}`, disabled when nothing is ticked.
    - Shown in the board's tools or the Ongoing row, by `state.linking.list`.
  - **`finishLinking()`:**
    - Run `planLink` and take a `before` snapshot of every id it touches.
    - Apply each patch with `updateTask`, in order.
    - Push `{ kind: 'link', before }`, then show toast `${n} tasks linked`: Undo, tip "Unlink them (⌘Z)".
  - **Undoing a link:**
    - First `{ link: before.link }` for each task still present.
    - Then `{ status, order }` for each.
  - **Refactor:** `deleted` becomes `undos`. ⌘Z undoes the latest entry of either kind. The delete toast's Undo undoes its own entry.

- [ ] **Step 4: Run e2e**

Run: `npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer tools/e2e/main.mjs
git commit -m "Linking: pick up to 3 more tasks from a row, on the board or in Ongoing; Undo unlinks"
```

---

### Task 6: The link menu and the narrow window's ⋯ menu

**Files:**
- Modify:
  - `src/renderer/app.js` (`linkItems`, the `'link'` action, `moreItems`)
  - `tools/e2e/main.mjs`

**Interfaces:**
- Consumes: `startLinking` (Task 5), `planUnlink`, `linkRoom` (Task 2), `openPopover(anchor, items)`, `ICONS.linkTasks`, `ICONS.unlinkTasks`, `ICONS.plus`, `ICONS.close`.
- Produces: `linkItems(task) → items[]`.

- [ ] **Step 1: Write the failing e2e checks**
- `check('on a linked task the link button opens Add tasks…, Unlink this task, Unlink all', …)`: `.popover .pop-item` texts, in that order.
- `check('Add tasks… goes back to picking with the link outlined', …)`: `#pane.linking`, every member `.link-member`, and the hint is `Up to 2 more` for a pair.
- `check('Unlink this task takes it out; with one left, the link ends', …)`: in a 3-task link the other two stay linked; in a pair both links become null.
- `check('Unlink all ends the link; statuses and places stay', …)`.
- `check('no Add tasks… once four are linked', …)`.
- `check('the narrow ⋯ menu offers Link tasks…, and on a linked task the three link items', …)`: use `win.setSize(480, 560)`.

- [ ] **Step 2: Run e2e to see them fail**

Run: `npm run e2e`
Expected: the new checks FAIL.

- [ ] **Step 3: Implement**
  - `'link'` action: linked → `openPopover(btn, linkItems(task))`; unlinked → `startLinking(id)`.
  - `linkItems`:
    - `Add tasks…` (`ICONS.plus`), only when `linkRoom > 0` and the task isn't done;
    - `Unlink this task` (`ICONS.unlinkTasks`) applies `planUnlink(all, id)`;
    - `Unlink all` (`ICONS.close`) applies `planUnlink(all, id, true)`.

    Apply each patch with `updateTask`, then `render({ animate: true })`.
  - `moreItems`: after the due item, `Link tasks…` (`ICONS.linkTasks`) for an unlinked task that isn't done, or `linkItems(task)` for a linked one.

- [ ] **Step 4: Run e2e**

Run: `npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/app.js tools/e2e/main.mjs
git commit -m "Linked tasks: the link menu (Add tasks, Unlink this task, Unlink all), and the narrow ⋯ menu"
```

---

### Task 7: The block moves as one

**Files:**
- Modify:
  - `src/renderer/dnd.js` (lift the block)
  - `src/renderer/app.js` (`onDrop`, `moveList`, `moveSpace`, delete Undo toast)
  - `tools/e2e/main.mjs`

**Interfaces:**
- Consumes: `ordersBetween`, `dropSlot`, `linkGroups`, `linkMates` (Task 2); the store rule (Task 3).
- Produces: `onDrop(id, { list, listStatus, prevId, nextId })`, as now. `prevId`/`nextId` never name the dragged block's own tasks.

- [ ] **Step 1: Write the failing e2e checks**
- `check('changing one linked task\'s status changes both, through Done and back', …)`:
  - use the status picker on Vega and pick Done;
  - both are in the Done tab, joined;
  - from Done, pick To Do on D-Fend;
  - both are in To Do.
- `check('Move to Ongoing moves the whole link, and says how many', …)`: toast `Moved 2 tasks to Ongoing`.
- `check('Move to Personal moves the whole link', …)`.
- `check('dragging one drags the block, and a new section sets both statuses', …)`: use the existing pointer-drag helper, grip of D-Fend → On Hold; both are `on_hold`, adjacent, in link order.
- `check('a block dropped inside another block lands after it', …)`.
- `check('deleting one leaves a pair unlinked; Undo rejoins it', …)`.
- `check('Undo brings a deleted task back to its link\'s new status, and says where', …)`: delete one, mark the other Done, ⌘Z. The restored task is Done, linked, and a toast reads `Brought back to Done`.

- [ ] **Step 2: Run e2e to see them fail**

Run: `npm run e2e`
Expected: the new checks FAIL. The status, list and space ones may already pass thanks to Task 3; keep them as guards.

- [ ] **Step 3: Implement**
  - **`dnd.js` `begin`:**
    - If `taskEl.dataset.link` is set, collect its mates in the same list and hide them (`display: none`) for the drag.
    - Size the placeholder to the block's height (the sum of the rows plus gaps).
    - When reading `prev`/`next`, skip the hidden mates.
    - `settle`/`cleanup` show them again.
  - **`onDrop`:**
    - Run `dropSlot` over the target list's live order.
    - Then `ordersBetween(prev, next, members.length)`.
    - The dragged task's patch carries `{ list, status, order }`; the others get `{ order }` in link order.
  - **`moveList` / `moveSpace`:** toast `Moved ${n} tasks to …` when `n > 1`.
  - **Undoing a delete:** compare each restored task with `was`. A changed `status === 'done'` gives `Brought back to Done`; a changed list gives `Brought back to Ongoing` or `Brought back to To Do`; a changed space gives `Brought back to Personal` or `Brought back to Work`. Duration 2500.

- [ ] **Step 4: Run e2e and unit tests**

Run: `npm test && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer tools/e2e/main.mjs
git commit -m "Linked tasks move as one: status, list, space, drag, and Undo back into the link"
```

---

### Task 8: Screenshots and the README

**Files:**
- Modify: `tools/shots/main.mjs`, `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Add the shots**
  - A `withLinks` setup: Vega and D-Fend linked, as in `withDues` with dates.
  - Shots, all 780 × 560 except the compact one:
    - `link-pick-light` / `link-pick-dark`: picking from Vega, D-Fend ticked.
    - `linked-light` / `linked-dark`.
    - `link-menu-light` / `link-menu-dark`: menu open on D-Fend, the block lit.
    - `linked-compact-light`: 420 × 600, long titles wrapping.

- [ ] **Step 2: Render and look**

Run: `npm run shots -- link-pick-light link-pick-dark linked-light linked-dark link-menu-light link-menu-dark linked-compact-light`
Expected: 7 PNGs that match drawing v2 by eye:
- square inner corners and round outer ones;
- a 2 px gap;
- a ring that hugs the block;
- the dashed outline around Vega only;
- wrapped rows aligned in the compact shot.

- [ ] **Step 3: README**
  - A "Linked tasks" section after "Due dates": how to link (link icon → tick up to 3 → Link), what's shared (status, list, space, place), what isn't (priority, date, notes, text), the link menu, and Undo.
  - A features bullet.
  - `link` in the Data list.
  - Claude/Codex: linked tasks are listed with "linked with", and a status change reaches the link.

- [ ] **Step 4: Commit**

```bash
git add tools/shots/main.mjs README.md
git commit -m "Linked tasks: screenshots and README"
```

Release (0.14.0, CHANGELOG, signed DMGs, GitHub release) follows the usual flow after the user tries a build. It is not part of this plan.
