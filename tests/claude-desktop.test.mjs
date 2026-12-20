import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_BINARY, desktopPaths, findExtension, desktopStatus, withoutEntry, tidyDesktop, connectDesktop } from '../src/main/claude-desktop.mjs';
import { TOOLS } from '../src/mcp/tools.mjs';

const HOME = '/Users/a';
const P = desktopPaths(HOME);
const BUNDLE = '/Applications/ClearDay.app/Contents/Resources/ClearDay.mcpb';
const SERVER = '/Applications/ClearDay.app/Contents/Resources/app.asar.unpacked/src/mcp/server.mjs';
const LAUNCH = { command: APP_BINARY, args: [SERVER], env: { ELECTRON_RUN_AS_NODE: '1' } };
const ELSEWHERE = { ...LAUNCH, command: '/Users/a/Downloads/ClearDay.app/Contents/MacOS/ClearDay' };
const EXT_ID = 'local.mcpb.noam-elyasim.clearday';

const installs = (enabled = true, name = 'clearday') => ({
  [P.installs]: JSON.stringify({ extensions: { 'ant.dir.other': { manifest: { name: 'Other' } }, [EXT_ID]: { manifest: { name } } } }),
  [P.settings(EXT_ID)]: JSON.stringify({ isEnabled: enabled }),
});
const config = (servers) => ({ [P.config]: JSON.stringify({ mcpServers: servers, preferences: { x: 1 } }, null, 2) });

// A Mac in memory: files, folders, and what was run.
function fakeIo({ files = {}, dirs = [P.dir], result = { code: 0 } } = {}) {
  const io = {
    home: HOME,
    files: { ...files, [BUNDLE]: 'zip' },
    dirs: new Set(dirs),
    runs: [], writes: [], copies: [],
    exists: (p) => p in io.files || io.dirs.has(p),
    readFile: (p) => (p in io.files ? io.files[p] : null),
    writeFile: (p, text) => { io.writes.push(p); io.files[p] = text; },
    copyFile: (from, to) => { io.copies.push([from, to]); io.files[to] = io.files[from]; },
    mkdir: (d) => { io.dirs.add(d); },
    run: async (file, args, opts) => { io.runs.push({ file, args, opts }); return result; },
  };
  return io;
}
const servers = (io) => JSON.parse(io.files[P.config]).mcpServers;

test('findExtension finds ClearDay by its manifest name, and whether it is on', () => {
  assert.deepEqual(findExtension(fakeIo({ files: installs(true) })), { id: EXT_ID, enabled: true });
  assert.deepEqual(findExtension(fakeIo({ files: installs(false) })), { id: EXT_ID, enabled: false });
  assert.equal(findExtension(fakeIo({ files: installs(true, 'other') })), null);
  assert.equal(findExtension(fakeIo()), null);
  assert.equal(findExtension(fakeIo({ files: { [P.installs]: 'not json' } })), null);
});

test('findExtension reads the manifest from the extension\'s folder when the list has none', () => {
  // How Claude Desktop records an extension installed from a .mcpb file.
  const files = {
    [P.installs]: JSON.stringify({ extensions: { [EXT_ID]: { id: EXT_ID, hash: 'h', source: 'local' } } }),
    [P.manifest(EXT_ID)]: JSON.stringify({ name: 'clearday' }),
  };
  assert.deepEqual(findExtension(fakeIo({ files })), { id: EXT_ID, enabled: true }, 'no settings file: on');
  assert.equal(findExtension(fakeIo({ files: { [P.installs]: files[P.installs] } })), null, 'no manifest anywhere');
});

test('status: the extension, the older entry, or neither', () => {
  assert.deepEqual(desktopStatus(LAUNCH, BUNDLE, fakeIo({ files: installs() })),
    { installed: true, connected: true, via: 'extension', off: false, upgrade: false });
  assert.deepEqual(desktopStatus(LAUNCH, BUNDLE, fakeIo({ files: config({ clearday: LAUNCH }) })),
    { installed: true, connected: true, via: 'config', off: false, upgrade: true });
  assert.deepEqual(desktopStatus(LAUNCH, BUNDLE, fakeIo()),
    { installed: true, connected: false, via: null, off: false, upgrade: false });
  assert.equal(desktopStatus(LAUNCH, BUNDLE, fakeIo({ dirs: [] })).installed, false);
});

test('status: a switched-off extension is not a connection, and offers no upgrade', () => {
  assert.deepEqual(desktopStatus(LAUNCH, BUNDLE, fakeIo({ files: installs(false) })),
    { installed: true, connected: false, via: null, off: true, upgrade: false });
  const both = fakeIo({ files: { ...installs(false), ...config({ clearday: LAUNCH }) } });
  assert.deepEqual(desktopStatus(LAUNCH, BUNDLE, both), { installed: true, connected: true, via: 'config', off: true, upgrade: false });
});

