// The task model, shared by the main process (which owns the store) and the
// renderer (which applies the same changes optimistically). Pure functions
// only — no Electron, no DOM — so a future iPhone app can port it line for
// line, and sync only has to agree on this one shape.

export const SCHEMA_VERSION = 1;

export const STATUSES = ['todo', 'in_progress', 'awaiting_approval', 'on_hold', 'done'];
export const STATUS_LABELS = {
  todo: 'To Do',
  in_progress: 'In Progress',
  awaiting_approval: 'Awaiting Approval',
  on_hold: 'On Hold',
  done: 'Done',
};
// Main board sections, top to bottom. Done has its own side tab; the Ongoing
// tab groups its projects under the same headings.
export const BOARD_STATUSES = ['todo', 'in_progress', 'awaiting_approval', 'on_hold'];

// Which list a task belongs to: today's board (with its To Do panel), or the
// Ongoing list of long-term projects beside it.
export const LISTS = ['today', 'ongoing'];

// Which side of life a task belongs to. Work and Personal are two separate
// boards: each has its own today, Ongoing and Done. Tasks from before 0.10
// have no space; they are Work.
export const SPACES = ['work', 'personal'];
export const SPACE_LABELS = { work: 'Work', personal: 'Personal' };

// Writing direction of a task's notes; 'auto' follows the text.
export const NOTES_DIRS = ['auto', 'ltr', 'rtl'];

export const PRIORITIES = [null, 'medium', 'high'];
export const PRIORITY_LABELS = { null: 'None', medium: 'Medium', high: 'High' };
const PRIORITY_RANK = { high: 0, medium: 1, null: 2 };

export const SORTS = ['default', 'priority', 'created', 'manual'];
export const SORT_LABELS = {
  default: 'Default (by status)',
  priority: 'By priority',
  created: 'By creation time',
  manual: 'Manual (drag & drop)',
};

export const DEFAULT_NOTES_HEIGHT = 160;
// Deleted tasks are kept as tombstones so a future sync can tell "deleted on
// the Mac" from "never seen on the phone". Old ones are purged on load.
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const nowIso = (now = Date.now()) => new Date(now).toISOString();

export function uuid() {
  return globalThis.crypto.randomUUID();
}

// ─── Bold ranges ─────────────────────────────────────────────────────────────
// Task text is plain text plus a list of [start, end) character ranges that
// are bold. Kept sorted, non-overlapping and merged, so two equal-looking
// texts always have equal data.

export function normalizeRanges(ranges, length) {
  const clean = (Array.isArray(ranges) ? ranges : [])
    .filter((r) => Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]))
    .map(([a, b]) => [Math.max(0, Math.min(a, b, length)), Math.min(length, Math.max(a, b))])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of clean) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

export function isRangeBold(ranges, start, end) {
  if (end <= start) return false;
  return ranges.some(([a, b]) => a <= start && b >= end);
}

function subtract(ranges, start, end) {
  const out = [];
  for (const [a, b] of ranges) {
    if (b <= start || a >= end) { out.push([a, b]); continue; }
    if (a < start) out.push([a, start]);
    if (b > end) out.push([end, b]);
  }
  return out;
}

// The B button: bold the range, or un-bold it if it is already all bold.
export function toggleBold(ranges, start, end, length) {
  if (end <= start) return normalizeRanges(ranges, length);
  const next = isRangeBold(ranges, start, end)
    ? subtract(ranges, start, end)
    : [...ranges, [start, end]];
  return normalizeRanges(next, length);
}

// Text cut into runs of equal weight, for rendering.
export function segments(text, ranges) {
  const out = [];
  let pos = 0;
  for (const [a, b] of normalizeRanges(ranges, text.length)) {
    if (a > pos) out.push({ text: text.slice(pos, a), bold: false });
    out.push({ text: text.slice(a, b), bold: true });
    pos = b;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), bold: false });
  return out;
}

// The inverse: runs back into text + ranges (what an edited row serialises to).
export function fromSegments(runs) {
  let text = '';
  const bold = [];
  for (const r of runs) {
    if (r.bold && r.text) bold.push([text.length, text.length + r.text.length]);
    text += r.text;
  }
  return { text, bold: normalizeRanges(bold, text.length) };
}

// Trims the text and moves the ranges with it.
export function trimRich(text, bold) {
  const lead = text.length - text.trimStart().length;
  const trimmed = text.trim();
  const shifted = bold.map(([a, b]) => [a - lead, b - lead]);
  return { text: trimmed, bold: normalizeRanges(shifted, trimmed.length) };
}

