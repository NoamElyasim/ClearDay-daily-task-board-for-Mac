// ClearDay main process: the window, the tray, the login item, the
// right-click menu, and the IPC the renderer uses to reach the task store and
// the app's settings.
import {
  app, BrowserWindow, Menu, Tray, Notification, dialog, nativeImage, nativeTheme, powerMonitor,
  screen, shell, ipcMain, clipboard,
} from 'electron';
import os from 'node:os';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import './paths.mjs';
import * as settings from './settings.mjs';
import * as store from './store.mjs';
import { buildTemplate } from './context-menu.mjs';
import { initQuick, setQuickEnabled, setQuickShortcut, pauseQuick, stopQuick, restartQuick, showQuick, quickAdd, quickHidden, quickStatus } from './quick.mjs';
import { startBridge } from './bridge.mjs';
import { relayHover } from './hover.mjs';
import * as attachments from './attachments.mjs';
import * as updates from './updates.mjs';
import { initWidget, prepareWidget, showWidget, revealWidget, hideWidget, closeWidget, refreshWidget, applyWidgetLook, widgetFace } from './widget.mjs';
import { initMorph, prepareStage, closeStage, play, painted, boxOnScreen, centreOf, motionAllowed } from './morph.mjs';
import { capsuleWindowAt, boardWindowAt, capsuleReturn } from '../shared/place.mjs';
import { codexStatus, connectCodex } from './codex.mjs';
import { desktopStatus, connectDesktop, tidyDesktop } from './claude-desktop.mjs';
import { SORTS, SORT_LABELS, SCHEMA_VERSION } from '../shared/model.mjs';
import { shouldAnnounce } from '../shared/version.mjs';

const DIR = import.meta.dirname;
const DEFAULT_SIZE = { width: 780, height: 560 };
const MIN_SIZE = { width: 320, height: 360 };
// The window's own background, matching --bg in theme.css, so nothing flashes
// before the page paints or while the appearance changes.
const BG = { light: '#F5F0E0', dark: '#272727' };
const bgColor = () => (nativeTheme.shouldUseDarkColors ? BG.dark : BG.light);
// Preferences → Text size, as page zoom so every part of the UI scales together.
const ZOOM = { small: 0.9, medium: 1, large: 1.12 };

let win = null;
let tray = null;
let quitting = false;

// Images in notes load through clearday-file:, registered before ready.
attachments.registerScheme();

// ─── Window placement ────────────────────────────────────────────────────────
function defaultBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    ...DEFAULT_SIZE,
    x: Math.round(workArea.x + workArea.width - DEFAULT_SIZE.width - 40),
    y: Math.round(workArea.y + 40),
  };
}

// A saved position can point off-screen after a monitor is unplugged, which
// would leave the board invisible with no way to drag it back. Keep at least
// a strip of the header on a display, and the size within the display.
function restoreBounds(saved) {
  if (!saved) return defaultBounds();
  const area = screen.getDisplayMatching(saved).workArea;
  const width = Math.min(Math.max(saved.width, MIN_SIZE.width), area.width);
  const height = Math.min(Math.max(saved.height, MIN_SIZE.height), area.height);
  const visible = saved.x + width > area.x + 60 && saved.x < area.x + area.width - 60 &&
                  saved.y >= area.y - 10 && saved.y < area.y + area.height - 40;
  return visible ? { x: saved.x, y: saved.y, width, height } : defaultBounds();
}

