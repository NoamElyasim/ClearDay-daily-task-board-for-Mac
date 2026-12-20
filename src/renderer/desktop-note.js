// The Claude Desktop notice: once, at launch, for people connected to Claude
// Desktop the older way (an entry in claude_desktop_config.json, listed
// without an icon). Since 0.14.1 ClearDay installs there as an extension,
// which Claude lists with ClearDay's icon. Upgrade opens it in Claude, which
// asks to install it; once it is in, main removes the older entry (see
// claude-desktop.mjs) and Claude needs a restart to drop it from its list.
// Upgrade or Not now, and the notice isn't shown again: Preferences →
// Claude & Codex keeps the same Upgrade.
import { button, notePill } from './pill.js';

const api = window.clearday;
const { show, hide, shown } = notePill('desktop-note');

const DELAY_MS = 1000;   // a beat after launch, once the board is up
const POLL_MS = 2000;    // the install happens in Claude: ask again until it's in…
const POLL_TRIES = 90;   // …for 3 minutes

let waiting = null;

const answered = () => api.settings.set({ desktopIconOffered: true });

const stopWaiting = () => { clearInterval(waiting); waiting = null; };

function closeButton() {
  return button('Close', 'un-link', () => { stopWaiting(); hide(); }, 'Dismiss this notice');
}

async function upgrade() {
  answered();
  let r;
  try { r = await api.mcp.connectDesktop(); } catch (e) { r = { ok: false, error: e.message }; }
  if (!r?.ok) return show(`Couldn't open Claude Desktop: ${r?.error || 'unknown error'}`, [closeButton()]);
  // Claude didn't open the extension, so main connected the older way.
  if (r.via !== 'extension') return show('Claude Desktop didn\'t open it. Try Preferences → Claude & Codex', [closeButton()]);
  show('Click Install in Claude Desktop…', [closeButton()]);
  let tries = 0;
  waiting = setInterval(async () => {
    const st = await api.mcp.status().catch(() => null);
    if (st?.desktopVia === 'extension') {
      stopWaiting();
      show('Done. Quit and reopen Claude Desktop to finish', [closeButton()]);
    } else if (++tries >= POLL_TRIES) {
      stopWaiting();
      hide();
    }
  }, POLL_MS);
}

// Preferences' own Claude Desktop button answers it too.
export function desktopNoteAnswered() {
  if (waiting || !shown()) return;
  answered();
  hide();
}

async function offer() {
  const s = await api.settings.get();
  if (s.desktopIconOffered) return;
  const st = await api.mcp.status();
  if (!st?.desktopUpgrade) return;
  show('Get ClearDay\'s icon in Claude Desktop', [
    button('Upgrade', 'un-main', upgrade, 'Install ClearDay as a Claude Desktop extension, with its icon in Claude\'s list'),
    button('Not now', 'un-link', () => { answered(); hide(); }, 'Preferences → Claude & Codex can still upgrade it'),
  ]);
}

setTimeout(() => { offer().catch((e) => console.error('desktop notice:', e)); }, DELAY_MS);
