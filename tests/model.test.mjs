import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRanges, toggleBold, isRangeBold, segments, fromSegments, trimRich,
  createTask, applyPatch, validateTask, migrate, arrangeBoard, arrangeOngoing, arrangeDone, orderBetween, nextOrder,
  attachmentFiles, plainToHtml, ATT_FILE, SPACES,
  isDay, dayString, addDays, dueLabel, longDay, weekdayOf, monthGrid,
  TOMBSTONE_TTL_MS, uuid, applyLinked, linkMates, linkGroups, LINK_MAX, LINKED_FIELDS,
  gatherLinks, linkPositions, ordersBetween, canPick, linkRoom, planLink, planUnlink, dropSlot, dropOrders,
} from '../src/shared/model.mjs';

test('normalizeRanges sorts, merges, clamps and drops empty ranges', () => {
  assert.deepEqual(normalizeRanges([[5, 8], [0, 2], [1, 3], [8, 9], [4, 4], [-3, 1], [9, 50]], 10),
    [[0, 3], [5, 10]]);
  assert.deepEqual(normalizeRanges([[3, 1]], 10), [[1, 3]]);
  assert.deepEqual(normalizeRanges('junk', 10), []);
  assert.deepEqual(normalizeRanges([[1, 'x'], [2, 4]], 10), [[2, 4]]);
});

test('toggleBold bolds one word, then un-bolds it', () => {
  const text = 'Call the bank today';
  let b = toggleBold([], 9, 13, text.length);
  assert.deepEqual(b, [[9, 13]]);
  assert.ok(isRangeBold(b, 9, 13));
  b = toggleBold(b, 9, 13, text.length);
  assert.deepEqual(b, []);
});

test('toggleBold over a partly bold range bolds all of it', () => {
  assert.deepEqual(toggleBold([[2, 4]], 0, 6, 10), [[0, 6]]);
});

test('toggleBold inside a bold range splits it', () => {
  assert.deepEqual(toggleBold([[0, 10]], 3, 5, 10), [[0, 3], [5, 10]]);
});

test('whole-row toggle', () => {
  assert.deepEqual(toggleBold([], 0, 5, 5), [[0, 5]]);
  assert.deepEqual(toggleBold([[0, 5]], 0, 5, 5), []);
});

test('segments and fromSegments round-trip', () => {
  const text = 'Ship the build tonight';
  const bold = [[5, 8], [15, 22]];
  const runs = segments(text, bold);
  assert.deepEqual(runs.map((r) => r.text).join(''), text);
  assert.deepEqual(runs.filter((r) => r.bold).map((r) => r.text), ['the', 'tonight']);
  assert.deepEqual(fromSegments(runs), { text, bold });
});

test('fromSegments merges adjacent bold runs', () => {
  assert.deepEqual(fromSegments([{ text: 'ab', bold: true }, { text: 'cd', bold: true }, { text: 'e', bold: false }]),
    { text: 'abcde', bold: [[0, 4]] });
});

test('trimRich keeps bold aligned with trimmed text', () => {
  assert.deepEqual(trimRich('  hello world ', [[2, 7]]), { text: 'hello world', bold: [[0, 5]] });
  assert.deepEqual(trimRich('  x ', [[0, 1]]), { text: 'x', bold: [] });
});

test('createTask defaults', () => {
  const t = createTask({ text: 'a' }, Date.parse('2026-10-26T10:00:00Z'));
  assert.equal(t.status, 'todo');
  assert.equal(t.priority, null);
  assert.equal(t.deletedAt, null);
  assert.equal(t.createdAt, '2026-10-26T10:00:00.000Z');
  assert.equal(t.createdAt, t.updatedAt);
  assert.match(t.id, /^[0-9a-f-]{36}$/);
});

