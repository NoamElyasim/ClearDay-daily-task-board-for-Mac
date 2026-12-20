// Claude Desktop: connecting ClearDay's MCP server to it, and telling whether
// it is.
//
// Claude Desktop shows an app's icon in its connector list only for a server
// installed as a Desktop Extension (a .mcpb file), so ClearDay ships one:
// mcpb/, packed into the app's Resources as ClearDay.mcpb. Connect opens it,
// and Claude Desktop asks to install it. The extension holds no server code:
// it loads the server inside /Applications/ClearDay.app with that app's own
// binary, so it always matches the installed ClearDay. A ClearDay anywhere
// else (a run from source, a copy outside /Applications) connects the older
// way instead: an entry in claude_desktop_config.json, which works the same
// but shows no icon.
//
// Once the extension is installed and switched on, an older entry for the
// same server would be a second ClearDay in Claude: it is taken out, keeping
// a copy of the file as it was.
//
// No Electron here, so the tests run in plain Node; everything that touches
// the disk or runs a program comes in through `io`.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NAME = 'clearday';
const BACKUP = '.before-clearday';
const CLAUDE_APP_ID = 'com.anthropic.claudefordesktop';
const OPEN_TIMEOUT_MS = 15000;

// The binary the extension runs (mcpb/manifest.json's command).
export const APP_BINARY = '/Applications/ClearDay.app/Contents/MacOS/ClearDay';

export function desktopPaths(home) {
  const dir = path.join(home, 'Library', 'Application Support', 'Claude');
  return {
    dir,
    config: path.join(dir, 'claude_desktop_config.json'),
    installs: path.join(dir, 'extensions-installations.json'),
    manifest: (id) => path.join(dir, 'Claude Extensions', id, 'manifest.json'),
    settings: (id) => path.join(dir, 'Claude Extensions Settings', `${id}.json`),
  };
}

// null when the file is missing or isn't JSON.
function readJson(io, file) {
  try {
    const text = io.readFile(file);
    return text === null ? null : JSON.parse(text);
  } catch (_) {
    return null;
  }
}

// ClearDay's extension as Claude Desktop lists it: { id, enabled } or null.
// Found by the manifest's name, since Claude Desktop makes the id from the
// author's name too. The list keeps the manifest only for extensions from
// Claude's directory; one installed from a file has it in its own folder.
export function findExtension(io) {
  const p = desktopPaths(io.home);
  const all = readJson(io, p.installs)?.extensions || {};
  const manifest = (id) => all[id]?.manifest || readJson(io, p.manifest(id));
  const id = Object.keys(all).find((k) => manifest(k)?.name === NAME);
  if (!id) return null;
  return { id, enabled: readJson(io, p.settings(id))?.isEnabled !== false };
}

// launch: { command, args, env }, as ClearDay's own mcpLaunch() gives it.
// The extension only finds a ClearDay in /Applications.
export const extensionUsable = (launch, bundle, io) => launch.command === APP_BINARY && !!bundle && io.exists(bundle);

// installed: Claude Desktop is on this Mac. connected: Claude Desktop starts
// ClearDay, via 'extension' or 'config'. off: the extension is installed but
// switched off in Claude Desktop. upgrade: connected the older way, and the
// extension could replace it.
export function desktopStatus(launch, bundle, io = defaultIo()) {
  const p = desktopPaths(io.home);
  const ext = findExtension(io);
  const entry = !!readJson(io, p.config)?.mcpServers?.[NAME];
  const extension = !!ext?.enabled;
  return {
    installed: io.exists(p.dir),
    connected: extension || entry,
    via: extension ? 'extension' : entry ? 'config' : null,
    off: !!ext && !ext.enabled,
    upgrade: !ext && entry && extensionUsable(launch, bundle, io),
  };
}

// The config without ClearDay's entry (null if it had none).
export function withoutEntry(cfg) {
  if (!cfg?.mcpServers?.[NAME]) return null;
  const { [NAME]: _, ...rest } = cfg.mcpServers;
  return { ...cfg, mcpServers: rest };
}

// Takes the older entry out once the extension runs the same server, so
// Claude doesn't list ClearDay twice. Only an entry that starts this same
// binary goes: one a developer pointed elsewhere stays. → true if removed.
export function tidyDesktop(io = defaultIo()) {
  const p = desktopPaths(io.home);
  if (!findExtension(io)?.enabled) return false;
  const cfg = readJson(io, p.config);
  if (cfg?.mcpServers?.[NAME]?.command !== APP_BINARY) return false;
  io.copyFile(p.config, p.config + BACKUP);
  io.writeFile(p.config, JSON.stringify(withoutEntry(cfg), null, 2));
  return true;
}

// Writes the older entry, keeping a copy of the file as it was.
function writeEntry(launch, io) {
  const p = desktopPaths(io.home);
  const cfg = readJson(io, p.config) || {};
  if (io.exists(p.config)) io.copyFile(p.config, p.config + BACKUP);
  cfg.mcpServers = { ...(cfg.mcpServers || {}), [NAME]: launch };
  io.mkdir(p.dir);
  io.writeFile(p.config, JSON.stringify(cfg, null, 2));
}

// Opens the extension in Claude Desktop, which asks to install it; the older
// entry when the extension can't be used here, or Claude couldn't open it.
// → { ok, via: 'extension' | 'config', error? }
export async function connectDesktop(launch, bundle, io = defaultIo()) {
  if (extensionUsable(launch, bundle, io)) {
    const r = await io.run('/usr/bin/open', ['-b', CLAUDE_APP_ID, bundle], { timeout: OPEN_TIMEOUT_MS });
    if (r.code === 0) return { ok: true, via: 'extension' };
  }
  try {
    writeEntry(launch, io);
  } catch (e) {
    return { ok: false, via: 'config', error: e.message };
  }
  return { ok: true, via: 'config' };
}

const defaultIo = () => ({
  home: os.homedir(),
  exists: (p) => fs.existsSync(p),
  // null when there is no such file; any other failure throws.
  readFile: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
  writeFile: (p, text) => fs.writeFileSync(p, text),
  copyFile: (from, to) => fs.copyFileSync(from, to),
  mkdir: (d) => fs.mkdirSync(d, { recursive: true }),
  run: (file, args, { timeout }) => new Promise((resolve) => {
    execFile(file, args, { timeout }, (err, stdout, stderr) => resolve({
      code: err ? (typeof err.code === 'number' ? err.code : 127) : 0,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
    }));
  }),
});
