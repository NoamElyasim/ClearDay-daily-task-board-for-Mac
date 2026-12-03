// The renderer's copy of the board, plus UI-only state. Every change goes to
// the main process first (which owns tasks.json) and the task it returns
// replaces the local one, so the two never drift.
const api = window.clearday;

export const state = {
  tasks: new Map(),       // id → Task (live tasks only)
  sort: 'default',
  selectedId: null,
  selecting: false,       // picking tasks to delete together
  picked: new Set(),      // the ids picked while selecting
  linking: null,          // picking tasks to link: { origin, members, picked, list } (app.js startLinking)
  editingId: null,
  openNotes: new Set(),   // the id whose notes panel is open (one at most)
  collapsed: new Set(),   // folded sections (board and Ongoing tab), as 'list:status' keys
  compact: false,
  space: 'work',          // the board showing: 'work' | 'personal'
  side: 'ongoing',        // side tab showing: 'ongoing' | 'done'
  sideHidden: false,      // the side panel folded away (wide layout)
  sideWidth: null,        // the side panel's dragged width in px; null is the default
  notesTools: 'open',     // the notes' formatting menu: 'open' | 'min'
  spellcheck: true,       // spelling in notes (Preferences)
  today: '',              // this Mac's day, "YYYY-MM-DD" (updateDate in app.js)
  firstDay: 0,            // the region's first day of the week, 0 = Sunday (for the calendar)
};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
export function changed(opts = {}) { for (const fn of listeners) fn(opts); }

export async function load() {
  const tasks = await api.tasks.list();
  state.tasks = new Map(tasks.map((t) => [t.id, t]));
}

export async function createTask(fields) {
  const t = await api.tasks.create(fields);
  state.tasks.set(t.id, t);
  return t;
}

// A linked task's change can reach its mates (status, list, space), so the
// whole board is read again then.
export async function updateTask(id, patch) {
  const before = state.tasks.get(id);
  const t = await api.tasks.update(id, patch);
  if (t && (t.link || before?.link)) {
    await load();
    return state.tasks.get(id) || t;
  }
  if (t && !t.deletedAt) state.tasks.set(t.id, t);
  return t;
}

export async function removeTask(id) {
  const t = await api.tasks.remove(id);
  state.tasks.delete(id);
  state.openNotes.delete(id);
  state.picked.delete(id);
  if (state.selectedId === id) state.selectedId = null;
  return t;
}

export async function restoreTask(id) {
  const t = await api.tasks.restore(id);
  if (t?.link) await load();
  else if (t) state.tasks.set(t.id, t);
  return t;
}