function createWindow() {
  win = new BrowserWindow({
    ...restoreBounds(settings.get('bounds')),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    // A hidden title bar rather than frame: false: the window keeps macOS's
    // own rounded corners and shadow, with the board's header as all of its
    // chrome.
    titleBarStyle: 'hidden',
    backgroundColor: bgColor(),
    resizable: true,
    hasShadow: true,
    show: false,
    alwaysOnTop: settings.get('alwaysOnTop'),
    fullscreenable: false,
    // A widget you glance at and tick: the click that brings it forward from
    // another app also lands on what was clicked, instead of only focusing it.
    acceptFirstMouse: true,
    title: 'ClearDay',
    webPreferences: {
      preload: path.join(DIR, '..', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
  });
  if (settings.get('alwaysOnTop')) win.setAlwaysOnTop(true, 'floating');
  // No traffic lights: the board's header is the whole chrome.
  win.setWindowButtonVisibility(false);

  // The window only ever shows the board: links in notes open in the
  // browser (link:open), and a file dropped outside a note does nothing.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.loadFile(path.join(DIR, '..', 'renderer', 'index.html'));
  // Renderer errors would otherwise vanish in a dev run.
  if (!app.isPackaged) {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
  }
  // Left as the widget, ClearDay comes back as the widget.
  win.once('ready-to-show', () => { if (settings.get('widget')) showWidget(); else win.show(); });
  relayHover(win);

  // Hide rather than close: ⌘W, or the window's own close, keeps the board a
  // click away in the Dock or menu bar.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });

  let saveTimer = null;
  const saveBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) settings.set({ bounds: win.getBounds() });
    }, 400);
  };
  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  // The native shadow is computed from the window's pixels; after a resize it
  // still has the old outline until macOS is told to recompute it.
  win.on('resized', () => win.invalidateShadow());

  win.webContents.on('context-menu', showContextMenu);
  win.webContents.on('did-finish-load', applyTextSize);
  win.webContents.on('did-finish-load', () => offerUpdate());
}

// Brings the board forward. Hidden with the eye button, it comes back whole:
// the Dock icon returns too, unless ClearDay lives in the menu bar only.
// From the widget, it forms where the widget is (fromWidget).
async function showWindow() {
  if (!win || win.isDestroyed() || changing) return;
  checkSoon();
  if (hidden) {
    hidden = false;
    await applyShowIn();
  }
  if (settings.get('widget')) {
    changing = true;
    try { await fromWidget(); } catch (e) { console.error('could not open from the widget', e); } finally { changing = false; }
    if (!win || win.isDestroyed()) return;
  }
  win.setOpacity(1);
  win.show();
  win.focus();
}

// ─── The board and the widget, one shape ─────────────────────────────────────
// Both grow out of the +. The board gathers into the capsule around its own
// Add button, and the capsule or the bar opens into the board around its +
// (shared/place.mjs), so each forms where the other is. The change is
// played on the stage (morph.mjs). Without the stage (macOS asked to reduce
// motion, or it failed) the places are the same and the switch is at once.
let changing = false;
const BOARD_RADIUS = 12;        // the window's own corners, near enough
const PLUS_ON_BOARD = 14 / 24;  // the share of Add's round button its plus sign takes (app.css)
const ADD = '#add-open-icon';   // the + on the board
const zoomNow = () => ZOOM[settings.get('textSize')] || 1;
// Where the board stood when it opened out of the capsule, and where the
// capsule was: shrunk again from there, it goes back to that place.
let formed = null;   // { board, capsule } | null

// A picture of the board as its page is now; null if there is none to take.
async function boardPicture() {
  const img = await win.webContents.capturePage();
  return img.isEmpty() ? null : `data:image/jpeg;base64,${img.toJPEG(96).toString('base64')}`;
}

async function toWidget() {
  if (!win || win.isDestroyed() || changing) return false;
  changing = true;
  try {
    const z = zoomNow();
    const b = win.getBounds();
    const add = await boxOnScreen(win, ADD, z);
    const at = capsuleReturn(formed, b, add && centreOf(add), z);
    formed = null;
    settings.set({ widget: true, ...(at ? { widgetBounds: at } : {}) });
    let played = false;
    if (motionAllowed() && win.isVisible()) {
      const src = await boardPicture();
      await prepareWidget();
      showWidget({ ghost: true });
      const face = await widgetFace();
      if (src && face) {
        played = await play({
          shell: { from: { rect: b, radius: BOARD_RADIUS }, to: { rect: face.shape, radius: face.radius } },
          board: { rect: b, src, show: 'out' },
          pill: face.src && { rect: face.window, src: face.src, show: 'in' },
          mark: add?.showing && face.plus && { from: add, to: face.plus, iconFrom: PLUS_ON_BOARD, iconTo: face.plusIcon },
        }, { covered: () => { win.setOpacity(0); win.hide(); }, arrived: () => revealWidget() });
      }
    }
    win.hide();
    if (played) revealWidget(); else showWidget();
    return true;
  } catch (e) {
    console.error('could not shrink to the widget', e);
    win.hide();
    showWidget();
    return true;
  } finally {
    changing = false;
  }
}