test('status: no upgrade outside /Applications or without the bundle', () => {
  const io = fakeIo({ files: config({ clearday: ELSEWHERE }) });
  assert.equal(desktopStatus(ELSEWHERE, BUNDLE, io).upgrade, false);
  assert.equal(desktopStatus(LAUNCH, null, fakeIo({ files: config({ clearday: LAUNCH }) })).upgrade, false);
});

test('withoutEntry takes out only ClearDay', () => {
  assert.deepEqual(withoutEntry({ mcpServers: { clearday: LAUNCH, other: { command: 'x' } }, a: 1 }), { mcpServers: { other: { command: 'x' } }, a: 1 });
  assert.equal(withoutEntry({ mcpServers: { other: {} } }), null);
  assert.equal(withoutEntry(null), null);
});

test('tidy removes the older entry once the extension is on, keeping a copy', () => {
  const io = fakeIo({ files: { ...installs(true), ...config({ other: { command: 'x' }, clearday: LAUNCH }) } });
  const before = io.files[P.config];
  assert.equal(tidyDesktop(io), true);
  assert.deepEqual(servers(io), { other: { command: 'x' } });
  assert.deepEqual(JSON.parse(io.files[P.config]).preferences, { x: 1 });
  assert.equal(io.files[`${P.config}.before-clearday`], before);
  assert.equal(tidyDesktop(io), false, 'nothing left to remove');
});

test('tidy leaves the entry while the extension is missing or switched off', () => {
  for (const files of [config({ clearday: LAUNCH }), { ...installs(false), ...config({ clearday: LAUNCH }) }]) {
    const io = fakeIo({ files });
    assert.equal(tidyDesktop(io), false);
    assert.deepEqual(io.writes, []);
  }
});

test('tidy leaves an entry that starts some other ClearDay', () => {
  const io = fakeIo({ files: { ...installs(true), ...config({ clearday: ELSEWHERE }) } });
  assert.equal(tidyDesktop(io), false);
  assert.deepEqual(io.writes, []);
});

test('connect opens the extension in Claude Desktop', async () => {
  const io = fakeIo({ files: config({ other: { command: 'x' } }) });
  assert.deepEqual(await connectDesktop(LAUNCH, BUNDLE, io), { ok: true, via: 'extension' });
  assert.deepEqual(io.runs.map((r) => [r.file, r.args]), [['/usr/bin/open', ['-b', 'com.anthropic.claudefordesktop', BUNDLE]]]);
  assert.deepEqual(io.writes, [], 'the config is left alone');
});

test('connect writes the older entry outside /Applications, keeping a copy', async () => {
  const io = fakeIo({ files: config({ other: { command: 'x' } }) });
  assert.deepEqual(await connectDesktop(ELSEWHERE, BUNDLE, io), { ok: true, via: 'config' });
  assert.deepEqual(io.runs, []);
  assert.deepEqual(servers(io), { other: { command: 'x' }, clearday: ELSEWHERE });
  assert.deepEqual(io.copies, [[P.config, `${P.config}.before-clearday`]]);
});

test('connect falls back to the entry when Claude cannot open the extension', async () => {
  const io = fakeIo({ result: { code: 1 } });
  assert.deepEqual(await connectDesktop(LAUNCH, BUNDLE, io), { ok: true, via: 'config' });
  assert.deepEqual(servers(io), { clearday: LAUNCH });
  assert.deepEqual(io.copies, [], 'no file to copy');
});

test('connect says so when the entry cannot be written', async () => {
  const io = fakeIo();
  io.writeFile = () => { throw new Error('the disk is full'); };
  assert.deepEqual(await connectDesktop(ELSEWHERE, BUNDLE, io), { ok: false, via: 'config', error: 'the disk is full' });
});

// The extension and the app must agree on where the server lives.
test('the extension runs the server inside /Applications/ClearDay.app', () => {
  const root = path.join(import.meta.dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'mcpb', 'manifest.json'), 'utf8'));
  assert.equal(manifest.name, 'clearday');
  assert.equal(manifest.icon, 'icon.png');
  assert.equal(manifest.server.mcp_config.command, APP_BINARY);
  assert.deepEqual(manifest.server.mcp_config.args, [`\${__dirname}/${manifest.server.entry_point}`]);
  assert.deepEqual(manifest.server.mcp_config.env, { ELECTRON_RUN_AS_NODE: '1' });
  const entry = fs.readFileSync(path.join(root, 'mcpb', manifest.server.entry_point), 'utf8');
  assert.ok(entry.includes(`'${SERVER}'`), 'the entry point loads the app\'s server');
  assert.deepEqual(manifest.tools.map((t) => t.name).sort(), TOOLS.map((t) => t.name).sort());
});