// ─── Tasks ───────────────────────────────────────────────────────────────────

// ─── Due dates ───────────────────────────────────────────────────────────────
// A due date is a day, "YYYY-MM-DD", not a moment: it means the same day in
// any time zone, and days are counted on the strings themselves (in UTC), so
// a daylight-saving change can never move one. Names are fixed English, like
// the rest of the app.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

// The day as a UTC timestamp, or NaN if it isn't a real one.
function dayMs(s) {
  const m = typeof s === 'string' && s.match(DAY);
  if (!m) return NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const ms = Date.UTC(y, mo, d);
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo && back.getUTCDate() === d ? ms : NaN;
}
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
const pad2 = (n) => String(n).padStart(2, '0');

export const isDay = (s) => Number.isFinite(dayMs(s));

// The local date of a moment: what "today" is on this Mac.
export const dayString = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export const addDays = (day, n) => fromMs(dayMs(day) + n * DAY_MS);

export const weekdayOf = (day) => WEEKDAYS[new Date(dayMs(day)).getUTCDay()];

// "4 Dec", or "3 Jan 2027" when it isn't the year of `today` (or no today).
function shortDate(day, today) {
  const d = new Date(dayMs(day));
  const sameYear = today && new Date(dayMs(today)).getUTCFullYear() === d.getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${sameYear ? '' : ` ${d.getUTCFullYear()}`}`;
}

// "Fri 27 Nov" (the calendar's footer), with the year as in shortDate.
export const longDay = (day, today) => `${weekdayOf(day)} ${shortDate(day, today)}`;

// What a row's date label says, and how loudly: Today, Tomorrow, the day's
// name for the rest of the coming week, then the date; Yesterday, then the
// date, once it is late.
export function dueLabel(due, today) {
  const diff = Math.round((dayMs(due) - dayMs(today)) / DAY_MS);
  if (diff === 0) return { text: 'Today', state: 'today' };
  if (diff === 1) return { text: 'Tomorrow', state: 'later' };
  if (diff === -1) return { text: 'Yesterday', state: 'late' };
  if (diff >= 2 && diff <= 6) return { text: weekdayOf(due), state: 'later' };
  return { text: shortDate(due, today), state: diff < 0 ? 'late' : 'later' };
}

// A month as calendar cells, week by week from firstDay (0 = Sunday): null
// for the blanks before the 1st and after the last day, which complete the
// last week.
export function monthGrid(year, month, firstDay) {
  const first = Date.UTC(year, month, 1);
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const lead = (new Date(first).getUTCDay() - firstDay + 7) % 7;
  const cells = Array(lead).fill(null);
  for (let i = 0; i < count; i++) cells.push(fromMs(first + i * DAY_MS));
  while (cells.length % 7) cells.push(null);
  return cells;
}

export function createTask({ text = '', bold = [], status = 'todo', priority = null, order = 0, list = 'today', space = 'work', due = null } = {}, now = Date.now()) {
  const t = String(text);
  const ts = nowIso(now);
  return {
    id: uuid(),
    text: t,
    bold: normalizeRanges(bold, t.length),
    status: STATUSES.includes(status) ? status : 'todo',
    priority: PRIORITIES.includes(priority) ? priority : null,
    list: LISTS.includes(list) ? list : 'today',
    space: SPACES.includes(space) ? space : 'work',
    due: isDay(due) ? due : null,
    notes: '',
    notesHtml: '',
    notesHeight: DEFAULT_NOTES_HEIGHT,
    notesDir: 'auto',
    order,
    createdAt: ts,
    updatedAt: ts,
    doneAt: status === 'done' ? ts : null,
    deletedAt: null,
    link: null,
  };
}

// ─── Notes: attachments and plain text ───────────────────────────────────────
// Files attached to a note are copied into the app's attachments folder as
// <uuid>.<ext> and referenced from the note's cleaned HTML, which stays the
// one record of them (a future sync carries the HTML and the files):
//   an image   <img src="clearday-file://att/<file>" alt="<name>">
//   a document <span class="att" data-att="<file>" data-name="<name>" …>name</span>
export const ATT_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;
export const ATT_URL = 'clearday-file://att/';
const ATT_REF = /(?:clearday-file:\/\/att\/|data-att=")([0-9a-f-]{36}\.[a-z0-9]{1,8})/g;
const ATT_EL = /<img [^>]*src="clearday-file:\/\/att\/[^"]+"[^>]*>|<span class="att"[^>]*>[^<]*<\/span>/g;

// The attachment files a note's HTML refers to.
export function attachmentFiles(html) {
  return new Set([...String(html || '').matchAll(ATT_REF)].map((m) => m[1]));
}

const unescapeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// How an attachment reads in the plain notes: "[image: name]", "[file: name]".
function attachmentLines(html) {
  return [...String(html || '').matchAll(ATT_EL)].map(([el]) => {
    const alt = el.match(/ alt="([^"]*)"/), name = el.match(/ data-name="([^"]*)"/);
    return el.startsWith('<img') ? `[image: ${unescapeAttr(alt?.[1] || 'image')}]` : `[file: ${unescapeAttr(name?.[1] || 'file')}]`;
  });
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const BULLET = /^\s*(?:[-*•])\s+(.*)$/;

// Plain notes (older notes, or notes Claude wrote) as editor markup: lines
// starting with "- ", "* " or "• " become bullets.
export function plainToHtml(text) {
  if (!text) return '';
  let html = '';
  let inList = false;
  for (const line of String(text).split('\n')) {
    const m = line.match(BULLET);
    if (m) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${escapeHtml(m[1]) || '<br>'}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    html += `<div>${escapeHtml(line) || '<br>'}</div>`;
  }
  if (inList) html += '</ul>';
  return html;
}

// Plain notes written over a note that holds attachments (Claude rewriting
// it): the attachments stay, after the new text. Lines that only name one of
// them ("[image: x]", as Claude read it) are not repeated.
function keepAttachments(notes, oldHtml) {
  const els = [...String(oldHtml || '').matchAll(ATT_EL)].map((m) => m[0]);
  if (!els.length) return null;
  const lines = new Set(attachmentLines(oldHtml));
  const text = String(notes).split('\n').filter((l) => !lines.has(l.trim())).join('\n').replace(/\n+$/, '');
  return {
    notes: [text, ...attachmentLines(oldHtml)].filter(Boolean).join('\n'),
    notesHtml: plainToHtml(text) + els.map((el) => `<div>${el}</div>`).join(''),
  };
}

// notes is the plain text (search, Claude); notesHtml, when set, is the same
// note with its formatting (bold, underline, strikethrough, sizes, bullets,
// links, attachments), already cleaned by the editor. Setting notes alone
// clears the formatting, but keeps any attachments.
const EDITABLE = ['text', 'bold', 'status', 'priority', 'list', 'space', 'due', 'notes', 'notesHtml', 'notesHeight', 'notesDir', 'order', 'deletedAt', 'link'];

// Applies a partial update. Unknown keys are dropped and every field is
// validated, so a bad patch from either side can never corrupt the store.
export function applyPatch(task, patch, now = Date.now()) {
  const next = { ...task };
  for (const k of EDITABLE) if (k in patch) next[k] = patch[k];
  next.text = String(next.text ?? '');
  next.bold = normalizeRanges(next.bold, next.text.length);
  if (!STATUSES.includes(next.status)) next.status = task.status;
  if (!PRIORITIES.includes(next.priority)) next.priority = task.priority;
  if (!LISTS.includes(next.list)) next.list = LISTS.includes(task.list) ? task.list : 'today';
  if (!SPACES.includes(next.space)) next.space = SPACES.includes(task.space) ? task.space : 'work';
  if (next.due !== null && !isDay(next.due)) next.due = isDay(task.due) ? task.due : null;
  if (!NOTES_DIRS.includes(next.notesDir)) next.notesDir = NOTES_DIRS.includes(task.notesDir) ? task.notesDir : 'auto';
  next.notes = String(next.notes ?? '');
  if ('notes' in patch && !('notesHtml' in patch)) {
    const kept = keepAttachments(next.notes, task.notesHtml);
    next.notesHtml = kept ? kept.notesHtml : '';
    if (kept) next.notes = kept.notes;
  }
  next.notesHtml = String(next.notesHtml ?? '');
  next.notesHeight = clampNotesHeight(next.notesHeight);
  if (!Number.isFinite(next.order)) next.order = task.order;
  if (next.deletedAt !== null && typeof next.deletedAt !== 'string') next.deletedAt = task.deletedAt;
  // A bad link reads as none: a task unlinked by mistake is safer than a stuck one.
  next.link = asLink(next.link);
  next.updatedAt = nowIso(now);
  // When it was finished, for the Done tab's order: set on becoming done,
  // cleared on leaving it, kept through any other edit.
  if (next.status !== 'done') next.doneAt = null;
  else if (task.status !== 'done' || !task.doneAt) next.doneAt = next.updatedAt;
  return next;
}

// ─── Linked tasks ────────────────────────────────────────────────────────────
// Linked tasks share a `link` id (a UUID). They always share status, list and
// space, so a change to one of those reaches every live task in the link, and
// the board shows them as one block. Everything else stays per task. A link
// needs 2 live tasks: a task whose mates are all deleted shows as unlinked,
// but keeps its id, so Undo after a delete rejoins the link.
export const LINK_MAX = 4;
export const LINKED_FIELDS = ['status', 'list', 'space'];
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asLink = (v) => (typeof v === 'string' && LINK_ID.test(v) ? v : null);

// link id → its live tasks in drag order, for links with 2 or more.
export function linkGroups(tasks) {
  const all = new Map();
  for (const t of tasks) {
    if (t.deletedAt || !t.link) continue;
    if (!all.has(t.link)) all.set(t.link, []);
    all.get(t.link).push(t);
  }
  const groups = new Map();
  for (const [id, list] of all) if (list.length >= 2) groups.set(id, list.sort(byOrder));
  return groups;
}

// The other live tasks in this task's link; none when it is unlinked.
export function linkMates(tasks, id) {
  const t = tasks.find((x) => x.id === id);
  if (!t?.link) return [];
  return tasks.filter((x) => x.id !== id && !x.deletedAt && x.link === t.link).sort(byOrder);
}

// applyPatch for one task, carried across its link: status, list and space go
// to every live mate at the same moment. A deleted task brought back takes its
// link's current status, list and space, so linked tasks never drift apart.
//   → { tasks (a new array), changed (the named task first, then each mate
//       that actually changed) }
export function applyLinked(tasks, id, patch, now = Date.now()) {
  const target = tasks.find((t) => t.id === id);
  if (!target) return { tasks, changed: [] };
  let next = applyPatch(target, patch, now);
  const mates = next.link ? tasks.filter((t) => t.id !== id && !t.deletedAt && t.link === next.link) : [];
  const changed = [];
  if (target.deletedAt && 'deletedAt' in patch && patch.deletedAt === null && mates.length) {
    const [m] = mates;
    next = applyPatch(target, { ...patch, status: m.status, list: m.list, space: m.space }, now);
    if (next.status === 'done' && m.doneAt) next.doneAt = m.doneAt;
  } else if (!next.deletedAt && LINKED_FIELDS.some((k) => k in patch)) {
    const shared = {};
    for (const k of LINKED_FIELDS) if (k in patch) shared[k] = next[k];
    for (const m of mates) {
      if (LINKED_FIELDS.every((k) => !(k in shared) || m[k] === shared[k])) continue;
      changed.push(applyPatch(m, shared, now));
    }
  }
  changed.unshift(next);
  const byId = new Map(changed.map((t) => [t.id, t]));
  return { tasks: tasks.map((t) => byId.get(t.id) || t), changed };
}

export function clampNotesHeight(h) {
  return Number.isFinite(h) ? Math.round(Math.min(800, Math.max(72, h))) : DEFAULT_NOTES_HEIGHT;
}

// Repairs anything loaded from disk into a valid task, or null if it cannot be.
export function validateTask(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const created = Date.parse(raw.createdAt);
  const createdAt = Number.isFinite(created) ? new Date(created).toISOString() : nowIso();
  const updated = Date.parse(raw.updatedAt);
  const text = String(raw.text ?? '');
  return {
    id: raw.id,
    text,
    bold: normalizeRanges(raw.bold, text.length),
    status: STATUSES.includes(raw.status) ? raw.status : 'todo',
    priority: PRIORITIES.includes(raw.priority) ? raw.priority : null,
    list: LISTS.includes(raw.list) ? raw.list : 'today',
    space: SPACES.includes(raw.space) ? raw.space : 'work',
    due: isDay(raw.due) ? raw.due : null,
    notes: String(raw.notes ?? ''),
    notesHtml: String(raw.notesHtml ?? ''),
    notesHeight: clampNotesHeight(raw.notesHeight),
    notesDir: NOTES_DIRS.includes(raw.notesDir) ? raw.notesDir : 'auto',
    order: Number.isFinite(raw.order) ? raw.order : created || 0,
    createdAt,
    updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : createdAt,
    // Done tasks from before 0.9 have no doneAt; their last edit stands in.
    doneAt: raw.status !== 'done' ? null
      : Number.isFinite(Date.parse(raw.doneAt)) ? new Date(Date.parse(raw.doneAt)).toISOString()
      : Number.isFinite(updated) ? new Date(updated).toISOString() : createdAt,
    deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
    link: asLink(raw.link),
  };
}

// Whatever was on disk → the current file shape. Version 1 is the first, so
// this only validates for now; later versions add steps here.
export function migrate(file, now = Date.now()) {
  const src = file && typeof file === 'object' ? file : {};
  const tasks = (Array.isArray(src.tasks) ? src.tasks : [])
    .map(validateTask)
    .filter(Boolean)
    .filter((t) => !t.deletedAt || now - Date.parse(t.deletedAt) < TOMBSTONE_TTL_MS);
  return {
    schemaVersion: SCHEMA_VERSION,
    deviceId: typeof src.deviceId === 'string' && src.deviceId ? src.deviceId : uuid(),
    tasks,
  };
}

// ─── Ordering ────────────────────────────────────────────────────────────────

const byOrder = (a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const byCreated = (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const byPriority = (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || byOrder(a, b);

export function comparator(sort) {
  if (sort === 'priority') return byPriority;
  if (sort === 'created') return byCreated;
  return byOrder; // 'default' and 'manual' both follow the drag order
}

// Live tasks, of one list and one space when those are given (a space left
// out means both).
const live = (tasks, list, space) => tasks.filter((t) => !t.deletedAt
  && (!list || (t.list || 'today') === list) && (!space || (t.space || 'work') === space));
const byStatus = (tasks, cmp, groups) => BOARD_STATUSES.map((status) => ({ status, tasks: gatherLinks(tasks.filter((t) => t.status === status).sort(cmp), groups) }));

// Each link's tasks in a sorted list, pulled together behind the first of them
// in that order, in the link's own order. So a block sits where drag order,
// its highest priority or its earliest task puts it.
export function gatherLinks(sorted, groups) {
  if (!groups?.size) return sorted;
  const here = new Map(sorted.map((t) => [t.id, t]));
  const seen = new Set();
  const out = [];
  for (const t of sorted) {
    if (seen.has(t.id)) continue;
    const group = t.link && groups.get(t.link);
    for (const m of group || [t]) {
      if (!here.has(m.id) || seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(here.get(m.id));
    }
  }
  return out;
}

// Where each row sits in its joined block: 'first', 'middle' or 'last'. Only
// runs of 2 or more adjacent tasks of one link join; a link split across
// sections shows as separate rows.
export function linkPositions(list, groups) {
  const pos = new Map();
  let i = 0;
  while (i < list.length) {
    const link = list[i].link;
    let j = i + 1;
    if (link && groups.has(link)) while (j < list.length && list[j].link === link) j++;
    if (j - i >= 2) for (let k = i; k < j; k++) pos.set(list[k].id, k === i ? 'first' : k === j - 1 ? 'last' : 'middle');
    i = j;
  }
  return pos;
}

// The board: today's tasks that are not done, in one space. Default sort
// groups them by status, To Do first; the other sorts show one list in that
// order.
//   → [{ status, tasks }]  (a section with status null is the one flat list)
export function arrangeBoard(tasks, sort = 'default', space) {
  const cmp = comparator(sort);
  const groups = linkGroups(tasks);
  const mine = live(tasks, 'today', space).filter((t) => t.status !== 'done');
  return sort === 'default' ? byStatus(mine, cmp, groups) : [{ status: null, tasks: gatherLinks(mine.sort(cmp), groups) }];
}

// The Ongoing tab: the space's long-term projects not yet done, always
// grouped by status (To Do first), each group in the sort's order.
export function arrangeOngoing(tasks, sort = 'default', space) {
  return byStatus(live(tasks, 'ongoing', space).filter((t) => t.status !== 'done'), comparator(sort), linkGroups(tasks));
}

// The Done tab: the space's finished tasks, from today and Ongoing, the
// latest finished first.
export function arrangeDone(tasks, space) {
  const at = (t) => t.doneAt || t.updatedAt;
  return gatherLinks(live(tasks, null, space).filter((t) => t.status === 'done')
    .sort((a, b) => at(b).localeCompare(at(a)) || a.id.localeCompare(b.id)), linkGroups(tasks));
}

// Drag-and-drop works in Default (within and across sections) and Manual.
export function canDrag(sort) {
  return sort === 'default' || sort === 'manual';
}

// The `order` for a task dropped between two neighbours (either may be
// missing at the ends of a list). Midpoints keep every other task untouched.
export function orderBetween(before, after) {
  if (before == null && after == null) return 0;
  if (before == null) return after - 1;
  if (after == null) return before + 1;
  return (before + after) / 2;
}

// n orders, ascending, strictly between two neighbours (either may be missing).
export function ordersBetween(before, after, n) {
  if (before == null && after == null) return Array.from({ length: n }, (_, i) => i);
  if (before == null) return Array.from({ length: n }, (_, i) => after - n + i);
  if (after == null) return Array.from({ length: n }, (_, i) => before + 1 + i);
  const step = (after - before) / (n + 1);
  return Array.from({ length: n }, (_, i) => before + step * (i + 1));
}

// n orders for a drop between two shown neighbours. A neighbour inside a
// block counts at the block's place (its first task's order), where gathering
// shows it, so the drop lands where it was let go.
export function dropOrders(tasks, memberIds, prevId, nextId) {
  const groups = linkGroups(tasks);
  const at = (id) => {
    const t = tasks.find((x) => x.id === id);
    return t ? (groups.get(t.link)?.[0] ?? t).order : null;
  };
  let lo = at(prevId), hi = at(nextId);
  if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
  return ordersBetween(lo, hi, memberIds.length);
}

// ─── Linking: what can be picked, and the patches for link, unlink, drop ────

// A task can join the origin's link if it is live, not done, in the same list
// and space, and in no other link.
export function canPick(tasks, originId, id) {
  if (id === originId) return false;
  const o = tasks.find((t) => t.id === originId);
  const t = tasks.find((x) => x.id === id);
  if (!o || !t || o.deletedAt || t.deletedAt || t.status === 'done') return false;
  return (t.list || 'today') === (o.list || 'today') && (t.space || 'work') === (o.space || 'work')
    && linkMates(tasks, id).length === 0;
}

// How many more tasks the origin's link can take.
export function linkRoom(tasks, originId) {
  return Math.max(0, LINK_MAX - 1 - linkMates(tasks, originId).length);
}

// The patches that link the picked tasks to the origin (and its link, if it
// has one). The picked tasks take the origin's status and orders right after
// the link's last task, so the block stays together on its own.
//   → [{ id, patch }]  (empty when nothing can be linked)
export function planLink(tasks, originId, pickedIds, makeId = uuid) {
  const origin = tasks.find((t) => t.id === originId);
  if (!origin || origin.deletedAt) return [];
  const mates = linkMates(tasks, originId);
  const members = [origin, ...mates].sort(byOrder);
  const picked = [...new Set(pickedIds)].filter((id) => canPick(tasks, originId, id))
    .slice(0, linkRoom(tasks, originId)).map((id) => tasks.find((t) => t.id === id));
  if (!picked.length) return [];
  const link = mates.length ? origin.link : makeId();
  const last = members[members.length - 1];
  const skip = new Set([...members, ...picked].map((t) => t.id));
  const next = tasks.filter((t) => !t.deletedAt && !skip.has(t.id) && t.order > last.order
    && (t.list || 'today') === (origin.list || 'today') && (t.space || 'work') === (origin.space || 'work')).sort(byOrder)[0];
  const orders = ordersBetween(last.order, next ? next.order : null, picked.length);
  const out = mates.length ? [] : [{ id: origin.id, patch: { link } }];
  picked.forEach((t, i) => out.push({ id: t.id, patch: { link, status: origin.status, order: orders[i] } }));
  return out;
}

// The patches that take one task out of its link (and the last one left with
// it, since a link needs two), or end the whole link.
export function planUnlink(tasks, id, all = false) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return [];
  const mates = linkMates(tasks, id);
  const out = [t, ...(all || mates.length === 1 ? mates : [])];
  return out.map((x) => ({ id: x.id, patch: { link: null } }));
}

// A drop that falls inside another block lands just after that block, so a
// block is never split by a drop.
export function dropSlot(list, prevId, nextId, groups) {
  const prev = list.find((t) => t.id === prevId);
  const next = list.find((t) => t.id === nextId);
  if (!prev || !next || !prev.link || prev.link !== next.link || !groups.has(prev.link)) return { prevId, nextId };
  let i = list.indexOf(next);
  while (i < list.length && list[i].link === prev.link) i++;
  return { prevId: list[i - 1].id, nextId: list[i]?.id ?? null };
}

export function nextOrder(tasks) {
  return tasks.reduce((m, t) => Math.max(m, t.order), 0) + 1;
}