test('applyPatch validates fields and bumps updatedAt', () => {
  const t = createTask({ text: 'abc' }, 0);
  const n = applyPatch(t, { status: 'bogus', priority: 'urgent', bold: [[0, 99]], id: 'hijack', notesHeight: 5 }, 1000);
  assert.equal(n.status, 'todo');
  assert.equal(n.priority, null);
  assert.deepEqual(n.bold, [[0, 3]]);
  assert.equal(n.id, t.id);
  assert.equal(n.notesHeight, 72);
  assert.equal(n.updatedAt, new Date(1000).toISOString());
  assert.equal(applyPatch(t, { status: 'done', priority: 'high' }).status, 'done');
});

test('validateTask repairs or rejects', () => {
  assert.equal(validateTask(null), null);
  assert.equal(validateTask({ text: 'no id' }), null);
  const v = validateTask({ id: 'x', text: 'hi', status: 'weird', bold: [[0, 9]], createdAt: '2026-01-01T00:00:00Z' });
  assert.equal(v.status, 'todo');
  assert.deepEqual(v.bold, [[0, 2]]);
  assert.equal(v.updatedAt, v.createdAt);
});

test('migrate keeps deviceId, drops expired tombstones', () => {
  const now = Date.parse('2026-10-26T00:00:00Z');
  const old = new Date(now - TOMBSTONE_TTL_MS - 1).toISOString();
  const recent = new Date(now - 1000).toISOString();
  const f = migrate({
    deviceId: 'dev1',
    tasks: [
      { id: 'a', createdAt: recent },
      { id: 'b', createdAt: recent, deletedAt: old },
      { id: 'c', createdAt: recent, deletedAt: recent },
      'garbage',
    ],
  }, now);
  assert.equal(f.schemaVersion, 1);
  assert.equal(f.deviceId, 'dev1');
  assert.deepEqual(f.tasks.map((t) => t.id), ['a', 'c']);
  assert.ok(migrate(undefined).deviceId);
});

function mk(id, status, order, priority = null, createdAt = `2026-10-26T00:00:0${order}Z`) {
  return { ...createTask({ status, priority, order }), id, createdAt };
}

test('board: default groups today by status, To Do first, no Done', () => {
  const tasks = [
    mk('d1', 'done', 1), mk('p2', 'in_progress', 3), mk('h1', 'on_hold', 2),
    mk('t1', 'todo', 4), mk('p1', 'in_progress', 1), { ...mk('x', 'in_progress', 0), deletedAt: 'z' },
  ];
  const b = arrangeBoard(tasks, 'default');
  assert.deepEqual(b.map((s) => s.status), ['todo', 'in_progress', 'awaiting_approval', 'on_hold']);
  assert.deepEqual(b.map((s) => s.tasks.map((t) => t.id)), [['t1'], ['p1', 'p2'], [], ['h1']]);
});

test('board: priority sort is one list with To Do in it, high then medium then none', () => {
  const tasks = [mk('n', 'todo', 1), mk('m', 'in_progress', 2, 'medium'), mk('h', 'on_hold', 3, 'high'), mk('d', 'done', 4, 'high')];
  const b = arrangeBoard(tasks, 'priority');
  assert.equal(b.length, 1);
  assert.equal(b[0].status, null);
  assert.deepEqual(b[0].tasks.map((t) => t.id), ['h', 'm', 'n']);
});

test('board: created sort ignores drag order', () => {
  const tasks = [mk('b', 'todo', 1, null, '2026-10-26T02:00:00Z'), mk('a', 'todo', 9, null, '2026-10-26T01:00:00Z')];
  assert.deepEqual(arrangeBoard(tasks, 'created')[0].tasks.map((t) => t.id), ['a', 'b']);
  assert.deepEqual(arrangeBoard(tasks, 'manual')[0].tasks.map((t) => t.id), ['b', 'a']);
});

test('orderBetween and nextOrder', () => {
  assert.equal(orderBetween(1, 2), 1.5);
  assert.equal(orderBetween(null, 2), 1);
  assert.equal(orderBetween(4, null), 5);
  assert.equal(orderBetween(null, null), 0);
  assert.equal(nextOrder([{ order: 3 }, { order: 7 }]), 8);
  assert.equal(nextOrder([]), 1);
});

