// End-to-end check of the real renderer, driven with real input events
// (clicks, typing, ⌘ shortcuts, a pointer drag) against the real store, in a
// scratch user-data folder. Prints one line per check and exits non-zero if
// any fails.
//
//   npm run e2e
import { app, BrowserWindow, ipcMain } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeSeed } from '../shots/seed.mjs';
import { relayHover } from '../../src/main/hover.mjs';

const REPO = path.join(import.meta.dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'clearday-e2e-'));
process.env.CLEARDAY_USER_DATA = TMP;
writeSeed(TMP);
await import('../../src/main/paths.mjs');
const store = await import('../../src/main/store.mjs');
const settings = await import('../../src/main/settings.mjs');
const widget = await import('../../src/main/widget.mjs');
const attachments = await import('../../src/main/attachments.mjs');
attachments.registerScheme();

let win;
ipcMain.handle('tasks:list', () => store.list());
ipcMain.handle('tasks:create', (_e, f) => store.create(f || {}));
ipcMain.handle('tasks:update', (_e, id, p) => store.update(id, p || {}));
ipcMain.handle('tasks:remove', (_e, id) => store.remove(id));
ipcMain.handle('tasks:restore', (_e, id) => store.restore(id));
ipcMain.handle('settings:get', () => settings.all());
ipcMain.handle('settings:set', (_e, p) => { settings.set(p || {}); win.webContents.send('settings', settings.all()); return settings.all(); });
ipcMain.handle('menu:sort', () => {});
// Attachments are stored for real (in the scratch folder); opening one, or
// a link, is only recorded.
const opened = [];
ipcMain.handle('attach:path', (_e, f) => attachments.addPath(f));
ipcMain.handle('attach:bytes', (_e, n, m, b) => attachments.addBytes(n, m, b));
ipcMain.handle('attach:pick', () => []);
ipcMain.handle('attach:open', (_e, f) => { opened.push(['file', f]); return true; });
ipcMain.handle('link:open', (_e, u) => { opened.push(['link', u]); return true; });
// Updates: GitHub is not asked; the check finds 9.9.9, and installing is
// only recorded.
const FAKE_UPDATE = { current: '0.9.0', latest: '9.9.9', tag: 'v9.9.9', available: true, url: 'https://github.com/example/releases/tag/v9.9.9' };
let installs = 0;
ipcMain.handle('update:known', () => null);
ipcMain.handle('update:check', () => FAKE_UPDATE);
ipcMain.handle('update:skip', (_e, v) => { settings.set({ skippedVersion: v }); return true; });
ipcMain.handle('update:install', () => { installs++; return true; });
// Hiding the app and resetting quick add's permission are only recorded.
const calls = { hide: 0, resetPermission: 0, openPermission: 0 };
let fakeCursor = { x: 0, y: 0 };
ipcMain.handle('app:hide', () => { calls.hide++; return true; });
ipcMain.handle('app:widget', () => { calls.widget = (calls.widget || 0) + 1; return true; });
// The widget itself is the real one, on the real store and settings.
widget.initWidget({
  store, settings,
  setSpace: (space) => { settings.set({ space }); win.webContents.send('settings', settings.all()); widget.refreshWidget(); },
  expand: () => { calls.expand = (calls.expand || 0) + 1; },
  changed: () => win.webContents.send('tasks:changed'),
  zoom: () => 1,
  cursor: () => fakeCursor,   // where the test says the pointer is, for dragging the widget
  animate: () => false,       // no stage: shapes switch at once (hidden windows paint nothing)
});
ipcMain.handle('quick:reset-permission', () => { calls.resetPermission++; return true; });
ipcMain.handle('app:info', () => ({ version: app.getVersion(), dataFile: '', firstDay: 0 }));