// The board, still out of sight, is put where the widget is; then the
// widget opens into it. showWindow() shows the board whatever happens here.
async function fromWidget() {
  settings.set({ widget: false });
  const z = zoomNow();
  const face = await widgetFace();
  if (!face) { hideWidget(); return; }
  const was = win.getBounds();
  const capsule = capsuleWindowAt(face.home, z);
  const add = await boxOnScreen(win, ADD, z);
  if (add) {
    const inBoard = { x: add.x + add.width / 2 - was.x, y: add.y + add.height / 2 - was.y };
    const target = boardWindowAt(face.home, inBoard, { width: was.width, height: was.height },
      screen.getDisplayNearestPoint(face.home).workArea);
    win.setBounds(target);
  }
  if (motionAllowed() && face.src) {
    // Shown but unseen, so its page paints and can be pictured, and so
    // that where macOS really put it is known.
    win.setOpacity(0);
    win.showInactive();
    await painted(win);
    const b = win.getBounds();
    const at = await boxOnScreen(win, ADD, z);
    // The + is the stage's to draw: it stays where it is while the board
    // unfolds under it, so the board is pictured without its own.
    const plusShown = (on) => win.webContents.executeJavaScript(
      `document.querySelector(${JSON.stringify(ADD)}).style.visibility = ${on ? "''" : "'hidden'"}; 1`).catch(() => {});
    const travels = at?.showing && face.plus;
    if (travels) { await plusShown(false); await painted(win); }
    const src = await boardPicture();
    if (travels) await plusShown(true);
    if (src) {
      await play({
        shell: { from: { rect: face.shape, radius: face.radius }, to: { rect: b, radius: BOARD_RADIUS } },
        board: { rect: b, src, show: 'in' },
        pill: { rect: face.window, src: face.src, show: 'out' },
        mark: travels && { from: face.plus, to: at, iconFrom: face.plusIcon, iconTo: PLUS_ON_BOARD },
      }, {
        covered: () => hideWidget(),
        arrived: async () => { win.setOpacity(1); win.show(); win.focus(); await painted(win); },
      });
    }
  }
  formed = { board: win.getBounds(), capsule };
  settings.set({ bounds: formed.board });
  hideWidget();
}

// ─── Hide: out of sight, still running ───────────────────────────────────────
// The header's eye button hides the window and the Dock icon, leaving only
// ClearDay's icon in the menu bar; a click on it brings everything back, and
// so does opening ClearDay again (Spotlight, Applications). Quick add keeps
// working meanwhile. Hidden is not remembered: a launch always shows the board.
let hidden = false;

async function hideApp() {
  if (!win || win.isDestroyed()) return false;
  // The first time, say how to get it back before it goes.
  if (!settings.get('hideTipSeen')) {
    const { response, checkboxChecked } = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['Hide', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: 'Hide ClearDay?',
      detail: 'ClearDay keeps running, out of sight. To bring it back, click its icon in the menu bar, at the top right of the screen.\n\n'
        + 'Can\'t see the icon there? Open ClearDay again from Spotlight (⌘Space, then type ClearDay) or from Applications.',
      checkboxLabel: 'Don\'t show this again',
      checkboxChecked: true,
    });
    if (response !== 0) return false;
    if (checkboxChecked) settings.set({ hideTipSeen: true });
  }
  hidden = true;
  if (!tray) createTray();
  win.hide();
  app.dock?.hide();
  return true;
}

// ─── Right-click menu ────────────────────────────────────────────────────────
// The renderer notes what was right-clicked (window.cleardayContext, set in
// its own contextmenu handler, which runs before this event) so the menu knows
// whether it is in a note, and whose.
async function showContextMenu(_e, params) {
  const wc = win.webContents;
  let ctx = null;
  try { ctx = await wc.executeJavaScript('window.cleardayContext || null'); } catch (_) {}
  ctx = ctx || { field: params.isEditable ? 'input' : null };
  const template = buildTemplate(params, { ...ctx, spellcheck: settings.get('spellcheckNotes') }, {
    replace: (word) => wc.replaceMisspelling(word),
    learn: (word) => wc.session.addWordToSpellCheckerDictionary(word),
    lookUp: () => wc.showDefinitionForSelection(),
    setDir: (dir) => wc.send('notes:dir', { id: ctx.taskId, dir }),
    setSpellcheck: (on) => setSetting({ spellcheckNotes: on }),
  });
  if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
}

// ─── Settings that act on the app ────────────────────────────────────────────
function applyTheme() {
  nativeTheme.themeSource = settings.get('theme');
}
nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) win.setBackgroundColor(bgColor());
});