test('Awaiting Approval sits between In Progress and On Hold', () => {
  const b = arrangeBoard([mk('h', 'on_hold', 1), mk('w', 'awaiting_approval', 2), mk('p', 'in_progress', 3)], 'default');
  assert.deepEqual(b.filter((s) => s.tasks.length).map((s) => s.tasks[0].id), ['p', 'w', 'h']);
});

test('the board shows today only; Ongoing groups its projects; Done gathers both lists', () => {
  const on = (id, status, order) => ({ ...mk(id, status, order), list: 'ongoing' });
  const tasks = [on('od', 'done', 1), on('ot', 'todo', 2), on('op2', 'in_progress', 4), on('op1', 'in_progress', 3),
    on('ow', 'awaiting_approval', 5), mk('t', 'todo', 6), mk('p', 'in_progress', 7), mk('d', 'done', 8)];
  assert.deepEqual(arrangeBoard(tasks, 'default').flatMap((s) => s.tasks.map((t) => t.id)), ['t', 'p']);
  const og = arrangeOngoing(tasks, 'default');
  assert.deepEqual(og.map((s) => s.status), ['todo', 'in_progress', 'awaiting_approval', 'on_hold']);
  assert.deepEqual(og.map((s) => s.tasks.map((t) => t.id)), [['ot'], ['op1', 'op2'], ['ow'], []]);
  // Ongoing stays grouped whatever the sort; the sort orders each group.
  assert.equal(arrangeOngoing(tasks, 'priority').length, 4);
  assert.deepEqual(arrangeDone(tasks).map((t) => t.id).sort(), ['d', 'od']);
});

test('done: latest finished first, by doneAt', () => {
  const at = (id, doneAt) => ({ ...mk(id, 'done', 1), doneAt });
  const tasks = [at('a', '2026-11-01T10:00:00.000Z'), at('b', '2026-11-03T10:00:00.000Z'), at('c', '2026-11-02T10:00:00.000Z'),
    { ...at('x', '2026-11-04T00:00:00.000Z'), deletedAt: 'z' }];
  assert.deepEqual(arrangeDone(tasks).map((t) => t.id), ['b', 'c', 'a']);
});

test('doneAt: set on becoming done, kept through edits, cleared on leaving', () => {
  const t = createTask({ text: 'x' }, Date.parse('2026-11-01T00:00:00Z'));
  assert.equal(t.doneAt, null);
  const d = applyPatch(t, { status: 'done' }, Date.parse('2026-11-02T00:00:00Z'));
  assert.equal(d.doneAt, '2026-11-02T00:00:00.000Z');
  const e = applyPatch(d, { notes: 'later' }, Date.parse('2026-11-05T00:00:00Z'));
  assert.equal(e.doneAt, '2026-11-02T00:00:00.000Z');
  assert.equal(applyPatch(e, { status: 'todo' }).doneAt, null);
  assert.equal(applyPatch(d, { doneAt: 'forged' }).doneAt, d.doneAt);
  assert.ok(createTask({ status: 'done' }).doneAt);
});