// Quick add and the Claude connection aren't exercised here; Preferences
// asks for their status.
ipcMain.handle('quick:status', () => 'ready');
const recordingCalls = [];   // what Preferences told main while picking a key
ipcMain.on('quick:recording', (e, on) => { recordingCalls.push(on); e.sender.setIgnoreMenuShortcuts(!!on); });
ipcMain.handle('quick:show', () => null);
ipcMain.handle('quick:open-permission', () => { calls.openPermission++; return null; });
// Codex: what Preferences is told, and what pressing Connect answers.
const codexStub = { codex: false, codexAvailable: true };
let codexResult = { ok: true, via: 'codex' };
// Claude Desktop: the same, and what pressing its Connect answers.
const desktopStub = { desktop: false, desktopVia: null, desktopOff: false, desktopUpgrade: false, desktopInstalled: true };
let desktopResult = { ok: true, via: 'extension' };
ipcMain.handle('mcp:status', () => ({ ...desktopStub, code: false, command: '', ...codexStub }));
ipcMain.handle('mcp:connect-desktop', () => { calls.connectDesktop = (calls.connectDesktop || 0) + 1; return desktopResult; });
ipcMain.handle('mcp:copy-code-command', () => true);
ipcMain.handle('mcp:connect-codex', () => {
  calls.connectCodex = (calls.connectCodex || 0) + 1;
  if (codexResult === 'throw') throw new Error('the disk is full');
  codexStub.codex = codexResult.ok;
  return codexResult;
});
for (const ch of ['app:reveal-data', 'app:export', 'app:reset-bounds', 'app:quit']) ipcMain.handle(ch, () => null);
const moves = [];   // window moves the renderer asked for: [dx, dy]
ipcMain.on('win:drag-start', () => { moves.length = 0; });
ipcMain.on('win:drag-move', (_e, dx, dy) => moves.push([dx, dy]));
ipcMain.on('win:drag-end', () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

app.on('window-all-closed', () => {});
app.whenReady().then(run).catch((e) => { console.error(e); app.exit(1); });

async function run() {
  attachments.handleScheme();
  win = new BrowserWindow({
    // Hidden: a visible window loses focus to whatever else is going on on the
    // desktop (Stage Manager shelves it), and keystrokes then go nowhere.
    width: 780, height: 560, show: false, frame: false, paintWhenInitiallyHidden: true,
    webPreferences: { preload: path.join(REPO, 'src', 'preload.cjs'), contextIsolation: true },
  });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.log(`[renderer] ${e.message}`); });
  await win.loadFile(path.join(REPO, 'src', 'renderer', 'index.html'));
  await sleep(500);
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code);
  const rect = (sel) => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect();
    return r && { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), top: r.top, bottom: r.bottom, left: r.left }; })()`);
  // Brings an element into its panel's view: with To Do on the board, rows
  // further down sit below the fold of the 560-high test window.
  const reveal = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: 'nearest' }); 1`);
  async function click(sel, count = 1) {
    await reveal(sel);
    const r = await rect(sel);
    if (!r) throw new Error(`no element for ${sel}`);
    wc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
    for (let i = 1; i <= count; i++) {
      wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: i });
      wc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: i });
    }
    await sleep(250);
  }
  async function key(keyCode, modifiers = []) {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    // Chromium acts on the char event for printable keys and Return.
    if (keyCode.length === 1 || keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(200);
  }
  async function type(text) {
    await wc.insertText(text);
    await sleep(150);
  }
  // A theme variable resolved to the rgb() string getComputedStyle reports.
  const cssColor = (name) => js(`(() => { const p = document.createElement('div'); p.style.color = 'var(${name})';
    document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`);
  const task = (id) => store.list().find((t) => t.id === id);
  const byText = (text) => store.list().find((t) => t.text === text);
  const taskSel = (id) => `.task[data-id="${id}"]`;
  wc.focus();
  await sleep(200);

  // ── Window drag regions ──
  // macOS treats a -webkit-app-region: drag box as window chrome even when it
  // is invisible, and it swallows clicks and hover. A hidden sheet's header
  // once covered the top of the add field and the header buttons this way.
  const dragProblems = () => js(`(() => {
    const region = (el) => getComputedStyle(el).getPropertyValue('-webkit-app-region');
    const hidden = (el) => { for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return true; } return false; };
    const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const name = (el) => el.id ? '#' + el.id : el.className ? '.' + String(el.className).split(' ')[0] : el.tagName;
    const out = [];
    for (const d of document.querySelectorAll('*')) {
      // The property is inherited; only the outermost box of each region counts.
      if (region(d) !== 'drag' || (d.parentElement && region(d.parentElement) === 'drag')) continue;
      const r = d.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (hidden(d)) { out.push('invisible drag region ' + name(d)); continue; }
      for (const c of document.querySelectorAll('button, input, textarea, select')) {
        const cr = c.getBoundingClientRect();
        if (!cr.width || hidden(c) || !overlap(r, cr)) continue;
        // A control under something else (the open sheet) can't be clicked anyway.
        const top = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
        if (!top || !(top === c || c.contains(top))) continue;
        let freed = false;
        for (let e = c; e && e !== d.parentElement; e = e.parentElement) if (region(e) === 'no-drag') freed = true;
        if (!freed) out.push(name(d) + ' covers ' + name(c));
      }
    }
    return out; })()`);
  let dp = await dragProblems();
  check('no drag region is invisible or covers a control', dp.length === 0, dp.join('; '));
  check('the Add and Search buttons and the header buttons are hit directly, edge to edge', await js(`(() => {
    const at = (sel, fy) => { const r = document.querySelector(sel).getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height * fy)?.closest(sel) != null; };
    return ['#add-open', '#search-open'].every((s) => at(s, 0.1) && at(s, 0.9)) &&
      ['#sort-btn', '#settings-btn', '#theme-btn', '#sidebar-btn'].every((s) => at(s, 0.5)); })()`));
  check('the gear is the solid glyph', await js(`document.querySelector('#settings-btn svg').getAttribute('fill')`) === 'currentColor');

  // ── Light / dark switch ──
  const wasDark = await js(`matchMedia('(prefers-color-scheme: dark)').matches`);
  await click('#theme-btn');
  check('the light/dark switch flips the theme and its knob',
    settings.get('theme') === (wasDark ? 'light' : 'dark') &&
    await js(`document.getElementById('theme-btn').getAttribute('aria-checked')`) === String(!wasDark));
  settings.set({ theme: 'system' });
  wc.send('settings', settings.all());

  // ── Moving the window from empty space ──
  // With To Do on it the board fills the window; the side panel's Ongoing
  // page has room to spare below its rows.
  const board = await js(`(() => { const r = document.getElementById('side').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 16) }; })()`);
  check('the spot below the side panel\'s rows is empty space',
    await js(`!document.elementFromPoint(${board.x}, ${board.y}).closest('.row, button, input')`));
  wc.sendInputEvent({ type: 'mouseMove', x: board.x, y: board.y });
  wc.sendInputEvent({ type: 'mouseDown', x: board.x, y: board.y, globalX: 500, globalY: 500, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 6; i++) {
    wc.sendInputEvent({ type: 'mouseMove', x: board.x + i * 5, y: board.y - i * 3, globalX: 500 + i * 5, globalY: 500 - i * 3, button: 'left', modifiers: ['leftButtonDown'] });
    await sleep(20);
  }
  wc.sendInputEvent({ type: 'mouseUp', x: board.x + 30, y: board.y - 18, button: 'left', clickCount: 1 });
  await sleep(200);
  const lastMove = moves[moves.length - 1];
  check('dragging empty space moves the window', !!lastMove && Math.abs(lastMove[0] - 30) <= 2 && Math.abs(lastMove[1] + 18) <= 2,
    JSON.stringify(moves.slice(-2)));

  // ── Add: a button that opens into the field ──
  await click('#add-open');
  await sleep(450);
  check('the Add button opens into a wide field with the caret in it', await js(`(() => {
    const add = document.getElementById('add');
    return add.classList.contains('open') && document.activeElement?.id === 'add-input' &&
      add.getBoundingClientRect().width > 500 && getComputedStyle(document.getElementById('search')).opacity === '0'; })()`));
  await type('Plan the sprint review');
  const typed = await js(`document.getElementById('add-input').value`);
  await key('Enter');
  let t = byText('Plan the sprint review');
  check('Enter adds a task to To Do, the board\'s first section', t?.status === 'todo' && t?.list === 'today' &&
    await js(`document.querySelector('#sections .section')?.dataset.status === 'todo' &&
      !!document.querySelector('#sections .section[data-status="todo"] ${taskSel(t?.id)}')`), `typed "${typed}"`);
  if (!t) throw new Error('cannot continue without the new task');
  const id = t.id;

  // ── Status ──
  await click(`${taskSel(id)} .status-btn`);
  const picker = await js(`[...document.querySelectorAll('.popover .pop-item')].map((b) => b.textContent)`);
  check('the status picker lists 5 statuses, Move to Ongoing and Move to Personal', picker.length === 7 &&
    picker.some((t) => t.includes('Awaiting Approval')) && picker[5].includes('Move to Ongoing') && picker[6].includes('Move to Personal'), picker.join(' | '));
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('In Progress')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  check('picking In Progress fills the row and moves it to its section',
    task(id).status === 'in_progress' &&
    await js(`!!document.querySelector('#sections .section[data-status="in_progress"] ${taskSel(id)}')`) &&
    await js(`getComputedStyle(document.querySelector('${taskSel(id)} .row')).backgroundColor`) !== 'rgba(0, 0, 0, 0)');
  check('row text takes its status\'s ink colour',
    await js(`getComputedStyle(document.querySelector('${taskSel(id)} .text')).color`) === await cssColor('--ink-in-progress'));

  // ── Partial bold ──
  await js(`(() => {
    const el = document.querySelector('${taskSel(id)} .text');
    const n = el.firstChild; const r = document.createRange();
    r.setStart(n, 9); r.setEnd(n, 15);   // "sprint"
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);
  await key('B', ['meta']);
  check('⌘B bolds only the selected word', JSON.stringify(task(id).bold) === '[[9,15]]',
    JSON.stringify(task(id).bold));
  check('bold shows in the row', await js(`document.querySelector('${taskSel(id)} .text b')?.textContent`) === 'sprint');
  await js('getSelection().removeAllRanges()');
  await click(`${taskSel(id)} [data-action="bold"]`);
  check('B with no selection bolds the whole row', JSON.stringify(task(id).bold) === '[[0,22]]', JSON.stringify(task(id).bold));
  await click(`${taskSel(id)} [data-action="bold"]`);
  check('B again un-bolds the whole row', task(id).bold.length === 0);

  // ── Priority: the bookmark ──
  check('the row has no flag button', await js(`document.querySelectorAll('${taskSel(id)} [data-action="priority"]').length`) === 1 &&
    await js(`!!document.querySelector('${taskSel(id)} .bookmark[data-action="priority"]')`));
  await click(`${taskSel(id)} .text`);
  await sleep(250);   // the faint bookmark drops in on hover
  await click(`${taskSel(id)} .bookmark`);
  check('clicking the bookmark opens the priority picker',
    await js(`[...document.querySelectorAll('.popover .pop-item')].map((b) => b.textContent).join()`).then((t) => t.includes('High') && t.includes('Medium')));
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('High')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(350);
  check('High priority hangs a red bookmark from the row\'s top edge', task(id).priority === 'high' && await js(`(() => {
    const b = document.querySelector('${taskSel(id)} .bookmark'), r = b.closest('.row').getBoundingClientRect(), br = b.getBoundingClientRect();
    return b.dataset.priority === 'high' && Math.abs(br.top - r.top) < 1 && br.height >= 18; })()`) &&
    await js(`getComputedStyle(document.querySelector('${taskSel(id)} .bookmark')).backgroundColor`) === await cssColor('--priority-high'));

  check('done rows show no bookmark, even with a priority', await js(`[...document.querySelectorAll('.task[data-status="done"] .bookmark')]
    .every((b) => getComputedStyle(b).display === 'none')`) && store.list().some((t) => t.status === 'done' && t.priority));

  // ── Due dates: the calendar ──
  const addDaysLocal = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
  await click(`${taskSel(id)} .text`);
  check('the hover tools hold a calendar button', await js(`!!document.querySelector('${taskSel(id)} .edit-group [data-action="due"] svg')`));
  await click(`${taskSel(id)} .edit-group [data-action="due"]`);
  check('it opens the calendar on this month, today ringed, week from Sunday', await js(`(() => {
    const c = document.querySelector('.popover.cal'); if (!c) return false;
    const t = c.querySelector('.cal-day.today');
    return c.querySelector('.cal-title').textContent === new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
      && t?.dataset.day === cleardayDebug.state.today
      && [...c.querySelectorAll('.cal-wd')].map((w) => w.textContent).join('') === 'SMTWTFS'
      && [...c.querySelectorAll('.cal-quick button')].map((b) => b.textContent).join('|') === 'Today|Tomorrow|In a week'
      && !c.querySelector('.cal-remove'); })()`));
  await js(`document.querySelectorAll('.cal-quick button')[1].classList.add('e2e')`);
  await click('.cal-quick button.e2e');
  check('Tomorrow sets the next day and closes the calendar', task(id).due === addDaysLocal(1) && !(await js(`!!document.querySelector('.popover.cal')`)), task(id).due);
  // Keyboard: reopen, move across the month's end, pick with Enter.
  await js(`cleardayDebug.openCalendarFor(${JSON.stringify(id)}); 1`);
  check('reopened, it shows the chosen day filled and offers Remove date', await js(`document.querySelector('.cal-day.picked')?.dataset.day`) === task(id).due &&
    await js(`!!document.querySelector('.cal-remove')`));
  await js(`cleardayDebug.calendarGoTo('2026-11-30'); 1`);
  await key('Right');
  check('an arrow key past the 30th moves into December', await js(`document.querySelector('.cal-title').textContent`) === 'December 2026' &&
    await js(`document.querySelector('.cal-day.active')?.dataset.day`) === '2026-12-01');
  await key('Enter');
  check('Enter picks the day under the keys', task(id).due === '2026-12-01', task(id).due);
  await js(`cleardayDebug.openCalendarFor(${JSON.stringify(id)}); 1`);
  const calBox = () => js(`(() => { const r = document.querySelector('.popover.cal').getBoundingClientRect(); return { h: Math.round(r.height), bottom: r.bottom, top: r.top, inner: innerHeight }; })()`);
  const fiveWeeks = await calBox();   // December 2026: five weeks
  await js(`document.querySelector('.cal-next').click(); 1`);
  check('next month from December is January 2027', await js(`document.querySelector('.cal-title').textContent`) === 'January 2027');
  const sixWeeks = await calBox();    // January 2027: six weeks
  check('the calendar keeps its size from month to month, inside the window', sixWeeks.h === fiveWeeks.h && sixWeeks.bottom <= sixWeeks.inner && sixWeeks.top >= 0,
    `${JSON.stringify(fiveWeeks)} → ${JSON.stringify(sixWeeks)}`);
  await click('.cal-remove');
  check('Remove date clears it', task(id).due === null);
  await js(`cleardayDebug.openCalendarFor(${JSON.stringify(id)}); 1`);
  await key('Escape');
  check('Esc closes the calendar', !(await js(`!!document.querySelector('.popover.cal')`)));

  // ── Due dates: the label ──
  const giveDue = async (tid, day) => js(`(async () => { const t = await window.clearday.tasks.update(${JSON.stringify(tid)}, { due: ${JSON.stringify(day)} });
    cleardayDebug.state.tasks.set(t.id, t); cleardayDebug.render(); })()`);
  const label = (tid) => js(`(() => { const b = document.querySelector('${taskSel(tid)} .due'); return b && getComputedStyle(b).display !== 'none' ? [b.textContent, b.dataset.state] : null; })()`);
  check('a task with no date shows no label', await label(id) === null);
  await giveDue(id, addDaysLocal(0));
  check('due today reads Today, in its strong state', JSON.stringify(await label(id)) === '["Today","today"]', JSON.stringify(await label(id)));
  check('the hover calendar button hides once a date is set', await js(`getComputedStyle(document.querySelector('${taskSel(id)} .edit-group [data-action="due"]')).display`) === 'none');
  await giveDue(id, addDaysLocal(-1));
  const dueStyle = () => js(`(() => { const c = getComputedStyle(document.querySelector('${taskSel(id)} .due')); return [c.color, c.backgroundColor, c.opacity].join(' / '); })()`);
  const lateAtOnce = await dueStyle();
  await sleep(250);   // the label eases between its states
  check('a late task reads Yesterday, red on a light pill', JSON.stringify(await label(id)) === '["Yesterday","late"]' &&
    await js(`getComputedStyle(document.querySelector('${taskSel(id)} .due')).color`) === await cssColor('--danger') &&
    await js(`getComputedStyle(document.querySelector('${taskSel(id)} .due')).backgroundColor`) === 'rgb(251, 248, 238)', `at once: ${lateAtOnce}; settled: ${await dueStyle()}`);
  await giveDue(id, addDaysLocal(1));
  await sleep(250);
  check('due tomorrow reads Tomorrow, dimmed', JSON.stringify(await label(id)) === '["Tomorrow","later"]' &&
    Number(await js(`getComputedStyle(document.querySelector('${taskSel(id)} .due')).opacity`)) < 1, await dueStyle());
  // Midnight: shift the clock past it; Tomorrow becomes Today with no reload.
  await js(`(() => { const t = new Date(); const m = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1); window.cleardayClockOffset = m - t + 1000; cleardayDebug.updateDate(); })()`);
  await sleep(100);
  check('at midnight the label moves on by itself', JSON.stringify(await label(id)) === '["Today","today"]');
  await js(`window.cleardayClockOffset = 0; cleardayDebug.updateDate(); 1`);
  await sleep(100);
  await click(`${taskSel(id)} .due`);
  check('clicking the label opens the calendar on its day', await js(`document.querySelector('.popover.cal .cal-day.picked')?.dataset.day`) === task(id).due);
  await key('Escape');
  {
    const doneId = store.list().find((t) => t.status === 'done' && (t.space || 'work') === 'work').id;
    await giveDue(doneId, addDaysLocal(-3));
    check('done tasks show no date label', await js(`(() => { const b = [...document.querySelectorAll('.task[data-status="done"] .due')];
      return b.length > 0 && b.every((x) => getComputedStyle(x).display === 'none'); })()`));
    check('done tasks offer no calendar in their hover tools', await js(`(() => { const b = [...document.querySelectorAll('.task[data-status="done"]:not([data-due]) .edit-group [data-action="due"]')];
      return b.length > 0 && b.every((x) => getComputedStyle(x).display === 'none'); })()`));
    await giveDue(doneId, null);
  }
  await giveDue(id, null);

  // ── Linked tasks: the joined block ──
  const ICON_B = 'M6.2 11.3H4.7a3.3 3.3 0 0 1 0-6.6h1.5M9.8 4.7h1.5a3.3 3.3 0 0 1 0 6.6H9.8M5.4 8h5.2';
  const reload = async () => { wc.send('tasks:changed'); await sleep(450); };
  const LINK = '33333333-3333-4333-8333-333333333333';
  const vega = store.create({ text: 'Vega section', status: 'in_progress' });
  const hub = store.create({ text: 'Hub slide', status: 'in_progress' });
  const dfend = store.create({ text: 'D-Fend slide', status: 'in_progress' });
  store.update(vega.id, { link: LINK });
  store.update(dfend.id, { link: LINK });
  await reload();
  check('linked tasks sit together, the second right under the first', await js(`document.querySelector('${taskSel(vega.id)}')?.nextElementSibling === document.querySelector('${taskSel(dfend.id)}')`));
  await sleep(200);   // the corners ease into place
  const joined = await js(`(() => {
    const a = document.querySelector('${taskSel(vega.id)}'), b = document.querySelector('${taskSel(dfend.id)}');
    return { ra: getComputedStyle(a.querySelector('.row')).borderRadius, rb: getComputedStyle(b.querySelector('.row')).borderRadius,
      gap: b.getBoundingClientRect().top - a.getBoundingClientRect().bottom }; })()`);
  check('a joined block: square inner corners, round outer ones, 2px apart',
    joined.ra === '20px 20px 0px 0px' && joined.rb === '0px 0px 20px 20px' && Math.abs(joined.gap - 2) <= 0.5, JSON.stringify(joined));
  check('the hover tools hold the link button, after the calendar', await js(`(() => {
    const g = document.querySelector('${taskSel(hub.id)} .edit-group');
    return [...g.children].map((b) => b.dataset.action).join(',') === 'bold,delete,due,link'
      && g.querySelector('[data-action="link"] svg path')?.getAttribute('d') === ${JSON.stringify(ICON_B)}; })()`));
  {
    await reveal(`${taskSel(vega.id)} .row`);
    const r = await rect(`${taskSel(vega.id)} .text`);
    wc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
    await sleep(150);
    const lit = await js(`['${vega.id}', '${dfend.id}', '${hub.id}'].map((i) => document.querySelector('.task[data-id="' + i + '"]').classList.contains('link-lit'))`);
    wc.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 });
    await sleep(150);
    const after = await js(`document.querySelectorAll('.task.link-lit').length`);
    check('pointing at one linked task lights the whole block', JSON.stringify(lit) === '[true,true,false]' && after === 0, `${JSON.stringify(lit)}, after: ${after}`);
  }
  store.remove(dfend.id);
  await reload();
  check('a lone task with a stale link shows unlinked', await js(`(() => { const a = document.querySelector('${taskSel(vega.id)}'); return !!a && !a.dataset.linkPos && !a.dataset.link; })()`));
  store.restore(dfend.id);
  await reload();
  for (const t of [vega, hub, dfend]) store.remove(t.id);
  await reload();

  // ── Linked tasks: picking ──
  {
    const P = (text, o = {}) => store.create({ text, status: 'in_progress', ...o });
    const vega = P('Vega section'), hub = P('Hub slide'), dfend = P('D-Fend slide', { status: 'on_hold' }), vision = P('Vision slide');
    const andromeda = P('Andromeda deck', { list: 'ongoing' }), brand = P('Brand refresh', { list: 'ongoing' });
    await reload();
    const linking = () => js(`document.getElementById('pane').classList.contains('linking')`);
    const shown = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; })()`);
    const hint = () => js(`document.querySelector('#board-tools .link-hint')?.textContent`);
    const goLabel = () => js(`document.querySelector('#board-tools .link-go .tool-label')?.textContent`);
    // A toast stays while the pointer rests on it, and in this short window it
    // can sit over the rows being clicked: clear them first.
    const clearToasts = () => js(`document.querySelectorAll('.toast').forEach((t) => t.remove()); 1`);
    const startFrom = async (tid) => { await clearToasts(); await click(`${taskSel(tid)} .text`); await click(`${taskSel(tid)} .edit-group [data-action="link"]`); };
    const unlinkAll = async (...ids) => { for (const i of ids) store.update(i, { link: null }); await reload(); };

    await startFrom(vega.id);
    const box = await js(`(() => {
      const ants = [...document.querySelectorAll('svg.link-ants rect')];
      if (ants.length !== 1) return { n: ants.length };
      const a = ants[0].getBoundingClientRect(), r = document.querySelector('${taskSel(vega.id)} .row').getBoundingClientRect();
      return { n: 1, d: [r.left - a.left, r.top - a.top, a.right - r.right, a.bottom - r.bottom].map((x) => Math.round(x * 10) / 10) }; })()`);
    const pickOk = await js(`(() => {
      const origin = document.querySelector('${taskSel(vega.id)} .pick');
      const others = [...document.querySelectorAll('#sections .task')].filter((t) => t.dataset.id !== '${vega.id}');
      return getComputedStyle(origin).display !== 'none' && origin.querySelector('svg path')?.getAttribute('d') === ${JSON.stringify(ICON_B)}
        && others.length > 3 && others.every((t) => getComputedStyle(t.querySelector('.pick')).display !== 'none')
        && document.querySelector('${taskSel(andromeda.id)} .row').classList.contains('unpickable'); })()`);
    check('the link button starts picking: dashed outline, link sign, tick circles', await linking() && box.n === 1 && box.d.every((x) => x >= 3 && x <= 5) && pickOk,
      `${JSON.stringify(box)}, picks: ${pickOk}`);
    check('the tools read "Up to 3 more", Link disabled, and Cancel', await hint() === 'Up to 3 more' &&
      await js(`document.querySelector('#board-tools .link-go').disabled`) && await shown('#board-tools .link-cancel') &&
      !(await shown('#fold-all-btn')) && !(await shown('#select-btn')), `${await hint()}`);
    await click(`${taskSel(dfend.id)} .row`);
    check('ticking D-Fend counts it: "Up to 2 more", "Link 2"', await hint() === 'Up to 2 more' && await goLabel() === 'Link 2' &&
      await js(`document.querySelector('${taskSel(dfend.id)} .row').classList.contains('picked')`), `${await hint()} / ${await goLabel()}`);
    const dfendOrder = task(dfend.id).order;
    await click('#board-tools .link-go');
    await sleep(300);
    check('Link joins them: one id, D-Fend under Vega, Vega\'s status', !(await linking()) && !!task(vega.id).link && task(dfend.id).link === task(vega.id).link &&
      task(dfend.id).status === 'in_progress' &&
      await js(`document.querySelector('${taskSel(vega.id)}').nextElementSibling === document.querySelector('${taskSel(dfend.id)}')`) &&
      await js(`[...document.querySelectorAll('.toast span')].some((s) => s.textContent === '2 tasks linked')`), JSON.stringify([task(vega.id).link, task(dfend.id).link, task(dfend.id).status]));
    await key('z', ['meta']);
    await sleep(400);
    check('⌘Z undoes the link and D-Fend\'s status', task(vega.id).link === null && task(dfend.id).link === null &&
      task(dfend.id).status === 'on_hold' && task(dfend.id).order === dfendOrder, JSON.stringify(task(dfend.id)));

    await startFrom(vega.id);
    await click(`${taskSel(hub.id)} .row`);
    await key('Escape');
    check('Esc stops picking and links nothing', !(await linking()) && task(vega.id).link === null && task(hub.id).link === null);

    await startFrom(vega.id);
    await click(`${taskSel(hub.id)} .row`);
    await key('Enter');
    await sleep(300);
    check('Enter links once a task is ticked', !(await linking()) && !!task(vega.id).link && task(hub.id).link === task(vega.id).link);
    await unlinkAll(vega.id, hub.id);

    await startFrom(vega.id);
    for (const t of [hub, dfend, vision]) await click(`${taskSel(t.id)} .row`);
    check('four at most: the other circles fade and the hint says "Four at most"', await hint() === 'Four at most' && await goLabel() === 'Link 4' &&
      await js(`document.querySelector('${taskSel(id)} .row').classList.contains('unpickable')`), `${await hint()} / ${await goLabel()}`);
    await key('Escape');

    await startFrom(vega.id);
    await click('.space-opt[data-space="personal"]');
    check('switching to Personal stops picking', !(await linking()) && await js(`cleardayDebug.state.linking === null`));
    await click('.space-opt[data-space="work"]');
    await sleep(300);

    await startFrom(vega.id);
    await click(`${taskSel(hub.id)} .row`);
    await click(`${taskSel(dfend.id)} .row`);
    store.remove(hub.id);
    await reload();
    const afterOne = [await linking(), await hint(), await goLabel()];
    store.remove(vega.id);
    await reload();
    check('a task deleted while picking drops out; deleting the first one stops picking',
      JSON.stringify(afterOne) === '[true,"Up to 2 more","Link 2"]' && !(await linking()), JSON.stringify(afterOne));
    store.restore(hub.id);
    store.restore(vega.id);
    await reload();

    await startFrom(vega.id);
    await click(`${taskSel(dfend.id)} .row`);
    await key('Enter');
    await sleep(300);
    const linkId = task(vega.id).link;
    store.remove(dfend.id);
    await reload();
    await key('z', ['meta']);
    await sleep(400);
    check('undo of a link skips a task deleted since', !!linkId && task(vega.id).link === null && !task(dfend.id), JSON.stringify(task(vega.id)));
    store.restore(dfend.id);
    await unlinkAll(dfend.id);

    await click('.side-tab[data-tab="ongoing"]');
    await startFrom(andromeda.id);
    check('the Ongoing tab\'s Link button is filled with the accent', await js(`getComputedStyle(document.querySelector('.side-page[data-page="ongoing"] .link-go')).backgroundColor`) === await cssColor('--accent'),
      await js(`getComputedStyle(document.querySelector('.side-page[data-page="ongoing"] .link-go')).backgroundColor`));
    check('linking in Ongoing puts the tools at the top of the Ongoing tab', await linking() &&
      await shown('.side-page[data-page="ongoing"] .link-tools') && !(await shown('#board-tools .link-go')) &&
      await js(`document.querySelector('.side-page[data-page="ongoing"] .link-tools .link-hint').textContent`) === 'Up to 3 more' &&
      await js(`document.querySelector('${taskSel(vega.id)} .row').classList.contains('unpickable')`));
    await click('.side-tab[data-tab="done"]');
    check('switching the side tab stops picking', !(await linking()) && await js(`cleardayDebug.state.linking === null`));
    await click('.side-tab[data-tab="ongoing"]');
    await startFrom(andromeda.id);
    await click('#select-btn');
    check('opening Select stops picking', !(await linking()) && await js(`document.getElementById('pane').classList.contains('selecting')`));
    await key('Escape');

    win.setSize(480, 560);
    await sleep(600);
    await click('.edge-tab[data-tab="ongoing"]');
    await sleep(300);
    await js(`cleardayDebug.startLinking(${JSON.stringify(andromeda.id)}); 1`);
    await sleep(200);
    await click(`${taskSel(brand.id)} .row`);
    const drawerOpen = await js(`document.getElementById('pane').classList.contains('drawer-open')`);
    const brandPicked = await js(`document.querySelector('${taskSel(brand.id)} .row').classList.contains('picked')`);
    await click('.side-page[data-page="ongoing"] .link-go');
    await sleep(300);
    check('in the narrow window the Ongoing drawer stays open while picking', drawerOpen && brandPicked &&
      !!task(andromeda.id).link && task(brand.id).link === task(andromeda.id).link, JSON.stringify([drawerOpen, brandPicked]));
    await key('Escape');
    win.setSize(780, 560);
    await sleep(600);
    for (const t of [vega, hub, dfend, vision, andromeda, brand]) store.remove(t.id);
    await reload();
    wc.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 });
    await clearToasts();
  }

  // ── Linked tasks: the link menu, and the narrow ⋯ menu ──
  {
    const P = (text, o = {}) => store.create({ text, status: 'in_progress', ...o });
    const tri = ['Tri A', 'Tri B', 'Tri C'].map((t) => P(t));
    const pair = ['Pair D', 'Pair E'].map((t) => P(t, { status: 'awaiting_approval' }));
    const four = ['Four F', 'Four G', 'Four H', 'Four I'].map((t) => P(t, { status: 'on_hold' }));
    const loner = P('Loner');
    const L3 = '44444444-4444-4444-8444-444444444444', L2 = '55555555-5555-4555-8555-555555555555', L4 = '66666666-6666-4666-8666-666666666666';
    tri.forEach((t) => store.update(t.id, { link: L3 }));
    pair.forEach((t) => store.update(t.id, { link: L2 }));
    four.forEach((t) => store.update(t.id, { link: L4 }));
    await reload();
    await js(`document.querySelectorAll('.toast').forEach((t) => t.remove()); 1`);
    const items = () => js(`[...document.querySelectorAll('.popover .pop-item')].map((b) => b.textContent)`);
    const openLinkMenu = async (tid) => { await click(`${taskSel(tid)} .text`); await click(`${taskSel(tid)} .edit-group [data-action="link"]`); };
    const pickItem = async (label) => {
      await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent === ${JSON.stringify(label)})?.classList.add('e2e'); 1`);
      await click('.popover .pop-item.e2e');
      await sleep(300);
    };

    await openLinkMenu(tri[0].id);
    const triItems = await items();
    check('on a linked task the link button opens Add tasks…, Unlink this task, Unlink all',
      JSON.stringify(triItems) === JSON.stringify(['Add tasks…', 'Unlink this task', 'Unlink all']), JSON.stringify(triItems));
    await key('Escape');
    await openLinkMenu(pair[0].id);
    await pickItem('Add tasks…');
    check('Add tasks… goes back to picking with the link outlined', await js(`document.getElementById('pane').classList.contains('linking')`) &&
      await js(`${JSON.stringify(pair.map((t) => t.id))}.every((i) => document.querySelector('.task[data-id="' + i + '"] .row').classList.contains('link-member'))`) &&
      await js(`document.querySelector('#board-tools .link-hint').textContent`) === 'Up to 2 more' &&
      await js(`document.querySelectorAll('svg.link-ants rect').length`) === 1);
    await key('Escape');

    await openLinkMenu(tri[0].id);
    await pickItem('Unlink this task');
    const triAfter = tri.map((t) => task(t.id).link);
    await openLinkMenu(pair[0].id);
    await pickItem('Unlink this task');
    check('Unlink this task takes it out; with one left, the link ends',
      JSON.stringify(triAfter) === JSON.stringify([null, L3, L3]) && pair.every((t) => task(t.id).link === null), JSON.stringify(triAfter));

    await openLinkMenu(four[1].id);
    const fourItems = await items();
    check('no Add tasks… once four are linked', JSON.stringify(fourItems) === JSON.stringify(['Unlink this task', 'Unlink all']), JSON.stringify(fourItems));
    await pickItem('Unlink all');
    check('Unlink all ends the link; statuses and places stay',
      four.every((t) => task(t.id).link === null && task(t.id).status === 'on_hold' && task(t.id).list === 'today'));

    win.setSize(480, 560);
    await sleep(600);
    await click(`${taskSel(loner.id)} .text`);
    await click(`${taskSel(loner.id)} .ctl.more`);
    const lonerItems = await items();
    await key('Escape');
    await click(`${taskSel(tri[1].id)} .text`);
    await click(`${taskSel(tri[1].id)} .ctl.more`);
    const linkedItems = await items();
    await key('Escape');
    check('the narrow ⋯ menu offers Link tasks…, and on a linked task the three link items',
      lonerItems.includes('Link tasks…') && ['Add tasks…', 'Unlink this task', 'Unlink all'].every((x) => linkedItems.includes(x)) && !linkedItems.includes('Link tasks…'),
      `${JSON.stringify(lonerItems)} / ${JSON.stringify(linkedItems)}`);
    win.setSize(780, 560);
    await sleep(600);
    for (const t of [...tri, ...pair, ...four, loner]) store.remove(t.id);
    await reload();
  }

  // ── Linked tasks move as one ──
  {
    const P = (text, o = {}) => store.create({ text, status: 'in_progress', ...o });
    const vega = P('Vega section'), dfend = P('D-Fend slide');
    const p1 = P('Pair one', { status: 'on_hold' }), p2 = P('Pair two', { status: 'on_hold' });
    const LV = '77777777-7777-4777-8777-777777777777', LP = '88888888-8888-4888-8888-888888888888';
    store.update(vega.id, { link: LV }); store.update(dfend.id, { link: LV });
    store.update(p1.id, { link: LP }); store.update(p2.id, { link: LP });
    await reload();
    const clearToasts = () => js(`document.querySelectorAll('.toast').forEach((t) => t.remove()); 1`);
    await clearToasts();
    const pickItem = async (label) => {
      await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.classList.add('e2e'); 1`);
      await click('.popover .pop-item.e2e');
      await sleep(400);
    };
    const toastSays = (text) => js(`[...document.querySelectorAll('.toast span')].some((s) => s.textContent === ${JSON.stringify(text)})`);
    const joined = (a, b) => js(`(() => { const x = document.querySelector('${taskSel(a)}'), y = document.querySelector('${taskSel(b)}');
      return !!x && !!y && x.nextElementSibling === y && !!x.dataset.linkPos && !!y.dataset.linkPos; })()`);

    await click(`${taskSel(vega.id)} .status-btn`);
    await pickItem('Done');
    const bothDone = task(vega.id).status === 'done' && task(dfend.id).status === 'done' && task(vega.id).doneAt === task(dfend.id).doneAt;
    const inDone = await js(`['${vega.id}', '${dfend.id}'].every((i) => document.querySelector('.side-page[data-page="done"] .task[data-id="' + i + '"]'))`) && await joined(vega.id, dfend.id);
    await click('.side-tab[data-tab="done"]');
    await click(`${taskSel(dfend.id)} .status-btn`);
    await pickItem('To Do');
    check('changing one linked task\'s status changes both, through Done and back', bothDone && inDone &&
      task(vega.id).status === 'todo' && task(dfend.id).status === 'todo' && await joined(vega.id, dfend.id), JSON.stringify([bothDone, inDone, task(vega.id).status, task(dfend.id).status]));
    await click('.side-tab[data-tab="ongoing"]');

    await clearToasts();
    await click(`${taskSel(vega.id)} .status-btn`);
    await pickItem('Move to Ongoing');
    check('Move to Ongoing moves the whole link, and says how many', task(vega.id).list === 'ongoing' && task(dfend.id).list === 'ongoing' &&
      await toastSays('Moved 2 tasks to Ongoing') && await js(`!!document.querySelector('.side-page[data-page="ongoing"] ${taskSel(dfend.id)}')`));
    await clearToasts();
    await click(`${taskSel(dfend.id)} .status-btn`);
    await pickItem('Move to To Do');
    await click(`${taskSel(vega.id)} .status-btn`);
    await pickItem('Move to Personal');
    check('Move to Personal moves the whole link', task(vega.id).list === 'today' && task(dfend.id).list === 'today' &&
      task(vega.id).space === 'personal' && task(dfend.id).space === 'personal' && await toastSays('Moved 2 tasks to Personal') &&
      !(await js(`!!document.querySelector('${taskSel(vega.id)}')?.isConnected`)));
    store.update(vega.id, { space: 'work', status: 'in_progress' });
    await reload();
    await clearToasts();

    // Dragging: tall enough to show In Progress and On Hold at once.
    win.setSize(780, 900);
    await sleep(400);
    await js(`document.getElementById('board').scrollTop = 0; 1`);
    const dragTo = async (dragId, targetSel, dyTarget = 0) => {
      const g = await rect(`${taskSel(dragId)} .grip`);
      wc.sendInputEvent({ type: 'mouseMove', x: g.x, y: g.y });
      wc.sendInputEvent({ type: 'mouseDown', x: g.x, y: g.y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseMove', x: g.x - 10, y: g.y + 10, button: 'left', modifiers: ['leftButtonDown'] });
      await sleep(50);
      const at = async () => { const r = await js(`(() => { const b = document.querySelector(${JSON.stringify(targetSel)})?.getBoundingClientRect(); return b && { x: Math.round(b.x + b.width / 2), top: b.top, h: b.height }; })()`); return { x: r.x, y: Math.round(r.top + (dyTarget ? dyTarget : r.h / 2)) }; };
      let target = await at();
      let px = g.x - 10, py = g.y + 10;
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        if (i === steps / 2 || i === steps - 2) target = await at();
        px = Math.round(px + (target.x - px) / (steps - i + 1));
        py = Math.round(py + (target.y - py) / (steps - i + 1));
        wc.sendInputEvent({ type: 'mouseMove', x: px, y: py, button: 'left', modifiers: ['leftButtonDown'] });
        await sleep(20);
      }
      wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
      await sleep(600);
    };
    const onHold = () => js(`[...document.querySelectorAll('#sections .section[data-status="on_hold"] .task')].map((e) => e.dataset.id)`);
    const loneHold = P('Hold alone', { status: 'on_hold' });
    await reload();
    await dragTo(dfend.id, `${taskSel(loneHold.id)} .row`);
    const holdIds = await onHold();
    check('dragging one drags the block, and a new section sets both statuses', task(vega.id).status === 'on_hold' && task(dfend.id).status === 'on_hold' &&
      holdIds.indexOf(dfend.id) === holdIds.indexOf(vega.id) + 1 && await joined(vega.id, dfend.id), `${task(vega.id).status} ${task(dfend.id).status}`);
    await dragTo(vega.id, `${taskSel(p2.id)} .row`, 6);
    const holdAfter = await onHold();
    const i1 = holdAfter.indexOf(p1.id);
    check('a block dropped inside another block lands after it', i1 >= 0 && holdAfter.slice(i1, i1 + 4).join() === [p1.id, p2.id, vega.id, dfend.id].join() &&
      await joined(p1.id, p2.id) && await joined(vega.id, dfend.id), JSON.stringify(holdAfter.map((x) => task(x)?.text)));
    await dragTo(dfend.id, `${taskSel(p1.id)} .row`, 6);
    const holdUp = await onHold();
    check('dragging the second task up moves the block, in its own order', holdUp.indexOf(dfend.id) === holdUp.indexOf(vega.id) + 1 &&
      holdUp.indexOf(dfend.id) < holdUp.indexOf(p1.id) && await joined(vega.id, dfend.id), JSON.stringify(holdUp.map((x) => task(x)?.text)));
    {
      // Onto the Done list between done tasks whose orders run 9 then 3: the
      // block is finished and keeps its own order.
      const t3 = store.create({ text: 'Done three', status: 'done' });
      const t9 = store.create({ text: 'Done nine', status: 'done' });
      store.update(t3.id, { order: 3 });
      store.update(t9.id, { order: 9 });
      await reload();
      await click('.side-tab[data-tab="done"]');
      const orders = [task(vega.id).order, task(dfend.id).order];
      await dragTo(vega.id, `${taskSel(t3.id)} .row`, 6);
      check('a block dropped onto Done is finished and keeps its order', task(vega.id).status === 'done' && task(dfend.id).status === 'done' &&
        JSON.stringify([task(vega.id).order, task(dfend.id).order]) === JSON.stringify(orders) && await joined(vega.id, dfend.id),
        JSON.stringify([orders, task(vega.id).order, task(dfend.id).order, task(vega.id).status]));
      store.update(vega.id, { status: 'on_hold' });
      for (const t of [t3, t9]) store.remove(t.id);
      await reload();
      await click('.side-tab[data-tab="ongoing"]');
    }
    win.setSize(780, 560);
    await sleep(400);

    await clearToasts();
    await click(`${taskSel(vega.id)} .text`);
    await key('Backspace', ['meta']);
    await sleep(400);
    const loneShows = await js(`(() => { const d = document.querySelector('${taskSel(dfend.id)}'); return !!d && !d.dataset.linkPos; })()`);
    await key('z', ['meta']);
    await sleep(500);
    check('deleting one leaves a pair unlinked; Undo rejoins it', loneShows && !!task(vega.id) && await joined(vega.id, dfend.id));

    await clearToasts();
    await click(`${taskSel(vega.id)} .text`);
    await key('Backspace', ['meta']);
    await sleep(400);
    await click(`${taskSel(dfend.id)} .status-btn`);
    await pickItem('Done');
    await key('z', ['meta']);
    await sleep(500);
    check('Undo brings a deleted task back to its link\'s new status, and says where', task(vega.id)?.status === 'done' && task(vega.id).link === LV &&
      await toastSays('Brought back to Done'), JSON.stringify(task(vega.id)));
    for (const t of [vega, dfend, p1, p2, loneHold]) store.remove(t.id);
    await reload();
    wc.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 });
    await clearToasts();
  }

  // ── Edit (double-click), Esc cancels, Enter saves ──
  check('the row has no pencil: double-click edits', await js(`!document.querySelector('${taskSel(id)} [data-action="edit"]')`));
  await click(`${taskSel(id)} .text`, 2);
  check('double-click makes the text editable', await js(`document.querySelector('${taskSel(id)} .text').isContentEditable`));
  await type(' XYZ');
  await key('Escape');
  check('Esc cancels the edit', task(id).text === 'Plan the sprint review' &&
    await js(`document.querySelector('${taskSel(id)} .text').textContent`) === 'Plan the sprint review');
  await click(`${taskSel(id)} .text`, 2);
  await type(' today');
  await key('Enter');
  check('double-click edits, Enter saves', task(id).text === 'Plan the sprint review today', task(id).text);

  // ── Notes ──
  await click(`${taskSel(id)} [data-action="notes"]`);
  check('≡ opens notes under the row', await js(`(() => {
    const row = document.querySelector('${taskSel(id)} .row').getBoundingClientRect();
    const n = document.querySelector('${taskSel(id)} .notes')?.getBoundingClientRect();
    return !!n && n.top >= row.bottom - 1; })()`));
  await type('Bring the burndown chart');
  await sleep(700);
  check('notes save automatically', task(id).notes === 'Bring the burndown chart');
  check('the notes card has the row\'s radius and the row keeps its own', await js(`(() => {
    const n = getComputedStyle(document.querySelector('${taskSel(id)} .notes')), r = getComputedStyle(document.querySelector('${taskSel(id)} .row'));
    return n.borderTopLeftRadius === r.borderTopLeftRadius && r.borderBottomLeftRadius === r.borderTopLeftRadius && n.boxShadow === 'none'; })()`));
  // Formatting from the side menu, and bullets that carry on with Enter.
  await js(`(() => { const ed = document.querySelector('${taskSel(id)} .notes-editor');
    const t = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT).nextNode();
    const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 5);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()`);
  await click(`${taskSel(id)} .nt-bold`);
  await click(`${taskSel(id)} .nt-under`);
  await sleep(600);
  check('the notes menu bolds and underlines the selected word', /<b>/.test(task(id).notesHtml) && /<u>/.test(task(id).notesHtml),
    task(id).notesHtml);
  await js(`(() => { const ed = document.querySelector('${taskSel(id)} .notes-editor'); ed.focus();
    const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()`);
  await key('Enter');
  await type('- ');
  await type('first');
  await key('Enter');
  await type('second');
  await sleep(600);
  check('"- " starts a bullet point, and Enter makes the next one', task(id).notes.includes('- first\n- second') &&
    await js(`document.querySelectorAll('${taskSel(id)} .notes-editor li').length`) === 2, JSON.stringify(task(id).notes) + ' ' + await js(`document.querySelector('${taskSel(id)} .notes-editor').innerHTML`));
  await key('Enter');
  await key('Backspace');
  await type('after');
  await sleep(600);
  check('Backspace on an empty bullet removes it', /second\n(?!- )after/.test(task(id).notes), JSON.stringify(task(id).notes));
  await click(`${taskSel(id)} .nt-toggle`);
  await sleep(450);
  check('the menu folds to its arrow, and stays folded', settings.get('notesTools') === 'min' &&
    await js(`document.querySelector('${taskSel(id)} .nt-list').getBoundingClientRect().height < 1`));
  await click(`${taskSel(id)} .nt-toggle`);
  await sleep(300);
  await key('Escape');
  check('Esc does not close notes', await js(`!!document.querySelector('${taskSel(id)} .notes')`));
  check('notes have no X button', await js(`![...document.querySelectorAll('${taskSel(id)} .notes button')].some((b) => /close/i.test(b.title + b.getAttribute('aria-label')))`));
  await wc.executeJavaScript('0');
  win.webContents.send('notes:dir', { id, dir: 'rtl' });
  await sleep(300);
  check('Writing Direction sets the note right-to-left', task(id).notesDir === 'rtl' &&
    await js(`document.querySelector('${taskSel(id)} .notes-editor').dir`) === 'rtl');
  await reveal(`${taskSel(id)} .notes-resize`);
  const grip = await rect(`${taskSel(id)} .notes-resize`);
  wc.sendInputEvent({ type: 'mouseMove', x: grip.x, y: grip.y });
  wc.sendInputEvent({ type: 'mouseDown', x: grip.x, y: grip.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) { wc.sendInputEvent({ type: 'mouseMove', x: grip.x, y: grip.y + i * 8, button: 'left', modifiers: ['leftButtonDown'] }); await sleep(16); }
  wc.sendInputEvent({ type: 'mouseUp', x: grip.x, y: grip.y + 64, button: 'left', clickCount: 1 });
  await sleep(300);
  check('dragging the bottom edge resizes notes', task(id).notesHeight >= 160 + 50, `height ${task(id).notesHeight}`);
  await click(`${taskSel(id)} [data-action="notes"]`);
  check('≡ again closes notes; ≡ shows a notes dot',
    await js(`!document.querySelector('${taskSel(id)} .notes') && document.querySelector('${taskSel(id)} .notes-btn').classList.contains('has-notes')`));
  const other = await js(`[...document.querySelectorAll('#sections .task')].map((e) => e.dataset.id).find((x) => x !== '${id}')`);
  await click(`${taskSel(id)} [data-action="notes"]`);
  await click(`${taskSel(other)} [data-action="notes"]`);
  await sleep(200);
  check('opening another note closes the first', await js(`document.querySelectorAll('.notes').length`) === 1 &&
    await js(`!!document.querySelector('${taskSel(other)} .notes')`));
  await click('#add');   // the form's padding: empty space
  await sleep(200);
  check('a click outside the note closes it', await js(`document.querySelectorAll('.notes').length`) === 0);

  // ── Attachments and links in notes ──
  {
    const fl = byText('Book flights for ADIPEC');
    await click(`${taskSel(fl.id)} [data-action="notes"]`);
    const ed = `${taskSel(fl.id)} .notes-editor`;
    const caretEnd = () => js(`(() => { const ed = document.querySelector('${ed}'); ed.focus();
      const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()`);
    check('Attach and Link sit beside the note\'s label', await js(`(() => {
      const head = document.querySelector('${taskSel(fl.id)} .notes-head');
      return !!head.querySelector('.nt-attach') && !!head.querySelector('.nt-link'); })()`));
    // A screenshot pasted from the clipboard: a PNG with no file behind it.
    await caretEnd();
    await js(`(() => {
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEIGBkZGBgYAAAeBAIBnXIrMQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
      document.querySelector('${ed}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return 1; })()`);
    await sleep(900);
    const imgFile = [...(task(fl.id).notesHtml.matchAll(/clearday-file:\/\/att\/([0-9a-f-]+\.png)/g))].map((m) => m[1])[0];
    check('a pasted image is copied in and shows inline in the note', !!imgFile &&
      fs.existsSync(path.join(TMP, 'attachments', imgFile)) && task(fl.id).notes.includes('[image: Pasted image.png]') &&
      await js(`(() => { const i = document.querySelector('${ed} img'); return !!i && i.complete && i.naturalWidth === 2; })()`),
      task(fl.id).notesHtml);
    // A document dropped onto the note becomes a file chip.
    await js(`(() => {
      const dt = new DataTransfer(); dt.items.add(new File(['%PDF-1.4 brief'], 'brief.pdf', { type: 'application/pdf' }));
      const n = document.querySelector('${taskSel(fl.id)} .notes'), r = n.getBoundingClientRect();
      n.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.bottom - 30 }));
      return 1; })()`);
    await sleep(900);
    check('a dropped document becomes a file chip, its name in the plain notes', task(fl.id).notes.includes('[file: brief.pdf]') &&
      /<span class="att" contenteditable="false" data-att="[0-9a-f-]+\.pdf" data-name="brief\.pdf">brief\.pdf<\/span>/.test(task(fl.id).notesHtml) &&
      await js(`!!document.querySelector('${ed} .att[data-name="brief.pdf"]')`), task(fl.id).notesHtml);
    await click(`${ed} .att`);
    await click(`${ed} img`);
    check('clicking the chip or the image opens its copy', opened.some(([k, f]) => k === 'file' && /\.pdf$/.test(f)) &&
      opened.some(([k, f]) => k === 'file' && f === imgFile), JSON.stringify(opened));
    // A web address typed into the note becomes a link at the space.
    await caretEnd();
    await type(' see https://example.com/brief');
    await key(' ');
    await type('next');
    await sleep(700);
    check('a typed web address becomes a link when followed by a space', /<a href="https:\/\/example\.com\/brief">https:\/\/example\.com\/brief<\/a>/.test(task(fl.id).notesHtml) &&
      /brief next/.test(task(fl.id).notes) && !/<a [^>]*>[^<]*next/.test(task(fl.id).notesHtml), task(fl.id).notesHtml);
    await click(`${ed} a`);
    check('clicking a link opens it in the browser', opened.some(([k, u]) => k === 'link' && u === 'https://example.com/brief'));
    // ⌘K links the selected word.
    await caretEnd();
    await key('Enter');
    await type('the docs');
    await js(`(() => { const ed = document.querySelector('${ed}'); const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
      let t, n; while ((n = w.nextNode())) if (n.textContent.includes('the docs')) t = n;
      const i = t.textContent.indexOf('docs'); const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 4);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()`);
    await key('k', ['meta']);
    await sleep(700);   // the note saves meanwhile; the selection must survive it
    check('⌘K opens a link field, focused', await js(`document.activeElement?.classList.contains('pop-field')`));
    await type('clearday.app/help');
    await key('Enter');
    await sleep(700);
    check('Enter links the selected words', /<a href="https:\/\/clearday\.app\/help">docs<\/a>/.test(task(fl.id).notesHtml) &&
      task(fl.id).notes.includes('the docs (https://clearday.app/help)'), task(fl.id).notesHtml);
    await click('#add');
    await sleep(200);
    // Claude rewriting the notes as plain text keeps the attachments.
    store.update(fl.id, { notes: 'Dates confirmed: 4–7 Nov' });
    check('plain notes from Claude keep the note\'s attachments', task(fl.id).notesHtml.includes(imgFile) &&
      task(fl.id).notesHtml.includes('brief.pdf') && task(fl.id).notes.startsWith('Dates confirmed'));
    // The sweep clears files no note refers to, once they are a day old.
    const orphan = path.join(TMP, 'attachments', '00000000-0000-4000-8000-000000000000.txt');
    fs.writeFileSync(orphan, 'old');
    fs.utimesSync(orphan, new Date(Date.now() - 2 * 86400000), new Date(Date.now() - 2 * 86400000));
    const fresh = path.join(TMP, 'attachments', '00000000-0000-4000-8000-000000000001.txt');
    fs.writeFileSync(fresh, 'new');
    attachments.sweep(store.everything());
    check('the sweep deletes day-old files no note uses, and keeps the rest', !fs.existsSync(orphan) && fs.existsSync(fresh) &&
      fs.existsSync(path.join(TMP, 'attachments', imgFile)));
    // Only the board's own files load: a note can't pull in anything else.
    check('a note\'s cleaner drops outside images and javascript: links', await js(`(async () => {
      const { cleanHtml } = await import('./notes.js');
      const out = cleanHtml('<img src="https://evil.example/x.png"><a href="javascript:alert(1)">x</a><img src="clearday-file://att/../../etc/passwd">');
      return out === 'x'; })()`));
  }

  // ── Delete and undo ──
  await click(`${taskSel(id)} .text`);
  await js('getSelection().removeAllRanges(); document.activeElement.blur()');
  await key('Backspace', ['meta']);
  await sleep(400);
  check('⌘⌫ deletes the selected task', !task(id) && await js(`!document.querySelector('${taskSel(id)}')`));
  check('an undo toast appears', await js(`!!document.querySelector('.toast button')`));
  await click('.toast button');
  await sleep(300);
  check('Undo restores it', !!task(id) && await js(`!!document.querySelector('${taskSel(id)}')`));

  // ── Drag and drop ──
  const ip = () => js(`[...document.querySelectorAll('#sections .section[data-status="in_progress"] .task')].map((e) => e.dataset.id)`);
  const before = await ip();
  const first = before[0];
  const g = await rect(`${taskSel(first)} .grip`);
  const last = await rect(`${taskSel(before[before.length - 1])}`);
  wc.sendInputEvent({ type: 'mouseMove', x: g.x, y: g.y });
  wc.sendInputEvent({ type: 'mouseDown', x: g.x, y: g.y, button: 'left', clickCount: 1 });
  const steps = 14;
  for (let i = 1; i <= steps; i++) {
    wc.sendInputEvent({ type: 'mouseMove', x: g.x, y: Math.round(g.y + (last.bottom + 4 - g.y) * i / steps), button: 'left', modifiers: ['leftButtonDown'] });
    await sleep(20);
  }
  wc.sendInputEvent({ type: 'mouseUp', x: g.x, y: Math.round(last.bottom + 4), button: 'left', clickCount: 1 });
  await sleep(500);
  const after = await ip();
  check('dragging a row reorders its section', after[after.length - 1] === first && after.length === before.length,
    `${before.length} rows`);
  // Tall enough to show To Do and On Hold at once, so the drag needs no
  // scrolling on the way.
  win.setSize(780, 900);
  await sleep(400);
  await js(`document.getElementById('board').scrollTop = 0; 1`);
  const todoFirst = await js(`document.querySelector('#sections .section[data-status="todo"] .task')?.dataset.id`);
  const tg = await rect(`${taskSel(todoFirst)} .grip`);
  wc.sendInputEvent({ type: 'mouseMove', x: tg.x, y: tg.y });
  wc.sendInputEvent({ type: 'mouseDown', x: tg.x, y: tg.y, button: 'left', clickCount: 1 });
  // Lift it first; the board shifts as the placeholder travels, so the target
  // is measured on the way rather than up front.
  wc.sendInputEvent({ type: 'mouseMove', x: tg.x - 10, y: tg.y + 10, button: 'left', modifiers: ['leftButtonDown'] });
  await sleep(50);
  let target = await rect('#sections .section[data-status="on_hold"] .task .text');
  let px = tg.x - 10, py = tg.y + 10;
  for (let i = 1; i <= steps; i++) {
    if (i === steps / 2) target = await rect('#sections .section[data-status="on_hold"] .task .text');
    px = Math.round(px + (target.x - px) / (steps - i + 1));
    py = Math.round(py + (target.y - py) / (steps - i + 1));
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py, button: 'left', modifiers: ['leftButtonDown'] });
    await sleep(20);
  }
  wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
  await sleep(500);
  check('dragging from To Do onto a board section changes its status', task(todoFirst).status === 'on_hold', task(todoFirst).status);
  win.setSize(780, 560);
  await sleep(400);

  // ── Awaiting Approval ──
  await click(`${taskSel(todoFirst)} .status-btn`);
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('Awaiting')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  check('Awaiting Approval moves a row to its own section, in its theme colour',
    task(todoFirst).status === 'awaiting_approval' &&
    await js(`!!document.querySelector('#sections .section[data-status="awaiting_approval"] ${taskSel(todoFirst)}')`) &&
    await js(`(() => {
      const probe = document.createElement('div'); probe.style.color = 'var(--status-awaiting)'; document.body.append(probe);
      const want = getComputedStyle(probe).color; probe.remove();
      return getComputedStyle(document.querySelector('${taskSel(todoFirst)} .row')).backgroundColor === want; })()`));

  // ── Ongoing | Done ──
  await click('.side-tab[data-tab="done"]');
  check('the Done tab shows the finished tasks of both lists, and is remembered', settings.get('sidePanel') === 'done' &&
    await js(`document.querySelector('[data-page="done"]').classList.contains('active') &&
      !document.querySelector('#sections .task[data-status="done"]') &&
      [...document.querySelectorAll('[data-page="done"] .task')].length === ${store.list().filter((x) => x.status === 'done' && x.space === 'work').length}`));
  check('a finished ongoing project carries an Ongoing tag; today\'s don\'t', await js(`(() => {
    const shown = (t) => getComputedStyle(t.querySelector('.list-tag')).display !== 'none';
    const rows = [...document.querySelectorAll('[data-page="done"] .task')];
    return rows.some((r) => r.dataset.list === 'ongoing' && shown(r)) && rows.filter((r) => r.dataset.list === 'today').every((r) => !shown(r)); })()`));
  await click('.side-tab[data-tab="ongoing"]');
  check('the Ongoing tab groups its projects by status, To Do first', settings.get('sidePanel') === 'ongoing' &&
    await js(`document.querySelector('[data-page="ongoing"]').classList.contains('active') &&
      [...document.querySelectorAll('[data-page="ongoing"] .section')].map((s) => s.dataset.status).join() === 'todo,in_progress,awaiting_approval,on_hold'`));
  await click('#add-open');
  await sleep(450);
  check('the open add bar has a To Do | Ongoing switch, on To Do', await js(`(() => {
    const sw = document.getElementById('add-list');
    return sw.getAttribute('aria-checked') === 'false' && getComputedStyle(sw).opacity === '1' &&
      sw.getBoundingClientRect().right <= document.getElementById('add-btn').getBoundingClientRect().left; })()`));
  await click('#add-list');
  check('the switch keeps the caret in the field and says where the task goes', await js(`document.activeElement?.id === 'add-input' &&
    document.getElementById('add-list').getAttribute('aria-checked') === 'true' && document.getElementById('add-input').placeholder.includes('ongoing')`));
  await type('Plan the office move');
  await key('Enter');
  const og = byText('Plan the office move');
  check('switched to Ongoing, Add puts the task in Ongoing\'s To Do', og?.list === 'ongoing' &&
    await js(`!!document.querySelector('[data-page="ongoing"] .section[data-status="todo"] ${taskSel(og?.id)}')`));
  await key('Escape');
  await click('#add-open');
  await sleep(450);
  check('reopened, the bar starts on To Do again', await js(`document.getElementById('add-list').getAttribute('aria-checked') === 'false'`));
  await key('Escape');
  await click(`${taskSel(og.id)} .status-btn`);
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('In Progress')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  check('an Ongoing project set In Progress moves to its group, and the board stays on today', task(og.id).status === 'in_progress' &&
    task(og.id).list === 'ongoing' && await js(`!!document.querySelector('[data-page="ongoing"] .section[data-status="in_progress"] ${taskSel(og.id)}') &&
      !document.querySelector('#sections ${taskSel(og.id)}') && !!document.querySelector('#sections ${taskSel(id)}')`));
  await click(`${taskSel(og.id)} .status-btn`);
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent === 'Done').classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  await click('.side-tab[data-tab="done"]');
  await sleep(300);
  check('set Done, it tops the Done tab with its Ongoing tag', task(og.id).status === 'done' && !!task(og.id).doneAt &&
    await js(`document.querySelector('[data-page="done"] .task')?.dataset.id === '${og.id}'`));
  await click(`${taskSel(og.id)} .status-btn`);
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('In Progress')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  await click('.side-tab[data-tab="ongoing"]');
  await sleep(300);
  await click(`${taskSel(og.id)} .status-btn`);
  await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('Move to To Do')).classList.add('e2e')`);
  await click('.popover .pop-item.e2e');
  await sleep(400);
  check('Move to To Do puts it on today\'s board, status kept', task(og.id).list === 'today' && task(og.id).status === 'in_progress' &&
    await js(`!!document.querySelector('#sections .section[data-status="in_progress"] ${taskSel(og.id)}')`));

  // Dragging a board row onto the Done tab: the tab opens mid-drag and the
  // row drops into its list, finished.
  {
    const dragId = og.id;
    const from = await rect(`${taskSel(dragId)} .grip`);
    wc.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y });
    wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    const path = async (to) => {
      let px = from.x, py = from.y;
      for (let i = 1; i <= 12; i++) {
        px = Math.round(from.x + (to.x - from.x) * i / 12);
        py = Math.round(from.y + (to.y - from.y) * i / 12);
        wc.sendInputEvent({ type: 'mouseMove', x: px, y: py, button: 'left', modifiers: ['leftButtonDown'] });
        await sleep(25);
      }
      return { x: px, y: py };
    };
    const tab = await rect('.side-tab[data-tab="done"]');
    await path(tab);
    await sleep(250);
    const list = await rect('[data-page="done"] .list');
    const end = { x: list.x, y: Math.round(list.bottom - 6) };
    for (let i = 1; i <= 6; i++) {
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(tab.x + (end.x - tab.x) * i / 6), y: Math.round(tab.y + (end.y - tab.y) * i / 6), button: 'left', modifiers: ['leftButtonDown'] });
      await sleep(25);
    }
    wc.sendInputEvent({ type: 'mouseUp', x: end.x, y: end.y, button: 'left', clickCount: 1 });
    await sleep(500);
    check('dragging a board row onto the Done tab finishes it, its list kept', task(dragId).status === 'done' && task(dragId).list === 'today' &&
      await js(`!!document.querySelector('[data-page="done"] ${taskSel(dragId)}')`), `${task(dragId).status} / ${task(dragId).list}`);
  }

  // Clear done: every finished task goes, with one Undo.
  {
    const doneIds = store.list().filter((x) => x.status === 'done' && x.space === 'work').map((x) => x.id);
    const personalDone = store.list().filter((x) => x.status === 'done' && x.space === 'personal').map((x) => x.id);
    await click('#clear-done-btn');
    await sleep(500);
    check('Clear done deletes every done task of this board, from both lists, and leaves the other board\'s', doneIds.length >= 3 && doneIds.every((x) => !task(x)) &&
      personalDone.length >= 1 && personalDone.every((x) => !!task(x)) &&
      await js(`document.querySelector('[data-page="done"]').classList.contains('is-empty')`), `${doneIds.length} done`);
    await click('.toast button');
    await sleep(500);
    check('its Undo brings them all back', doneIds.every((x) => !!task(x)) &&
      await js(`document.querySelectorAll('[data-page="done"] .task').length`) === doneIds.length);
    await click('.side-tab[data-tab="ongoing"]');
    await sleep(300);
  }

  // ── Folding a section ──
  await click('.section[data-status="in_progress"] .section-head .title');
  await sleep(400);
  check('clicking the heading text does not fold the section',
    await js(`!document.querySelector('.section[data-status="in_progress"]').classList.contains('collapsed')`));
  await click('.section[data-status="in_progress"] .fold');
  await sleep(400);
  check('the chevron folds a section away, and it is remembered', await js(`(() => {
    const sec = document.querySelector('.section[data-status="in_progress"]');
    return sec.classList.contains('collapsed') && sec.querySelector('.section-body').getBoundingClientRect().height < 1; })()`) &&
    settings.get('collapsed').includes('today:in_progress'));
  await click('.section[data-status="in_progress"] .fold');
  await sleep(400);
  check('clicking it again opens the section', await js(`!document.querySelector('.section[data-status="in_progress"]').classList.contains('collapsed')`) &&
    !settings.get('collapsed').includes('today:in_progress'));

  // ── Collapse / Expand ──
  const toolLabel = (sel) => js(`document.querySelector('${sel} .tool-label').textContent`);
  check('the board tools sit level with the first heading, at the right, clear of it', await js(`(() => {
    const t = document.getElementById('board-tools').getBoundingClientRect();
    const head = document.querySelector('#sections .section-head');
    const h = head.getBoundingClientRect();
    const last = head.querySelector('.count').getBoundingClientRect();
    return Math.abs((t.top + t.bottom) / 2 - (h.top + h.bottom - 8) / 2) < 4 && t.left > last.right; })()`));
  check('with sections open the button says Collapse, with no icon', await toolLabel('#fold-all-btn') === 'Collapse' &&
    await js(`!document.querySelector('#fold-all-btn svg')`));
  await click('#fold-all-btn');
  await sleep(450);
  check('Collapse folds every section, and the button turns to Expand', await js(`
    [...document.querySelectorAll('#sections .section[data-key]:not(.is-empty)')].every((s) => s.classList.contains('collapsed'))`) &&
    await toolLabel('#fold-all-btn') === 'Expand');
  await click('#fold-all-btn');
  await sleep(450);
  check('Expand opens them all again', await js(`!document.querySelector('#sections .section.collapsed')`) &&
    await toolLabel('#fold-all-btn') === 'Collapse' && settings.get('collapsed').length === 0);

  // ── Select several tasks and delete them together ──
  const picks = await js(`[...document.querySelectorAll('#sections .task')].slice(0, 2).map((e) => e.dataset.id)`);
  const keepId = await js(`document.querySelector('#side .side-page.active .task')?.dataset.id`);
  await click('#select-btn');
  check('Select turns on picking: tick circles, Delete and Cancel', await js(`document.getElementById('pane').classList.contains('selecting') &&
    getComputedStyle(document.querySelector('#sections .pick')).display !== 'none' &&
    getComputedStyle(document.querySelector('#sections .status-btn')).display === 'none' &&
    document.getElementById('fold-all-btn').hidden && !document.getElementById('delete-picked-btn').hidden &&
    document.getElementById('delete-picked-btn').disabled`) && await toolLabel('#select-btn') === 'Cancel');
  await click(`${taskSel(picks[0])} .text`);
  await click(`${taskSel(picks[1])} [data-action="notes"]`);   // anywhere on the row picks it
  await click(`${taskSel(keepId)} .text`);
  await click(`${taskSel(keepId)} .text`);                    // and a second click unpicks it
  check('clicking rows picks them, opens nothing, and counts them', await js(`
    ${JSON.stringify(picks)}.every((x) => document.querySelector('.task[data-id="' + x + '"] .row').classList.contains('picked')) &&
    !document.querySelector('.task[data-id="${keepId}"] .row').classList.contains('picked') &&
    !document.querySelector('.notes') && !document.querySelector('.popover')`) && await toolLabel('#delete-picked-btn') === 'Delete 2');
  await click('#delete-picked-btn');
  await sleep(500);
  check('Delete removes the picked tasks and leaves selecting', picks.every((x) => !task(x)) && !!task(keepId) &&
    await js(`!document.getElementById('pane').classList.contains('selecting') && !document.querySelector('.row.picked')`));
  check('one toast for both', await js(`[...document.querySelectorAll('.toast span')].some((s) => s.textContent === '2 tasks deleted')`));
  await key('z', ['meta']);
  await sleep(400);
  check('⌘Z brings both back', picks.every((x) => !!task(x)));
  await click('#select-btn');
  await key('Escape');
  check('Esc stops selecting', await js(`!document.getElementById('pane').classList.contains('selecting')`));

  // ── Search: results as you type, Enter goes to the task ──
  await key('Escape');
  await click('#search-open');
  await sleep(450);
  check('the Search button opens into a field with the caret in it',
    await js(`document.getElementById('search').classList.contains('open') && document.activeElement?.id === 'search-input'`));
  await type('booth');
  await sleep(150);
  const found = await js(`[...document.querySelectorAll('#search-results .result')].map((b) => b.textContent)`);
  check('results appear while typing, from both text and notes', found.length >= 2 && found.every((t) => /booth/i.test(t.split(/(?:Work|Personal) · /)[0]) || /in notes/.test(t)) && found.some((t) => /in notes/.test(t)), found.join(' | '));
  const firstHit = store.list().filter((x) => /booth/i.test(x.text) || /booth/i.test(x.notes))
    .find((x) => found[0].startsWith(x.text));
  await key('Enter');
  await sleep(500);
  check('Enter shows the first result: selected, search closed', !!firstHit &&
    await js(`!document.getElementById('search').classList.contains('open') && document.querySelector('${taskSel(firstHit?.id)} .row')?.classList.contains('selected')`));

  // ── Side panel: hide and show ──
  await click('#sidebar-btn');
  await sleep(500);
  check('the sidebar button hides the side panel, and it is remembered', settings.get('showSide') === false &&
    await js(`document.getElementById('pane').classList.contains('side-hidden') && document.getElementById('side').getBoundingClientRect().width < 2`));
  check('with the panel hidden, the button sits in the Add | Search row, above the board where rows scroll', await js(`(() => {
    const b = document.getElementById('sidebar-btn').getBoundingClientRect();
    const s = document.getElementById('search-open').getBoundingClientRect();
    const board = document.getElementById('board').getBoundingClientRect();
    return Math.abs((b.top + b.bottom) / 2 - (s.top + s.bottom) / 2) <= 1.5 && b.bottom <= board.top; })()`));
  await click('#add-open');
  await sleep(400);
  check('and an open Add field stops short of it', await js(`
    document.getElementById('add').getBoundingClientRect().right <= document.getElementById('sidebar-btn').getBoundingClientRect().left - 4`));
  await key('Escape');
  await sleep(300);
  await click('#sidebar-btn');
  await sleep(500);
  check('and shows it again', settings.get('showSide') === true &&
    await js(`document.getElementById('side').getBoundingClientRect().width > 200`));
  // ── Side panel: its width ──
  {
    const sideW = () => js(`document.getElementById('side').getBoundingClientRect().width`);
    const drag = async (dx, dbl = false) => {
      const r = await rect('#side-resizer');
      wc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
      wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 10; i++) { wc.sendInputEvent({ type: 'mouseMove', x: Math.round(r.x + dx * i / 10), y: r.y, button: 'left', modifiers: ['leftButtonDown'] }); await sleep(16); }
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x + dx), y: r.y, button: 'left', clickCount: 1 });
      await sleep(450);
    };
    check('the resize handle sits in the gap between the board and the panel', await js(`(() => {
      const h = document.getElementById('side-resizer').getBoundingClientRect(), x = (h.left + h.right) / 2;
      const b = document.getElementById('board').getBoundingClientRect(), s = document.getElementById('side').getBoundingClientRect();
      return x > b.right - 4 && x < s.left + 1 && getComputedStyle(document.getElementById('side-resizer')).cursor === 'col-resize'; })()`));
    const w0 = await sideW();
    moves.length = 0;
    await drag(-60);
    const w1 = await sideW();
    check('dragging the edge left widens the panel, and the width is remembered', Math.abs(w1 - w0 - 60) <= 3 &&
      Math.abs(settings.get('sideWidth') - w1) <= 2 && moves.length === 0, `${Math.round(w0)} → ${Math.round(w1)}, saved ${settings.get('sideWidth')}`);
    await drag(-2000);
    const mainW = await js(`document.getElementById('main').clientWidth - 24`);
    check('it stops at 60% of the window', Math.abs(await sideW() - mainW * 0.6) <= 3, `${Math.round(await sideW())} of ${mainW}`);
    await drag(140);
    const kept = settings.get('sideWidth');
    await drag(-80);
    await drag(400);
    check('dragged well past the minimum, the panel snaps closed and keeps its width', settings.get('showSide') === false &&
      settings.get('sideWidth') === kept + 80,
      `showSide ${settings.get('showSide')}, width ${settings.get('sideWidth')}`);
    const keptW = settings.get('sideWidth');
    await click('#sidebar-btn');
    await sleep(500);
    check('shown again, it comes back at that width', settings.get('showSide') === true && Math.abs(await sideW() - keptW) <= 2,
      `${Math.round(await sideW())} vs ${keptW}`);
    await click('#side-resizer', 2);
    await sleep(450);
    check('a double-click on the edge goes back to the default width', settings.get('sideWidth') === null && Math.abs(await sideW() - w0) <= 1,
      `${Math.round(await sideW())} vs ${Math.round(w0)}`);
  }

  check('the Ongoing | Done tabs are a switch whose knob slides to the chosen tab', await js(`(() => {
    const tabs = document.querySelector('.side-tabs'), knob = tabs.querySelector('.tab-knob');
    return tabs.dataset.active === 'ongoing' && getComputedStyle(knob).transform === 'none'; })()`));
  check('open notes sit on a lighter grey than the side card', await cssColor('--raised') !== await cssColor('--surface'));

  // ── Hover while another app is active ──
  // A stand-in for native/pointer: on "watch" it reports the pointer over the
  // gear, then that it left (covered, or moved off).
  {
    const gear = await rect('#settings-btn');
    const stub = path.join(TMP, 'pointer-stub');
    const log = path.join(TMP, 'pointer-stub.log');
    fs.writeFileSync(stub, `#!/bin/sh