function applyLoginItem() {
  // A dev run would register the bare Electron binary as a login item.
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({ openAtLogin: settings.get('openAtLogin') });
  } catch (e) {
    console.error('could not set login item', e);
  }
}

function applyTextSize() {
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(ZOOM[settings.get('textSize')] || 1);
}

function applyAlwaysOnTop() {
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(settings.get('alwaysOnTop'), 'floating');
}

// Menu-bar-only hides the Dock icon and puts a tray icon in its place; Dock
// mode is the reverse. One of the two is always there to bring the window back.
async function applyShowIn() {
  if (process.platform !== 'darwin') return;
  if (hidden) return;   // nothing changes until ClearDay is brought back
  if (settings.get('showIn') === 'menubar') {
    if (!tray) createTray();
    app.dock?.hide();
  } else {
    await app.dock?.show();
    if (tray) { tray.destroy(); tray = null; }
  }
}

// The board changed somewhere other than the window (quick add, Claude):
// the window reloads it.
function tasksChangedElsewhere() {
  if (win && !win.isDestroyed()) win.webContents.send('tasks:changed');
  refreshWidget();
}

function applySetting(keys) {
  if (keys.includes('quickKey')) setQuickShortcut(settings.get('quickKey'));
  if (keys.includes('quickAdd')) setQuickEnabled(settings.get('quickAdd'));
  if (keys.includes('theme')) applyTheme();
  if (keys.includes('openAtLogin')) applyLoginItem();
  if (keys.includes('alwaysOnTop')) applyAlwaysOnTop();
  if (keys.includes('showIn')) applyShowIn();
  if (keys.includes('textSize')) applyTextSize();
  if (keys.includes('textSize') || keys.includes('alwaysOnTop')) applyWidgetLook();
  if (keys.includes('space')) refreshWidget();
  if (win && !win.isDestroyed() && keys.length) win.webContents.send('settings', settings.all());
}

function setSetting(patch) {
  applySetting(settings.set(patch));
}

function openPreferences() {
  showWindow();
  win?.webContents.send('prefs:open');
}

// ─── Tray ────────────────────────────────────────────────────────────────────
// Drawn here rather than shipped as an image: a round status button and two
// task lines, as a template image so macOS tints it for light and dark bars.
function trayImage() {
  const img = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const S = 18 * scale;
    const buf = Buffer.alloc(S * S * 4);
    const cover = (d) => Math.min(1, Math.max(0, 0.5 - d));
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const fx = (x + 0.5) / scale, fy = (y + 0.5) / scale;
        let a = 0;
        for (const cy of [5, 9, 13]) {
          const ring = Math.abs(Math.hypot(fx - 4, fy - cy) - 1.6) - 0.65;
          const lineHalf = cy === 9 ? 4.5 : 5.5;
          const qx = Math.abs(fx - (8.5 + lineHalf)) - lineHalf + 0.9, qy = Math.abs(fy - cy) - 0.9 + 0.9;
          const line = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.9;
          a = Math.max(a, cover(ring * scale), cover(line * scale));
        }
        buf[(y * S + x) * 4 + 3] = Math.round(a * 255); // BGRA, black with alpha
      }
    }
    img.addRepresentation({ scaleFactor: scale, width: S, height: S, buffer: buf });
  }
  img.setTemplateImage(true);
  return img;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('ClearDay');
  tray.on('click', () => {
    if (win.isVisible() && win.isFocused()) win.hide();
    else showWindow();
  });
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate([
    { label: 'Show ClearDay', click: showWindow },
    { label: 'Quick Add…', click: showQuick },
    { label: 'Preferences…', click: openPreferences },
    { type: 'separator' },
    { label: 'Quit ClearDay', click: () => app.quit() },
  ])));
}

// ─── Menus ───────────────────────────────────────────────────────────────────
function sortTemplate() {
  return SORTS.map((s) => ({
    label: SORT_LABELS[s], type: 'radio', checked: settings.get('sort') === s,
    click: () => setSetting({ sort: s }),
  }));
}

// The app menu mostly exists for its key equivalents: without an Edit menu,
// ⌘C / ⌘V / ⌘A do nothing in text fields on macOS.
function appMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'ClearDay',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Preferences…', accelerator: 'Cmd+,', click: openPreferences },
        { label: 'Quick Add…', click: showQuick },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { label: 'Close', accelerator: 'Cmd+W', click: () => win?.hide() }],
    },
  ]);
}