test('doneAt: older done tasks borrow their last edit', () => {
  const v = validateTask({ id: 'a', text: 'x', status: 'done', updatedAt: '2026-11-01T00:00:00Z' });
  assert.equal(v.doneAt, '2026-11-01T00:00:00.000Z');
  assert.equal(validateTask({ id: 'b', status: 'todo', doneAt: '2026-11-01T00:00:00Z' }).doneAt, null);
  assert.equal(validateTask({ id: 'c', status: 'done', doneAt: '2026-10-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }).doneAt, '2026-10-01T00:00:00.000Z');
});

test('list and notesDir default, validate and survive a patch', () => {
  const t = createTask({ text: 'x' });
  assert.equal(t.list, 'today');
  assert.equal(t.notesDir, 'auto');
  assert.equal(createTask({ list: 'ongoing' }).list, 'ongoing');
  assert.equal(createTask({ list: 'bogus' }).list, 'today');
  const n = applyPatch(t, { list: 'ongoing', notesDir: 'rtl' });
  assert.equal(n.list, 'ongoing');
  assert.equal(n.notesDir, 'rtl');
  const bad = applyPatch(n, { list: 'nope', notesDir: 'up' });
  assert.equal(bad.list, 'ongoing');
  assert.equal(bad.notesDir, 'rtl');
  const v = validateTask({ id: 'old', text: 'from v0.1.0' });   // no list / notesDir on disk
  assert.equal(v.list, 'today');
  assert.equal(v.notesDir, 'auto');
});

test('notes formatting rides along with the plain text, and plain notes alone clear it', () => {
  const t = createTask({ text: 'x' });
  assert.equal(t.notesHtml, '');
  const rich = applyPatch(t, { notes: 'Call Dana', notesHtml: '<b>Call</b> Dana' });
  assert.equal(rich.notesHtml, '<b>Call</b> Dana');
  assert.equal(applyPatch(rich, { status: 'done' }).notesHtml, '<b>Call</b> Dana');
  assert.equal(applyPatch(rich, { notes: 'Email Dana' }).notesHtml, '');
  assert.equal(validateTask({ id: 'old', text: 'v0.5' }).notesHtml, '');
});

test('attachments: found in a note, and kept when plain notes replace it', () => {
  const img = '<img src="clearday-file://att/0b5c1e2a-1111-4222-8333-944445555666.png" alt="logo &amp; mark.png">';
  const doc = '<span class="att" data-att="0b5c1e2a-1111-4222-8333-944445555777.pdf" data-name="brief.pdf" contenteditable="false">brief.pdf</span>';
  const t = applyPatch(createTask({ text: 'x' }), { notes: 'old\n[image: logo & mark.png]', notesHtml: `<div>old</div><div>${img}</div><div>${doc}</div>` });
  assert.deepEqual([...attachmentFiles(t.notesHtml)].sort(),
    ['0b5c1e2a-1111-4222-8333-944445555666.png', '0b5c1e2a-1111-4222-8333-944445555777.pdf']);
  // Claude rewrites the notes as plain text, repeating the image line it read.
  const n = applyPatch(t, { notes: 'new text\n[image: logo & mark.png]' });
  assert.equal(n.notes, 'new text\n[image: logo & mark.png]\n[file: brief.pdf]');
  assert.ok(n.notesHtml.startsWith('<div>new text</div>'));
  assert.ok(n.notesHtml.includes(img) && n.notesHtml.includes(doc));
  assert.equal(n.notesHtml.split('clearday-file://').length, 2);   // the image once, not twice
  // A note without attachments still loses its formatting to plain notes.
  const plain = applyPatch(applyPatch(createTask(), { notes: 'a', notesHtml: '<b>a</b>' }), { notes: 'b' });
  assert.equal(plain.notesHtml, '');
  assert.ok(ATT_FILE.test('0b5c1e2a-1111-4222-8333-944445555666.png'));
  assert.ok(!ATT_FILE.test('../etc/passwd'));
});

test('plainToHtml: bullets and escaping', () => {
  assert.equal(plainToHtml('a <b>\n- one\n- two\nend'), '<div>a &lt;b&gt;</div><ul><li>one</li><li>two</li></ul><div>end</div>');
  assert.equal(plainToHtml(''), '');
});

test('space: Work by default, validated, and each board shows only its own', () => {
  assert.deepEqual(SPACES, ['work', 'personal']);
  assert.equal(createTask({ text: 'x' }).space, 'work');
  assert.equal(createTask({ space: 'personal' }).space, 'personal');
  assert.equal(createTask({ space: 'bogus' }).space, 'work');
  // Tasks saved before 0.10 have no space.
  assert.equal(validateTask({ id: 'a', text: 'old' }).space, 'work');
  const p = applyPatch(createTask({ text: 'x' }), { space: 'personal' });
  assert.equal(p.space, 'personal');
  assert.equal(applyPatch(p, { space: 'nope' }).space, 'personal');

  const at = (id, status, space, list = 'today') => ({ ...mk(id, status, 1), space, list });
  const tasks = [at('w', 'todo', 'work'), at('p', 'todo', 'personal'), at('wo', 'in_progress', 'work', 'ongoing'),
    at('po', 'in_progress', 'personal', 'ongoing'), at('wd', 'done', 'work'), at('pd', 'done', 'personal', 'ongoing')];
  const ids = (sections) => sections.flatMap((s) => s.tasks.map((t) => t.id));
  assert.deepEqual(ids(arrangeBoard(tasks, 'default', 'work')), ['w']);
  assert.deepEqual(ids(arrangeBoard(tasks, 'default', 'personal')), ['p']);
  assert.deepEqual(ids(arrangeBoard(tasks, 'default')).sort(), ['p', 'w']);
  assert.deepEqual(ids(arrangeOngoing(tasks, 'default', 'personal')), ['po']);
  assert.deepEqual(arrangeDone(tasks, 'work').map((t) => t.id), ['wd']);
  assert.deepEqual(arrangeDone(tasks, 'personal').map((t) => t.id), ['pd']);
  assert.equal(arrangeDone(tasks).length, 2);
});

// ─── Due dates ───────────────────────────────────────────────────────────────
// Today in these tests is Sunday 22 November 2026.

test('dueLabel words and states', () => {
  const T = '2026-11-22';
  assert.deepEqual(dueLabel('2026-11-22', T), { text: 'Today', state: 'today' });
  assert.deepEqual(dueLabel('2026-11-23', T), { text: 'Tomorrow', state: 'later' });
  assert.deepEqual(dueLabel('2026-11-27', T), { text: 'Fri', state: 'later' });
  assert.deepEqual(dueLabel('2026-11-28', T), { text: 'Sat', state: 'later' });      // 6 days on
  assert.deepEqual(dueLabel('2026-11-29', T), { text: '29 Nov', state: 'later' });   // 7 days on
  assert.deepEqual(dueLabel('2026-12-04', T), { text: '4 Dec', state: 'later' });
  assert.deepEqual(dueLabel('2027-01-03', T), { text: '3 Jan 2027', state: 'later' });
  assert.deepEqual(dueLabel('2026-11-21', T), { text: 'Yesterday', state: 'late' });
  assert.deepEqual(dueLabel('2026-11-18', T), { text: '18 Nov', state: 'late' });
  assert.deepEqual(dueLabel('2025-12-30', T), { text: '30 Dec 2025', state: 'late' });
  assert.deepEqual(dueLabel('2027-01-01', '2026-12-30'), { text: 'Fri', state: 'later' });   // across the year
  assert.deepEqual(dueLabel('2026-03-30', '2026-03-28'), { text: 'Mon', state: 'later' });   // across a DST change
});

test('day helpers', () => {
  assert.equal(dayString(new Date(2026, 2, 29, 0, 30)), '2026-03-29');
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(addDays('2026-11-22', 7), '2026-11-29');
  assert.equal(longDay('2026-11-27', '2026-11-22'), 'Fri 27 Nov');
  assert.equal(longDay('2026-11-22'), 'Sun 22 Nov 2026');
  assert.equal(weekdayOf('2026-11-27'), 'Fri');
  for (const bad of ['2026-02-29', '2026-13-01', '2026-11-31', 'Friday', '', null, 20261127]) assert.equal(isDay(bad), false, String(bad));
  assert.equal(isDay('2028-02-29'), true);
});

test('monthGrid', () => {
  const sun = monthGrid(2026, 10, 0);   // November 2026 starts on a Sunday
  assert.equal(sun.length, 35);
  assert.equal(sun[0], '2026-11-01');
  assert.equal(sun[29], '2026-11-30');
  assert.deepEqual(sun.slice(30), [null, null, null, null, null]);
  const mon = monthGrid(2026, 10, 1);
  assert.equal(mon.length, 42);
  assert.equal(mon[6], '2026-11-01');
  assert.deepEqual(mon.slice(0, 6), [null, null, null, null, null, null]);
});

test('tasks carry a due day, validated', () => {
  assert.equal(createTask({ text: 'a' }).due, null);
  assert.equal(createTask({ text: 'a', due: '2026-11-27' }).due, '2026-11-27');
  assert.equal(createTask({ text: 'a', due: '2026-02-30' }).due, null);
  const t = createTask({ text: 'a', due: '2026-11-27' });
  assert.equal(applyPatch(t, { due: '2026-12-01' }).due, '2026-12-01');
  assert.equal(applyPatch(t, { due: null }).due, null);
  assert.equal(applyPatch(t, { due: 'junk' }).due, '2026-11-27');   // a bad value keeps the old one
  assert.equal(applyPatch(t, { text: 'b' }).due, '2026-11-27');
  assert.equal(validateTask({ ...t, due: 'junk' }).due, null);
  const old = { ...t }; delete old.due;
  assert.equal(migrate({ tasks: [old] }).tasks[0].due, null);
});

// ─── Linked tasks ────────────────────────────────────────────────────────────

test('link: a UUID or null; anything else reads as null', () => {
  const t = createTask({ text: 'a' });
  assert.equal(t.link, null);
  const id = uuid();
  assert.equal(applyPatch(t, { link: id }).link, id);
  assert.equal(applyPatch(t, { link: 'nope' }).link, null);
  assert.equal(validateTask({ ...t, link: 42 }).link, null);
  assert.equal(validateTask({ ...t, link: id }).link, id);
  assert.equal(LINK_MAX, 4);
  assert.deepEqual(LINKED_FIELDS, ['status', 'list', 'space']);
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

test('gatherLinks: the block sits at its first task, in link order, in any sort', () => {
  const L = uuid();
  const t = (text, order, priority = null, link = null) => ({ ...createTask({ text, status: 'in_progress', priority, order }), link });
  const tasks = [t('vega', 1, null, L), t('hub', 2, 'medium'), t('dfend', 3, 'high', L), t('vision', 4)];
  const names = (secs) => secs.flatMap((s) => s.tasks.map((x) => x.text));
  assert.deepEqual(names(arrangeBoard(tasks, 'default')), ['vega', 'dfend', 'hub', 'vision']);
  assert.deepEqual(names(arrangeBoard(tasks, 'priority')), ['vega', 'dfend', 'hub', 'vision']);   // at dfend's High, link order inside
  assert.equal(typeof gatherLinks, 'function');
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
  assert.deepEqual(ordersBetween(null, null, 2), [0, 1]);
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

test('dropOrders: a neighbour inside a block counts at the block\'s place', () => {
  // A and C linked (orders 1, 3); B, unlinked at 2, shows after the block: A C B X.
  const L = uuid(), L2 = uuid();
  const mk = (text, order, link = null) => ({ ...createTask({ text, order }), link });
  const A = mk('A', 1, L), B = mk('B', 2), C = mk('C', 3, L), X = mk('X', 4);
  const names = (ts) => arrangeBoard(ts, 'manual')[0].tasks.map((t) => t.text);
  const place = (ts, ids, orders) => ts.map((t) => (ids.includes(t.id) ? { ...t, order: orders[ids.indexOf(t.id)] } : t));
  const tasks = [A, B, C, X];
  assert.deepEqual(names(tasks), ['A', 'C', 'B', 'X']);
  assert.deepEqual(names(place(tasks, [X.id], dropOrders(tasks, [X.id], C.id, B.id))), ['A', 'C', 'X', 'B']);
  // A linked pair dropped in the same slot lands there, in its own order.
  const D1 = mk('D1', 5, L2), D2 = mk('D2', 6, L2);
  const all = [...tasks, D1, D2];
  assert.deepEqual(names(place(all, [D1.id, D2.id], dropOrders(all, [D1.id, D2.id], C.id, B.id))), ['A', 'C', 'D1', 'D2', 'B', 'X']);
});