while read -r line; do
  case "$line" in
    watch*) echo "$line" >> "${log}"; echo "move ${gear.x} ${gear.y}"; sleep 0.6; echo "away" ;;
  esac
done
`, { mode: 0o755 });
    const on = {};
    relayHover({
      webContents: wc, isDestroyed: () => false, isFocused: () => false, getMediaSourceId: () => 'window:4242:0',
      getContentBounds: () => ({ x: 0, y: 0, width: 780, height: 560 }), on: (ev, fn) => { on[ev] = fn; },
    }, stub);
    const hovered = () => js(`document.getElementById('settings-btn').matches(':hover')`);
    const until = async (want, ms = 2000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await hovered() === want) return true;
      return false;
    };
    const t0 = Date.now();
    on.blur();
    const over = await until(true);
    const t1 = Date.now();
    const left = await until(false);
    const t2 = Date.now();
    check('with another app active, hover follows the pointer where ClearDay is in front, and only there',
      over && left && fs.readFileSync(log, 'utf8').trim() === 'watch 4242', `hover after ${t1 - t0} ms, gone ${t2 - t1} ms later`);
    on.focus();
    on.closed();
  }

  // ── Preferences ──
  await click('#settings-btn');
  await sleep(300);
  check('the gear opens Preferences', await js(`document.getElementById('prefs').classList.contains('open')`));
  dp = await dragProblems();
  check('with Preferences open, its header is the only drag region', dp.length === 0, dp.join('; '));
  await js(`[...document.querySelectorAll('#prefs .seg-btn')].find((b) => b.textContent === 'Large').click()`);
  await sleep(300);
  check('a Preferences control saves its setting', settings.get('textSize') === 'large');
  await js(`[...document.querySelectorAll('#prefs .seg-btn')].find((b) => b.textContent === 'Medium').click()`);

  // The quick task shortcut: any key twice, or any combination
  const caps = () => js(`[...document.querySelectorAll('.key-rec .glyph')].map((g) => g.textContent).join(' ')`);
  const listening = () => js(`document.querySelector('.key-rec').classList.contains('listening')`);
  async function chord(mods, keyCode) {
    const MOD = { Control: 'control', Alt: 'alt', Shift: 'shift', Meta: 'meta' };
    const on = [];
    for (const m of mods) { on.push(MOD[m]); wc.sendInputEvent({ type: 'keyDown', keyCode: m, modifiers: [...on] }); }
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: on });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers: on });
    for (const m of [...mods].reverse()) { on.pop(); wc.sendInputEvent({ type: 'keyUp', keyCode: m, modifiers: [...on] }); }
    await sleep(400);
  }
  await js(`document.querySelector('.key-rec').scrollIntoView({ block: 'center' })`);
  await sleep(200);
  check('Preferences shows the quick task shortcut as two keycaps', await caps() === '⌘ ⌘' &&
    await js(`document.getElementById('prefs').textContent.includes('Quick task shortcut')`));
  await click('.key-rec');
  check('clicking the caps listens, with the keyboard handed to the recorder',
    await listening() && recordingCalls.at(-1) === true);
  // In a narrow window the hint wraps: the caps and the row below hold still
  // while it changes from "Press a key twice…" to "Once more" to "Saved".
  win.setContentSize(340, 560);
  await sleep(300);
  const spot = () => js(`(() => { const r = document.querySelector('.key-rec').getBoundingClientRect();
    const next = document.querySelector('.key-row').closest('section').nextElementSibling.getBoundingClientRect();
    return [Math.round(r.top), Math.round(r.right), Math.round(next.top)].join(','); })()`);
  const spots = [await spot()];
  await key('Shift'); spots.push(await spot());
  await key('Shift'); await sleep(300); spots.push(await spot());
  await sleep(1200); spots.push(await spot());
  check('in a narrow window the caps stay put as the hint changes', new Set(spots).size === 1, spots.join(' | '));
  win.setContentSize(780, 560);
  settings.set({ quickKey: 'command' });
  wc.send('settings', settings.all());
  await sleep(300);
  await click('.key-rec');
  await key('Capslock');
  check('a key it cannot listen for shakes the caps, and nothing is saved', settings.get('quickKey') === 'command' &&
    await js(`document.querySelector('.key-rec').classList.contains('wrong')`));
  await key('Alt');
  check('the first tap lights the first cap', await js(`(() => {
    const [a, b] = document.querySelectorAll('.key-rec .keycap');
    return a.classList.contains('lit') && a.textContent === '⌥' && b.classList.contains('slot'); })()`));
  await key('Alt');
  await sleep(300);
  check('a second tap saves it, and the keyboard goes back', settings.get('quickKey') === 'option' &&
    await caps() === '⌥ ⌥' && recordingCalls.at(-1) === false && !await listening());
  await click('.key-rec');
  await key('a');
  await key('a');
  await sleep(300);
  check('any key pressed twice can be the shortcut', settings.get('quickKey') === 'twice:KeyA' && await caps() === 'A A');
  const twoWide = await js(`document.querySelector('.key-rec').offsetWidth`);
  await click('.key-rec');
  await chord(['Control'], 'T');
  check('so can a combination, ⌃T', settings.get('quickKey') === 'combo:control+KeyT' && await caps() === '⌃ T' &&
    await js(`document.getElementById('prefs').textContent.includes('Press ⌃T anywhere')`));
  await click('.key-rec');
  await chord(['Meta'], 'Q');
  check('⌘Q is recorded, not obeyed', settings.get('quickKey') === 'combo:command+KeyQ' && await caps() === '⌘ Q' &&
    !win.isDestroyed());
  await click('.key-rec');
  await chord(['Control', 'Shift'], 'K');
  await sleep(300);
  check('a three-key combination gets three caps, and the pill grows to fit them',
    settings.get('quickKey') === 'combo:control+shift+KeyK' && await caps() === '⌃ ⇧ K' &&
    await js(`document.querySelector('.key-rec').offsetWidth`) > twoWide);
  check('the shortcut list names it', await js(`[...document.querySelectorAll('.shortcuts kbd')].some((k) => k.textContent === '⌃⇧K')`));
  await click('.key-rec');
  await key('Shift');
  await key('Escape');
  check('Esc stops listening, keeps the old shortcut and leaves Preferences open',
    settings.get('quickKey') === 'combo:control+shift+KeyK' && await caps() === '⌃ ⇧ K' && !await listening() &&
    await js(`document.getElementById('prefs').classList.contains('open')`) && recordingCalls.at(-1) === false);
  settings.set({ quickKey: 'command' });
  wc.send('settings', settings.all());
  await sleep(200);

  await key('Escape');
  await sleep(300);
  check('Esc closes Preferences', await js(`!document.getElementById('prefs').classList.contains('open')`));
  dp = await dragProblems();
  check('after closing Preferences, no drag region is left over the window', dp.length === 0, dp.join('; '));

  // ── Sort ──
  settings.set({ sort: 'priority' });
  wc.send('settings', settings.all());
  await sleep(500);
  const flat = await js(`[...document.querySelectorAll('#sections .task')].map((e) => e.dataset.id)`);
  const ranks = flat.map((i) => ({ high: 0, medium: 1 })[task(i).priority] ?? 2);
  check('priority sort lists the board high → medium → none',
    ranks.every((r, i) => i === 0 || ranks[i - 1] <= r) && await js(`document.querySelectorAll('#sections .section-head').length`) === 0 &&
    flat.some((i) => task(i).status === 'todo'));
  settings.set({ sort: 'default' });
  wc.send('settings', settings.all());
  await sleep(300);

  // ── Compact: the list tabs sit on the bottom edge, clear of the rows ──
  win.setSize(480, 560);
  await sleep(600);
  check('compact tabs sit on the bottom edge, both the same gray, over no row', await js(`(() => {
    const tabs = [...document.querySelectorAll('.edge-tab')];
    const rs = tabs.map((t) => t.getBoundingClientRect());
    // Only what shows: rows scrolled past the board's bottom are clipped by it.
    const view = document.getElementById('board').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#sections .row')].map((r) => r.getBoundingClientRect())
      .map((b) => ({ left: b.left, right: b.right, top: Math.max(b.top, view.top), bottom: Math.min(b.bottom, view.bottom) }))
      .filter((b) => b.bottom > b.top);
    const hits = rs.some((a) => rows.some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
    const bg = tabs.map((t) => getComputedStyle(t).backgroundColor);
    return document.getElementById('pane').classList.contains('compact') &&
      rs.every((r) => Math.abs(r.bottom - innerHeight) < 1) && bg[0] === bg[1] && !hits; })()`));
  {
    // A long task with a date and a High bookmark still fits a narrow row.
    const long = store.list().find((t) => t.status === 'todo' && t.priority === 'high' && (t.list || 'today') === 'today' && (t.space || 'work') === 'work');
    const before = long.text;
    await js(`(async () => { const t = await window.clearday.tasks.update(${JSON.stringify(long.id)}, { text: 'Call the print shop about the vinyl stock for the booth wall and the two banners before Thursday', due: ${JSON.stringify(addDaysLocal(2))} });
      cleardayDebug.state.tasks.set(t.id, t); cleardayDebug.render(); })()`);
    await reveal(`${taskSel(long.id)}`);
    check('a long task with a date shortens its text, keeps the label on one line and ≡ inside the row', await js(`(() => {
      const row = document.querySelector('${taskSel(long.id)} .row'), text = row.querySelector('.text'), due = row.querySelector('.due'), notes = row.querySelector('.notes-btn');
      const r = row.getBoundingClientRect();
      return getComputedStyle(due).display !== 'none' && due.getBoundingClientRect().height <= 24 &&
        notes.getBoundingClientRect().right <= r.right && due.getBoundingClientRect().right <= r.right &&
        (text.scrollWidth > text.clientWidth || text.getBoundingClientRect().height > 30); })()`));
    await click(`${taskSel(long.id)} .text`);
    await click(`${taskSel(long.id)} .ctl.more`);
    const items = await js(`[...document.querySelectorAll('.popover .pop-item')].map((b) => b.textContent)`);
    check('the ⋯ menu offers Change due date…', items.includes('Change due date…'), items.join(' | '));
    await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent === 'Change due date…').classList.add('e2e')`);
    await click('.popover .pop-item.e2e');
    check('picking it opens the calendar', await js(`!!document.querySelector('.popover.cal')`));
    await key('Escape');
    await js(`(async () => { const t = await window.clearday.tasks.update(${JSON.stringify(long.id)}, { text: ${JSON.stringify(before)}, due: null });
      cleardayDebug.state.tasks.set(t.id, t); cleardayDebug.render(); })()`);
  }
  win.setSize(780, 560);
  await sleep(500);

  // ── Work | Personal: two separate boards ──
  {
    const shown = () => js(`[...document.querySelectorAll('#sections .task, #side .side-page .task')].map((e) => e.dataset.id)`);
    check('the board starts on Work, showing only work tasks', settings.get('space') === 'work' &&
      (await shown()).every((x) => task(x).space === 'work') && await js(`document.getElementById('space').dataset.space === 'work'`));
    await click('.space-opt[data-space="personal"]');
    await sleep(500);
    const personal = await shown();
    check('Personal shows its own board, Ongoing and Done, and is remembered', settings.get('space') === 'personal' &&
      personal.length >= 3 && personal.every((x) => task(x).space === 'personal') &&
      await js(`document.querySelector('.space-opt[data-space="personal"]').getAttribute('aria-checked') === 'true' &&
        document.querySelector('.side-tab[data-tab="ongoing"] .count').textContent === '1'`), personal.length + ' rows');
    await click('#add-open');
    await sleep(450);
    await type('Water the plants');
    await key('Enter');
    await key('Escape');
    const plant = byText('Water the plants');
    check('a task added on Personal is a personal task', plant?.space === 'personal' && plant?.list === 'today' &&
      await js(`!!document.querySelector('#sections ${taskSel(plant?.id)}')`));
    await click('.space-opt[data-space="work"]');
    await sleep(500);
    check('back on Work, it is not on the board', await js(`!document.querySelector('${taskSel(plant.id)}')`) &&
      (await shown()).every((x) => task(x).space === 'work'));
    // Search covers both boards; going to a result switches board.
    await click('#search-open');
    await sleep(450);
    await type('plants');
    await sleep(200);
    const hit = await js(`document.querySelector('#search-results .result')?.textContent`);
    await key('Enter');
    await sleep(600);
    check('search finds the other board\'s task, names its board, and going to it switches', /Personal · To Do/.test(hit || '') &&
      settings.get('space') === 'personal' && await js(`document.querySelector('${taskSel(plant.id)} .row')?.classList.contains('selected')`), hit);
    // Move to Work, from the status picker.
    await click(`${taskSel(plant.id)} .status-btn`);
    await js(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.textContent.includes('Move to Work')).classList.add('e2e')`);
    await click('.popover .pop-item.e2e');
    await sleep(500);
    check('Move to Work takes it off this board and onto the other', task(plant.id).space === 'work' && task(plant.id).status === 'todo' &&
      await js(`!document.querySelector('${taskSel(plant.id)}') && [...document.querySelectorAll('.toast span')].some((x) => x.textContent === 'Moved to Work')`));
    await click('.space-opt[data-space="work"]');
    await sleep(500);
    check('and there it is, on Work', await js(`!!document.querySelector('#sections ${taskSel(plant.id)}')`));
    // Narrow: the switch keeps its icons and drops the names.
    win.setSize(480, 560);
    await sleep(600);
    check('in the narrow layout the switch shows icons only, inside the row', await js(`(() => {
      const sw = document.getElementById('space').getBoundingClientRect();
      return getComputedStyle(document.querySelector('.space-label')).display === 'none' && sw.width < 90 && sw.right <= innerWidth - 8; })()`));
    win.setSize(780, 560);
    await sleep(500);
  }

  // ── Hide, tooltips, and the two small fixes ──
  {
    await click('#hide-btn');
    check('the eye button asks the app to hide', calls.hide === 1 && await js(`document.querySelector('#hide-btn svg mask') !== null`));
    // Tooltips: the header's buttons only, two seconds after the pointer
    // settles, staying until it leaves.
    const tipNow = () => js(`(() => { const t = document.getElementById('tooltip'); return t && t.classList.contains('show') ? t.textContent : null; })()`);
    const sort = await rect('#sort-btn');
    wc.sendInputEvent({ type: 'mouseMove', x: sort.x - 2, y: sort.y });
    wc.sendInputEvent({ type: 'mouseMove', x: sort.x, y: sort.y });
    await sleep(1500);
    const early = await tipNow();
    await sleep(800);
    check('resting on a header button shows its tip after two seconds, not before', early === null && await tipNow() === 'Sort the board', `${early} / ${await tipNow()}`);
    check('the tip sits under its button, inside the window', await js(`(() => {
      const t = document.getElementById('tooltip').getBoundingClientRect(), b = document.getElementById('sort-btn').getBoundingClientRect();
      return t.top >= b.bottom && t.right <= innerWidth && t.left >= 0 && Math.abs((t.left + t.right) / 2 - (b.left + b.right) / 2) < 40; })()`));
    await sleep(3000);
    check('three seconds on, it is still there', await tipNow() === 'Sort the board');
    wc.sendInputEvent({ type: 'mouseMove', x: 200, y: 300 });
    await sleep(250);
    check('moving off the button takes the tip away', await tipNow() === null);
    check('each of the header\'s five buttons has a tip', await js(`(() => {
      const bs = [...document.querySelectorAll('.header-actions button')];
      return bs.length === 5 && bs.every((b) => b.title || b.dataset.tip); })()`));
    // Everywhere else stays quiet: no tip of ours, and no system tooltip.
    const st = await rect('#sections .status-btn');
    wc.sendInputEvent({ type: 'mouseMove', x: st.x - 2, y: st.y });
    wc.sendInputEvent({ type: 'mouseMove', x: st.x, y: st.y });
    const so = await rect('.side-tab[data-tab="done"]');
    await sleep(2400);
    const rowTip = await tipNow();
    wc.sendInputEvent({ type: 'mouseMove', x: so.x, y: so.y });
    await sleep(2400);
    check('a row\'s buttons and the side tabs show no tip, and keep no title for the system to show', rowTip === null && await tipNow() === null &&
      await js(`!document.querySelector('#sections .status-btn').hasAttribute('title') && !document.querySelector('.side-tab[data-tab="done"]').hasAttribute('title')`));
    wc.sendInputEvent({ type: 'mouseMove', x: 200, y: 300 });
    // The Done tab's Ongoing tag sits before the text, clear of the row tools.
    await click('.side-tab[data-tab="done"]');
    await sleep(400);
    check('the Ongoing tag sits between the circle and the text', await js(`(() => {
      const row = [...document.querySelectorAll('[data-page="done"] .task[data-list="ongoing"]')][0];
      if (!row) return false;
      const tag = row.querySelector('.list-tag').getBoundingClientRect(), text = row.querySelector('.text').getBoundingClientRect(),
        dot = row.querySelector('.status-btn').getBoundingClientRect();
      return tag.width > 0 && tag.left >= dot.right && tag.right <= text.left; })()`));
    await click('.side-tab[data-tab="ongoing"]');
    await sleep(400);
    check('the Ongoing tab\'s To Do group is headed Ongoing To Do; the board\'s stays To Do', await js(`
      document.querySelector('[data-page="ongoing"] .section[data-status="todo"] .title').textContent === 'Ongoing To Do' &&
      document.querySelector('#sections .section[data-status="todo"] .title').textContent === 'To Do'`));
    // Preferences: quick add's state, and the two ways to fix its permission.
    await click('#settings-btn');
    await sleep(400);
    wc.send('quick:status', 'permission');
    await sleep(200);
    const note = () => js(`(() => { const n = document.querySelector('#prefs .pref-note');
      return { hidden: n.hidden, text: n.querySelector('.pref-hint').textContent, buttons: [...n.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.textContent) }; })()`);
    let n = await note();
    check('waiting for permission, Preferences says so and offers both fixes', !n.hidden && /Waiting for permission/.test(n.text) &&
      n.buttons.join() === 'Open Input Monitoring…,Ask macOS again', JSON.stringify(n));
    await js(`[...document.querySelectorAll('#prefs .pref-note button')].forEach((b, i) => b.classList.add('e2e-q' + i)); document.querySelector('#prefs .pref-note').scrollIntoView({ block: 'center' }); 1`);
    await click('#prefs .pref-note .e2e-q1');
    await click('#prefs .pref-note .e2e-q0');
    check('Ask macOS again and Open Input Monitoring reach the app', calls.resetPermission === 1 && calls.openPermission === 1, JSON.stringify(calls));
    wc.send('quick:status', 'ready');
    await sleep(200);
    n = await note();
    check('ready, it says so and keeps Ask macOS again at hand', /^Ready/.test(n.text) && n.buttons.join() === 'Ask macOS again', JSON.stringify(n));
    await key('Escape');
    await sleep(300);
  }

  // ── Preferences: Claude & Codex ──
  {
    const codexRow = `(() => [...document.querySelectorAll('#prefs .pref-row')].find((r) => r.querySelector('.pref-label')?.firstChild?.textContent === 'Codex'))()`;
    const codex = () => js(`(() => { const r = ${codexRow}; if (!r) return null; const b = r.querySelector('button.pref-action');
      const note = r.nextElementSibling?.classList.contains('codex-note') ? r.nextElementSibling : null;
      return { text: b.textContent, disabled: b.disabled, title: b.getAttribute('data-tip') || b.title, hint: r.querySelector('.pref-hint')?.textContent,
        note: note && !note.hidden ? note.textContent : '' }; })()`);
    const pressCodex = async () => {
      await js(`(() => { const r = ${codexRow}; r.scrollIntoView({ block: 'center' }); r.querySelector('button.pref-action').classList.add('e2e-codex'); return 1; })()`);
      await click('#prefs .e2e-codex');
      await sleep(300);
    };
    await click('#settings-btn');
    await sleep(400);
    check('the Claude section is headed Claude & Codex and says what it does', await js(`(() => {
      const h = [...document.querySelectorAll('#prefs h3')].find((x) => x.textContent.includes('Codex'));
      return h?.textContent === 'Claude & Codex' &&
        h.parentElement.querySelector('.claude-intro')?.textContent === 'Let Claude or Codex read and update your board: add tasks, change their status, search them.'; })()`));
    let c = await codex();
    check('Codex shows Connect when it is not connected', c && c.text === 'Connect' && !c.disabled &&
      c.hint === 'The Codex app and the codex command. Restart Codex after connecting', JSON.stringify(c));
    codexResult = { ok: false, via: 'codex', error: 'Error: not logged in' };
    await pressCodex();
    c = await codex();
    check('a failed connect says so, with Codex\'s own words', c.text === 'Couldn\'t connect' && c.note.includes('Error: not logged in'), JSON.stringify(c));
    codexResult = 'throw';
    await pressCodex();
    c = await codex();
    check('a connect that breaks inside the app still says so, and the button works again', c.text === 'Couldn\'t connect' && !c.disabled &&
      c.note.includes('the disk is full'), JSON.stringify(c));
    codexResult = { ok: true, via: 'codex' };
    await pressCodex();
    c = await codex();
    check('Connect asks the app and then reads Connected ✓', calls.connectCodex === 3 && c.text === 'Connected ✓' && c.note === '', JSON.stringify(c));
    await key('Escape');
    await sleep(300);
    Object.assign(codexStub, { codex: false, codexAvailable: false });
    await click('#settings-btn');
    await sleep(400);
    c = await codex();
    check('without Codex the button is disabled', c.disabled && c.title === 'Install Codex or the ChatGPT app first', JSON.stringify(c));
    Object.assign(codexStub, { codexAvailable: true });
    await key('Escape');
    await sleep(300);

    // Claude Desktop: Connect opens the extension in Claude, which installs it.
    const desktopRow = `(() => [...document.querySelectorAll('#prefs .pref-row')].find((r) => r.querySelector('.pref-label')?.firstChild?.textContent === 'Claude Desktop'))()`;
    const desktop = () => js(`(() => { const b = ${desktopRow}?.querySelector('button.pref-action');
      return b && { text: b.textContent, disabled: b.disabled, title: b.getAttribute('data-tip') || b.title }; })()`);
    const openPrefs = async (stub) => {
      Object.assign(desktopStub, stub);
      await click('#settings-btn');
      await sleep(400);
      return desktop();
    };
    const closePrefs = async () => { await key('Escape'); await sleep(300); };
    let d = await openPrefs({});
    check('Claude Desktop shows Connect when it is not connected', d?.text === 'Connect' && !d.disabled, JSON.stringify(d));
    await js(`(() => { const r = ${desktopRow}; r.scrollIntoView({ block: 'center' }); r.querySelector('button.pref-action').classList.add('e2e-desktop'); return 1; })()`);
    await click('#prefs .e2e-desktop');
    await sleep(300);
    d = await desktop();
    check('Connect opens the extension in Claude and waits for its install', calls.connectDesktop === 1 && d.text === 'Install in Claude…', JSON.stringify(d));
    Object.assign(desktopStub, { desktop: true, desktopVia: 'extension' });
    await sleep(3200);
    d = await desktop();
    check('once Claude has installed it, the button reads Connected ✓', d.text === 'Connected ✓', JSON.stringify(d));
    await closePrefs();
    d = await openPrefs({ desktopVia: 'config', desktopUpgrade: true });
    check('connected the older way, the button offers the upgrade', d.text === 'Connected ✓ · Upgrade' && /extension/.test(d.title), JSON.stringify(d));
    await closePrefs();
    d = await openPrefs({ desktop: false, desktopVia: null, desktopUpgrade: false, desktopOff: true });
    check('a switched-off extension says where to switch it on', d.text === 'Switched off in Claude' && /Settings → Extensions/.test(d.title), JSON.stringify(d));
    await closePrefs();
    d = await openPrefs({ desktopOff: false, desktopInstalled: false });
    check('without Claude Desktop the button is disabled', d.disabled && d.title === 'Install Claude Desktop first', JSON.stringify(d));
    await closePrefs();
    Object.assign(desktopStub, { desktopInstalled: true });
  }

  // ── The widget: a small capsule that opens into the add bar ──
  {
    await click('#widget-btn');
    check('the shrink button asks the app for the widget', calls.widget === 1);
    const { screen } = await import('electron');
    const area = screen.getPrimaryDisplay().workArea;
    // Left on the left half of the screen, so the bar grows to the right.
    settings.set({ widgetBounds: { x: area.x + 80, y: area.y + 120 } });
    widget.showWidget({ visible: false });
    const pw = widget.widgetWindow();
    const pc = pw.webContents;
    await sleep(900);
    const pjs = (code) => pc.executeJavaScript(code);
    const prect = (sel) => pjs(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width }; })()`);
    const pclick = async (sel) => {
      const r = await prect(sel);
      pc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
      pc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
      pc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
      await sleep(300);
    };
    const pkey = (keyCode) => { pc.sendInputEvent({ type: 'keyDown', keyCode }); pc.sendInputEvent({ type: 'keyUp', keyCode }); };
    const isOpen = () => pjs(`document.body.classList.contains('open')`);
    // What can be seen and reached of the pill's controls.
    const showing = () => pjs(`['w-add', 'w-input', 'w-space', 'w-list', 'w-count', 'w-shrink', 'w-expand'].filter((i) => {
      const el = document.getElementById(i); const r = el.getBoundingClientRect(); const p = document.getElementById('w').getBoundingClientRect();
      return getComputedStyle(el).visibility === 'visible' && r.width > 0 && r.left >= p.left - 1 && r.right <= p.right + 1; }).join()`);
    const left = (space) => store.list().filter((t) => t.space === space && t.list === 'today' && t.status !== 'done').length;
    const shownCount = () => pjs(`Number(document.getElementById('w-count').textContent)`);
    const mini = pw.getBounds();
    const cap = await prect('#w');
    const plus = await prect('#w-add');
    check('the widget is a small capsule: only + and the way back to the board', await showing() === 'w-add,w-expand' &&
      mini.width === 132 && mini.height === 100 && Math.round(cap.width) === 92 && Math.round(cap.bottom - cap.top) === 52 && Math.round(plus.width) === 40 &&
      !(await isOpen()), `${await showing()} ${JSON.stringify(mini)} ${cap.width}`);
    check('it sits where it was left', mini.x === area.x + 80 && mini.y === area.y + 120, JSON.stringify(mini));
    // The whole capsule is its handle: a press on + that moves drags it.
    fakeCursor = { x: 500, y: 500 };
    pc.sendInputEvent({ type: 'mouseMove', x: plus.x, y: plus.y });
    pc.sendInputEvent({ type: 'mouseDown', x: plus.x, y: plus.y, button: 'left', clickCount: 1 });
    await sleep(150);   // the press reaches the app before the pointer moves on
    pc.sendInputEvent({ type: 'mouseMove', x: plus.x + 9, y: plus.y + 3 });
    fakeCursor = { x: 530, y: 540 };
    pc.sendInputEvent({ type: 'mouseMove', x: plus.x + 12, y: plus.y + 4 });
    await sleep(150);
    pc.sendInputEvent({ type: 'mouseUp', x: plus.x + 12, y: plus.y + 4, button: 'left', clickCount: 1 });
    await sleep(950);
    const dragged = pw.getBounds();
    check('dragged by its +, it moves with the pointer, stays a capsule, and remembers the place',
      dragged.x === mini.x + 30 && dragged.y === mini.y + 40 && !(await isOpen()) &&
      settings.get('widgetBounds').x === dragged.x && settings.get('widgetBounds').y === dragged.y, JSON.stringify(dragged));
    pc.focus();
    await pclick('#w-add');
    await sleep(950);
    const bar = pw.getBounds();
    const pill = await prect('#w');
    check('+ opens it into the add bar, growing to the right of where the capsule was', await isOpen() && bar.width === 600 && bar.x === dragged.x && bar.y === dragged.y &&
      Math.round(pill.width) === 560 && await showing() === 'w-add,w-input,w-space,w-list,w-count,w-shrink,w-expand' &&
      await pjs(`document.activeElement?.id === 'w-input' && document.getElementById('w-space').dataset.space === 'work' && !!document.querySelector('#w-space svg')`),
      `${JSON.stringify(bar)} ${pill.width} ${await showing()}`);
    check('it counts the tasks left today on the board showing', await shownCount() === left('work') && left('work') > 0, `${await shownCount()} vs ${left('work')}`);
    const before = left('work');
    await pclick('#w-input');
    await pc.insertText('Call the bank');
    pc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    pc.sendInputEvent({ type: 'char', keyCode: '\r' });
    pc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await sleep(500);
    const bank = byText('Call the bank');
    check('Enter adds the task to Work\'s To Do, ticks, counts it, and keeps the bar open and the field ready', bank?.space === 'work' && bank?.list === 'today' && bank?.status === 'todo' &&
      await shownCount() === before + 1 && await isOpen() && await pjs(`document.getElementById('w-add').classList.contains('added') &&
        document.getElementById('w-input').value === '' && document.activeElement?.id === 'w-input'`));
    check('and the board has it', await js(`!!document.querySelector('#sections ${taskSel(bank?.id)}')`));
    await pclick('#w-space');
    check('the briefcase flips to the house: the board itself switches to Personal', settings.get('space') === 'personal' &&
      await pjs(`document.getElementById('w-space').dataset.space`) === 'personal' && await shownCount() === left('personal') &&
      await js(`document.getElementById('space').dataset.space === 'personal'`));
    await pclick('#w-list');
    await pclick('#w-input');
    await pc.insertText('Renew the passport');
    await pclick('#w-add');
    await sleep(950);
    const pass = byText('Renew the passport');
    check('switched to Ongoing, + adds a personal ongoing project', pass?.space === 'personal' && pass?.list === 'ongoing' &&
      await pjs(`document.getElementById('w-input').placeholder.includes('ongoing')`));
    // The pill stays quiet: no tips on its buttons.
    const ex = await prect('#w-expand');
    pc.sendInputEvent({ type: 'mouseMove', x: ex.x - 2, y: ex.y });
    pc.sendInputEvent({ type: 'mouseMove', x: ex.x, y: ex.y });
    await sleep(2400);
    check('the pill\'s buttons show no tip', await pjs(`!document.querySelector('#tooltip.show') && !document.getElementById('w-expand').hasAttribute('title')`));
    // Esc: first the field, then the bar.
    await pclick('#w-input');
    await pc.insertText('half a thought');
    pkey('Escape');
    await sleep(300);
    check('Esc empties the field and the bar stays', await isOpen() && await pjs(`document.getElementById('w-input').value === ''`));
    pkey('Escape');
    await sleep(1150);
    const folded = pw.getBounds();
    check('Esc in the empty field folds it back to the capsule, in the same spot', !(await isOpen()) && folded.width === 132 &&
      folded.x === dragged.x && folded.y === dragged.y && await showing() === 'w-add,w-expand', `${JSON.stringify(folded)} ${await showing()}`);
    // A click somewhere else folds it, and keeps what was typed.
    await pclick('#w-add');
    await sleep(950);
    await pclick('#w-input');
    await pc.insertText('Water the ficus');
    pw.emit('blur');
    await sleep(1150);
    check('a click somewhere else folds it', !(await isOpen()) && pw.getBounds().width === 132);
    await pclick('#w-add');
    await sleep(950);
    check('and what was typed is still there when it opens again', await isOpen() && await pjs(`document.getElementById('w-input').value`) === 'Water the ficus' && !byText('Water the ficus'),
      `${await isOpen()} "${await pjs(`document.getElementById('w-input').value`)}" ${!!byText('Water the ficus')}`);
    await pclick('#w-shrink');
    await sleep(1150);
    check('the bar\'s shrink button folds it too', !(await isOpen()) && pw.getBounds().width === 132 && pw.getBounds().x === dragged.x);
    // On the right half of the screen the bar grows to the left: the capsule's end stays put.
    settings.set({ widgetBounds: { x: area.x + area.width - 200, y: area.y + 120 } });
    widget.showWidget({ visible: false });
    await sleep(300);
    const right = pw.getBounds();
    await pclick('#w-add');
    await sleep(950);
    const grown = pw.getBounds();
    const rpill = await prect('#w');
    check('near the right edge the bar grows to the left, its right end where the capsule was', await isOpen() && grown.width === 600 &&
      grown.x + grown.width === right.x + right.width && await pjs(`document.body.dataset.side`) === 'right' && Math.round(rpill.right) === 580,
      `${JSON.stringify(right)} ${JSON.stringify(grown)} ${rpill.right}`);
    pw.emit('blur');
    await sleep(1150);
    check('and folds back to that end', !(await isOpen()) && pw.getBounds().x === right.x && pw.getBounds().width === 132);
    await pclick('#w-expand');
    check('the capsule\'s expand button asks for the full board', calls.expand === 1);
    // Put away while open (the board came back some other way), it returns as the capsule.
    await pclick('#w-add');
    await sleep(950);
    widget.hideWidget();
    await sleep(200);
    check('put away as the bar, it comes back as the capsule', !(await isOpen()) && pw.getBounds().width === 132 && pw.getBounds().x === right.x);
    widget.closeWidget();
    await click('.space-opt[data-space="work"]');
    await sleep(950);
  }

  // ── Updates ──
  {
    wc.send('update:available', FAKE_UPDATE);
    await sleep(400);
    check('a newer release shows a notice with What\'s new, Update and Later', await js(`(() => {
      const n = document.getElementById('update-note');
      return !!n && /9\\.9\\.9 is available/.test(n.textContent) && [...n.querySelectorAll('button')].map((b) => b.textContent).join() === "What's new,Update,Later"; })()`));
    await click('#update-note .un-link');
    check('What\'s new opens the release page', opened.some(([k, u]) => k === 'link' && u === FAKE_UPDATE.url));
    await click('#update-note button:last-child');
    await sleep(400);
    check('Later hides it and remembers the version', settings.get('skippedVersion') === '9.9.9' && await js(`!document.getElementById('update-note')`));
    await click('#settings-btn');
    await sleep(400);
    check('Preferences still offers to install it, beside the version', await js(`(() => {
      const b = [...document.querySelectorAll('.about .pref-action')].find((x) => /Install ClearDay 9\\.9\\.9/.test(x.textContent));
      return !!b && b.classList.contains('primary'); })()`));
    await js(`[...document.querySelectorAll('.about .pref-action')].find((x) => /Install/.test(x.textContent)).classList.add('e2e-upd'); 1`);
    await click('.about .pref-action.e2e-upd');
    await sleep(400);
    check('installing from Preferences closes them and shows the update under way', installs === 1 &&
      await js(`!document.getElementById('prefs').classList.contains('open') && /Updating to ClearDay 9\\.9\\.9/.test(document.getElementById('update-note')?.textContent)`));
    wc.send('update:progress', 'Downloading ClearDay 9.9.9 (ClearDay-9.9.9-arm64.dmg)');
    await sleep(200);
    check('the installer\'s steps show in the notice', await js(`/Downloading ClearDay 9\\.9\\.9…/.test(document.getElementById('update-note')?.textContent)`));
    wc.send('update:failed', "couldn't reach GitHub");
    await sleep(200);
    check('a failed update says why, with Try again', await js(`(() => { const n = document.getElementById('update-note');
      return /didn't finish: couldn't reach GitHub/.test(n.textContent) && /Try again/.test(n.textContent); })()`));
    await click('#update-note button:last-child');
    await sleep(300);
  }

  // ── The Claude Desktop notice: once, at launch, for the older connection ──
  {
    const relaunch = async () => { wc.reload(); await sleep(2200); };
    const note = () => js(`(() => { const n = document.getElementById('desktop-note');
      return n && { text: n.querySelector('.un-text').textContent, buttons: [...n.querySelectorAll('button')].map((b) => b.textContent).join() }; })()`);
    Object.assign(desktopStub, { desktop: true, desktopVia: 'config', desktopUpgrade: true, desktopOff: false, desktopInstalled: true });
    desktopResult = { ok: true, via: 'extension' };
    settings.set({ desktopIconOffered: false });
    await relaunch();
    let n = await note();
    check('connected the older way, launch offers ClearDay\'s icon in Claude Desktop',
      n?.text === "Get ClearDay's icon in Claude Desktop" && n.buttons === 'Upgrade,Not now', JSON.stringify(n));
    await click('#desktop-note .un-link');
    await sleep(400);
    check('Not now hides it and remembers', settings.get('desktopIconOffered') === true && !(await note()));
    await relaunch();
    check('once answered, it isn\'t offered again', !(await note()));

    settings.set({ desktopIconOffered: false });
    await relaunch();
    const before = calls.connectDesktop || 0;
    await click('#desktop-note .un-main');
    await sleep(300);
    n = await note();
    check('Upgrade opens the extension in Claude and waits for its install',
      calls.connectDesktop === before + 1 && n?.text === 'Click Install in Claude Desktop…' && settings.get('desktopIconOffered') === true, JSON.stringify(n));
    Object.assign(desktopStub, { desktopVia: 'extension', desktopUpgrade: false });
    await sleep(2400);
    n = await note();
    check('once it is in, the notice says to restart Claude Desktop', /^Done\. Quit and reopen Claude Desktop/.test(n?.text) && n.buttons === 'Close', JSON.stringify(n));
    await click('#desktop-note .un-link');
    await sleep(400);
    check('Close hides it', !(await note()));

    settings.set({ desktopIconOffered: false });
    await relaunch();
    check('with the extension already in, nothing is offered', !(await note()));

    // Preferences' own Claude Desktop button answers it too.
    Object.assign(desktopStub, { desktopVia: 'config', desktopUpgrade: true });
    await relaunch();
    await click('#settings-btn');
    await sleep(400);
    await js(`(() => { const r = [...document.querySelectorAll('#prefs .pref-row')].find((x) => x.querySelector('.pref-label')?.firstChild?.textContent === 'Claude Desktop');
      r.scrollIntoView({ block: 'center' }); r.querySelector('button.pref-action').classList.add('e2e-desktop2'); return 1; })()`);
    await click('#prefs .e2e-desktop2');
    await sleep(400);
    check('upgrading from Preferences answers the notice', settings.get('desktopIconOffered') === true && !(await note()));
    await key('Escape');
    await sleep(300);
    Object.assign(desktopStub, { desktop: false, desktopVia: null, desktopUpgrade: false });
  }

  // ── Persistence ──
  store.flush();
  const onDisk = JSON.parse(fs.readFileSync(path.join(TMP, 'tasks.json'), 'utf8'));
  const saved = onDisk.tasks.find((x) => x.id === id);
  check('everything is on disk after a save',
    saved && saved.text === 'Plan the sprint review today' && saved.priority === 'high' && saved.notes.startsWith('Bring the burndown chart') &&
    saved.status === 'in_progress' && saved.notesDir === 'rtl' && !saved.deletedAt && typeof saved.updatedAt === 'string');

  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  fs.rmSync(TMP, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
}