// ─── IPC ─────────────────────────────────────────────────────────────────────
ipcMain.handle('tasks:list', () => store.list());
ipcMain.handle('tasks:create', (_e, fields) => store.create(fields || {}));
ipcMain.handle('tasks:update', (_e, id, patch) => store.update(id, patch || {}));
ipcMain.handle('tasks:remove', (_e, id) => store.remove(id));
ipcMain.handle('tasks:restore', (_e, id) => store.restore(id));

// Attachments and links in notes (attachments.mjs).
ipcMain.handle('attach:path', (_e, file) => attachments.addPath(String(file || '')));
ipcMain.handle('attach:bytes', (_e, name, mime, bytes) => attachments.addBytes(name, mime, bytes));
ipcMain.handle('attach:pick', () => attachments.pick(win));
ipcMain.handle('attach:open', (_e, file) => attachments.open(file));
ipcMain.handle('link:open', (_e, url) => attachments.openLink(url));

ipcMain.handle('settings:get', () => settings.all());
ipcMain.handle('settings:set', (_e, patch) => { setSetting(patch || {}); return settings.all(); });

// Moving the window from any empty space on the board. The header is a
// native drag region; the rest can't be one, or it would swallow the clicks
// that deselect a row or close a note. The renderer sends how far the
// pointer has moved since the press, in screen points.
let dragFrom = null;
ipcMain.on('win:drag-start', () => { if (win && !win.isDestroyed()) dragFrom = win.getPosition(); });
ipcMain.on('win:drag-move', (_e, dx, dy) => {
  if (!dragFrom || !win || win.isDestroyed() || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  win.setPosition(Math.round(dragFrom[0] + dx), Math.round(dragFrom[1] + dy));
});
ipcMain.on('win:drag-end', () => {
  dragFrom = null;
  if (win && !win.isDestroyed()) settings.set({ bounds: win.getBounds() });
});

ipcMain.handle('menu:sort', () => Menu.buildFromTemplate(sortTemplate()).popup({ window: win }));

// The first day of the week in the Mac's region (0 = Sunday), for the
// due-date calendar. Sunday if the region doesn't say.
function firstWeekday() {
  try {
    const loc = new Intl.Locale(app.getSystemLocale());
    const d = (loc.getWeekInfo?.() ?? loc.weekInfo)?.firstDay;
    return d === 7 ? 0 : Number.isInteger(d) && d >= 1 && d <= 6 ? d : 0;
  } catch {
    return 0;
  }
}

ipcMain.handle('app:info', () => ({ version: updates.currentVersion(), dataFile: store.FILE_PATH, packaged: app.isPackaged, firstDay: firstWeekday() }));
ipcMain.handle('app:reveal-data', () => { store.flush(); shell.showItemInFolder(store.FILE_PATH); });
ipcMain.handle('app:export', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export tasks',
    defaultPath: path.join(app.getPath('downloads'), `ClearDay tasks ${day}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return null;
  const out = { schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), tasks: store.list() };
  fs.writeFileSync(filePath, JSON.stringify(out, null, 2));
  return filePath;
});
ipcMain.handle('app:reset-bounds', () => {
  const b = defaultBounds();
  win?.setBounds(b);
  settings.set({ bounds: b });
});
ipcMain.handle('app:quit', () => app.quit());
ipcMain.handle('app:hide', () => hideApp());

// ─── The widget ──────────────────────────────────────────────────────────────
// The header's shrink button: the board gathers into the capsule (toWidget).
// showWindow() is the way back, from the widget's expand button, the Dock
// or menu-bar icon, or opening ClearDay again.
ipcMain.handle('app:widget', () => toWidget());
initWidget({
  store,
  settings,
  setSpace: (space) => setSetting({ space }),
  expand: () => showWindow(),
  changed: () => tasksChangedElsewhere(),
  zoom: () => ZOOM[settings.get('textSize')] || 1,
});

// ─── Updates ─────────────────────────────────────────────────────────────────
// The latest release newer than this ClearDay, once a check has found one.
let update = null;

// Tells the window about it, unless it was dismissed with Later.
function offerUpdate() {
  if (update && update.latest !== settings.get('skippedVersion') && win && !win.isDestroyed()) {
    win.webContents.send('update:available', update);
  }
}

function updateResult(r) {
  if (!r.available) return;
  update = r;
  offerUpdate();
  announce(r);
}

// The update checks (updates.schedule), and one asked for now: when the
// board opens or the Mac wakes, so a release isn't an hour late.
let checks = null;
const checkSoon = () => checks?.soon();

// A Mac notification, once per version, so a new one is seen with the board
// shrunk to the capsule or hidden too. A click opens the board on its notice.
// macOS lets only a signed app send them (the release is; a run from source
// isn't, and its notifications fail).
let announcement = null;   // kept, or its click is lost when it is collected
let announcing = null;     // the version it is about, until it shows or fails
function announce(r) {
  const seen = { latest: r.latest, current: r.current, skipped: settings.get('skippedVersion'), announced: settings.get('announcedVersion') };
  if (!shouldAnnounce(seen) || !Notification.isSupported() || announcing === r.latest) return;
  announcing = r.latest;
  announcement = new Notification({ title: `ClearDay ${r.latest} is out`, body: 'Click to see what\'s new and update.' });
  announcement.on('click', () => { showWindow(); });
  // Told only once it has really shown: the first time, macOS asks whether
  // ClearDay may send notifications, and until it's allowed nothing shows; the
  // next check tries again.
  announcement.on('show', () => settings.set({ announcedVersion: r.latest }));
  announcement.on('failed', (_e, error) => { announcing = null; console.error('update notification failed:', error); });
  announcement.show();
}

const sendToWin = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
ipcMain.handle('update:check', async () => {
  const r = await updates.check();
  if (r.available) update = r;
  return r;
});
// Preferences wants it even when dismissed; the notice only when not.
ipcMain.handle('update:known', () => update && { ...update, skipped: update.latest === settings.get('skippedVersion') });
ipcMain.handle('update:skip', (_e, version) => { setSetting({ skippedVersion: String(version) }); return true; });
ipcMain.handle('update:install', () => {
  if (!update) return false;
  return updates.install(update.tag, {
    onProgress: (step) => {
      sendToWin('update:progress', step);
      // The installer quits ClearDay before it puts the new one in place. If
      // this ClearDay is still here to read "is installed", it was missed:
      // restart, so the window isn't left waiting on the old version.
      if (/ is installed in /.test(step)) { app.relaunch(); app.quit(); }
    },
    onFailed: (message) => sendToWin('update:failed', message),
    beforeQuit: () => store.flush(),
  });
});

// ─── Quick add (⌘⌘) ──────────────────────────────────────────────────────────
initQuick({
  add: (fields) => {
    const t = store.create({ text: String(fields?.text || '').trim(), status: 'todo', list: fields?.list, priority: fields?.priority ?? null, space: fields?.space });
    tasksChangedElsewhere();
    return t;
  },
  statusChanged: (s) => { if (win && !win.isDestroyed()) win.webContents.send('quick:status', s); },
  space: () => settings.get('space'),
});
ipcMain.handle('quick:add', (_e, fields) => quickAdd(fields));
ipcMain.on('quick:hidden', () => quickHidden());
// Recording a new shortcut: ⌘Q or ⌘W are being picked, not obeyed.
ipcMain.on('quick:recording', (e, on) => { pauseQuick(on); e.sender.setIgnoreMenuShortcuts(!!on); });
ipcMain.handle('quick:status', () => quickStatus());
ipcMain.handle('quick:show', () => showQuick());
ipcMain.handle('quick:open-permission', () =>
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'));
// "Ask macOS again": forgets what macOS has on record for ClearDay and Input
// Monitoring (a Deny pressed by mistake, or an entry left by an older build
// that shows as on yet no longer counts), then starts listening afresh, so
// macOS asks once more. Only ClearDay's own entry is touched.
ipcMain.handle('quick:reset-permission', async () => {
  if (app.isPackaged) {
    await new Promise((resolve) => execFile('/usr/bin/tccutil', ['reset', 'ListenEvent', 'com.noam.clearday'], () => resolve()));
  }
  restartQuick();
  return true;
});

// ─── Claude and Codex (MCP) ──────────────────────────────────────────────────
// Claude or Codex starts ClearDay's MCP server itself, as this app's binary
// in Node mode; the server reaches the running app over the bridge socket.
// Claude Desktop gets a Desktop Extension (claude-desktop.mjs); Codex is
// connected by its own codex command (codex.mjs).
const CLAUDE_CODE_CONFIG = path.join(os.homedir(), '.claude.json');

function mcpLaunch() {
  const server = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'mcp', 'server.mjs')
    : path.join(DIR, '..', 'mcp', 'server.mjs');
  return { command: process.execPath, args: [server], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const shellQuote = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;

function claudeCodeCommand() {
  const l = mcpLaunch();
  return `claude mcp add clearday --scope user --env ELECTRON_RUN_AS_NODE=1 -- ${shellQuote(l.command)} ${l.args.map(shellQuote).join(' ')}`;
}

// ClearDay's Claude Desktop Extension (mcpb/, packed by npm run build:mcpb),
// shipped in the app's Resources. A run from source has none.
const desktopBundle = () => (app.isPackaged ? path.join(process.resourcesPath, 'ClearDay.mcpb') : null);

// Takes Claude Desktop's older entry out once the extension replaces it.
// Never in the way of anything else: a failure only leaves the entry.
function tidyClaudeDesktop() {
  try { tidyDesktop(); } catch (e) { console.error('tidying Claude Desktop\'s config failed:', e); }
}

ipcMain.handle('mcp:status', () => {
  tidyClaudeDesktop();
  const d = desktopStatus(mcpLaunch(), desktopBundle());
  return {
    desktop: d.connected,
    desktopVia: d.via,
    desktopOff: d.off,
    desktopUpgrade: d.upgrade,
    desktopInstalled: d.installed,
    code: !!readJson(CLAUDE_CODE_CONFIG)?.mcpServers?.clearday,
    command: claudeCodeCommand(),
    ...(({ connected, available }) => ({ codex: connected, codexAvailable: available }))(codexStatus()),
  };
});
// Opens ClearDay's extension in Claude Desktop, or adds the older entry to
// its config: → { ok, via: 'extension' | 'config', error? }.
ipcMain.handle('mcp:connect-desktop', () => connectDesktop(mcpLaunch(), desktopBundle()));
ipcMain.handle('mcp:copy-code-command', () => { clipboard.writeText(claudeCodeCommand()); return true; });
// Has Codex add ClearDay (or adds it to Codex's settings when there is no
// codex command): → { ok, via, error? }.
ipcMain.handle('mcp:connect-codex', () => connectCodex(mcpLaunch()));

// ─── Startup ─────────────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  let stopBridge = () => {};
  app.on('before-quit', () => { quitting = true; store.flush(); stopQuick(); stopBridge(); closeWidget(); closeStage(); });
  // The installer (an update, or the one-line install) quits ClearDay with
  // SIGTERM: quit properly, so the board is saved.
  process.on('SIGTERM', () => app.quit());

  app.whenReady().then(async () => {
    app.setAboutPanelOptions({ applicationName: 'ClearDay', applicationVersion: app.getVersion() });
    Menu.setApplicationMenu(appMenu());
    attachments.handleScheme();
    applyTheme();
    applyLoginItem();
    tidyClaudeDesktop();
    await applyShowIn();
    createWindow();
    // The widget and the stage its changes of shape play on, ready before they're asked for.
    initMorph();
    prepareStage();
    prepareWidget();
    setQuickShortcut(settings.get('quickKey'));
    setQuickEnabled(settings.get('quickAdd'));
    stopBridge = startBridge(path.join(app.getPath('userData'), 'clearday.sock'), {
      list: () => store.list(),
      create: (fields) => { const t = store.create(fields || {}); tasksChangedElsewhere(); return t; },
      update: (id, patch) => { const t = store.update(id, patch || {}); tasksChangedElsewhere(); return t; },
      remove: (id) => { const t = store.remove(id); tasksChangedElsewhere(); return t; },
    });
    // The header date has to roll over after a night asleep, when no timer
    // fired at midnight.
    powerMonitor.on('resume', () => { win?.webContents.send('clock:resume'); checkSoon(); });
    powerMonitor.on('unlock-screen', () => { win?.webContents.send('clock:resume'); checkSoon(); });
    // A newer release? Checked soon after launch, then every hour, and when
    // the board opens or the Mac wakes. A run from source checks only when
    // pretending to be older.
    if (app.isPackaged || process.env.CLEARDAY_VERSION_OVERRIDE) checks = updates.schedule(updateResult);
    // Attachment files no note refers to any more, cleared once things settle.
    setTimeout(() => attachments.sweep(store.everything()), 15000);
  });
}
