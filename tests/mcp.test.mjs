// ClearDay's MCP side: the tools against the file backend, the app socket
// bridge, and the stdio server end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { callTool, TOOLS } from '../src/mcp/tools.mjs';
import { fileBackend, appBackend, openBackend } from '../src/mcp/backend.mjs';
import { startBridge } from '../src/main/bridge.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clearday-mcp-'));

test('tools: add, list, update, search, delete through the file', async () => {
  const dir = tmp();
  const b = fileBackend(dir);
  const add = await callTool('add_task', { text: 'Book the venue', priority: 'high', notes: 'Call Dana' }, b);
  assert.equal(add.data.status, 'todo');
  assert.equal(add.data.priority, 'high');
  assert.equal(add.data.notes, 'Call Dana');
  await callTool('add_task', { text: 'Brand guidelines v2', list: 'ongoing', status: 'in_progress' }, b);

  const all = await callTool('list_tasks', {}, b);
  assert.equal(all.data.length, 2);
  assert.match(all.text, /Today \(1\)[\s\S]*Book the venue[\s\S]*Ongoing \(1\)[\s\S]*Brand guidelines v2/);
  assert.equal((await callTool('list_tasks', { list: 'ongoing' }, b)).data.length, 1);

  const id = add.data.id.slice(0, 8);   // a short id is enough
  const up = await callTool('update_task', { id, status: 'done', list: 'ongoing' }, b);
  assert.equal(up.data.status, 'done');
  assert.equal(up.data.list, 'ongoing');

  assert.equal((await callTool('search_tasks', { query: 'dana' }, b)).data.length, 1);   // in notes
  await callTool('delete_task', { id }, b);
  assert.equal((await callTool('list_tasks', {}, b)).data.length, 1);

  // The file is the app's own format.
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
  assert.equal(file.schemaVersion, 1);
  assert.equal(file.tasks.filter((t) => t.deletedAt).length, 1);
});

test('tools: bad input is refused with a reason', async () => {
  const b = fileBackend(tmp());
  await assert.rejects(callTool('add_task', { text: '  ' }, b), /text is required/);
  await assert.rejects(callTool('add_task', { text: 'x', status: 'later' }, b), /status must be one of/);
  await assert.rejects(callTool('update_task', { id: 'nope' }, b), /no task with id/);
  await assert.rejects(callTool('frobnicate', {}, b), /unknown tool/);
  assert.deepEqual(TOOLS.map((t) => t.name), ['list_tasks', 'add_task', 'update_task', 'delete_task', 'search_tasks']);
});

test('bridge: the running app answers over its socket, and openBackend picks it', async () => {
  const dir = tmp();
  const sock = path.join(dir, 'clearday.sock');
  const tasks = [];
  let changes = 0;
  const stop = startBridge(sock, {
    list: () => tasks,
    create: (f) => { const t = { id: `t${tasks.length + 1}`, text: f.text, status: f.status || 'todo', list: f.list || 'today', priority: null, notes: '' }; tasks.push(t); changes++; return t; },
    update: (id, p) => { const t = tasks.find((x) => x.id === id); Object.assign(t, p); changes++; return t; },
    remove: (id) => { tasks.splice(tasks.findIndex((x) => x.id === id), 1); changes++; return {}; },
  });
  await new Promise((r) => setTimeout(r, 50));
  const b = await openBackend(dir);
  assert.equal(b.kind, 'app');
  await callTool('add_task', { text: 'From Claude' }, b);
  await callTool('update_task', { id: 't1', status: 'in_progress' }, b);
  assert.equal(tasks[0].status, 'in_progress');
  assert.equal(changes, 2);
  b.close();
  stop();
  assert.equal((await openBackend(dir)).kind, 'file');   // app gone: the file
});

test('server: speaks MCP over stdio', async () => {
  const dir = tmp();
  const proc = spawn(process.execPath, ['src/mcp/server.mjs'], { env: { ...process.env, CLEARDAY_USER_DATA: dir } });
  const replies = new Map();
  let buf = '';
  proc.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); replies.set(m.id, m); }
  });
  const ask = async (id, method, params) => {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let n = 0; n < 100 && !replies.has(id); n++) await new Promise((r) => setTimeout(r, 20));
    return replies.get(id);
  };
  const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'clearday');
  assert.ok(init.result.capabilities.tools);
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await ask(2, 'tools/list', {});
  assert.equal(list.result.tools.length, 5);
  const add = await ask(3, 'tools/call', { name: 'add_task', arguments: { text: 'Ship 0.6.0' } });
  assert.match(add.result.content[0].text, /Ship 0\.6\.0/);
  const bad = await ask(4, 'tools/call', { name: 'add_task', arguments: {} });
  assert.equal(bad.result.isError, true);
  const nope = await ask(5, 'no/such', {});
  assert.equal(nope.error.code, -32601);
  proc.kill();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8')).tasks[0].text, 'Ship 0.6.0');
});

test('tools: Work and Personal are separate boards', async () => {
  const b = fileBackend(tmp());
  const w = await callTool('add_task', { text: 'Send the quote' }, b);
  assert.equal(w.data.space, 'work');
  const p = await callTool('add_task', { text: 'Book the dentist', space: 'personal', list: 'ongoing' }, b);
  assert.equal(p.data.space, 'personal');
  assert.match(p.text, /Added to Personal · Ongoing/);

  const all = await callTool('list_tasks', {}, b);
  assert.match(all.text, /Work · Today \(1\)[\s\S]*Send the quote[\s\S]*Personal · Ongoing \(1\)[\s\S]*Book the dentist/);
  assert.deepEqual((await callTool('list_tasks', { space: 'personal' }, b)).data.map((t) => t.text), ['Book the dentist']);
  assert.equal((await callTool('list_tasks', { space: 'work' }, b)).data.length, 1);

  const moved = await callTool('update_task', { id: w.data.id, space: 'personal' }, b);
  assert.equal(moved.data.space, 'personal');
  assert.match(moved.text, /moved to Personal · Today/);
  assert.match((await callTool('search_tasks', { query: 'quote' }, b)).text, /Personal · Today/);
  await assert.rejects(callTool('add_task', { text: 'x', space: 'home' }, b), /space must be one of/);

  // With nothing personal, the Personal board is left out of a full listing.
  const only = fileBackend(tmp());
  await callTool('add_task', { text: 'Only work' }, only);
  assert.doesNotMatch((await callTool('list_tasks', {}, only)).text, /Personal/);
});

test('tools: due dates', async () => {
  const b = fileBackend(tmp());
  const now = new Date(2026, 10, 22, 9).getTime();   // Sun 22 Nov 2026, local
  const a = await callTool('add_task', { text: 'Send the quote', due: '2026-11-27' }, b, now);
  assert.equal(a.data.due, '2026-11-27');
  await callTool('add_task', { text: 'Renew the domain', due: '2026-11-18' }, b, now);
  const list = await callTool('list_tasks', {}, b, now);
  assert.match(list.text, /^Today is Sun 22 Nov 2026\./);
  assert.match(list.text, /Send the quote · To Do · due 2026-11-27 \(Fri\)/);
  assert.match(list.text, /Renew the domain · To Do · due 2026-11-18 \(late\)/);
  // A finished task is never late: Claude shouldn't report it as overdue.
  await callTool('add_task', { text: 'Pay the invoice', due: '2026-11-18', status: 'done' }, b, now);
  assert.match((await callTool('list_tasks', {}, b, now)).text, /Pay the invoice · Done · due 2026-11-18 \(Wed\)/);
  const id = a.data.id.slice(0, 8);
  assert.equal((await callTool('update_task', { id, due: '2026-12-04' }, b, now)).data.due, '2026-12-04');
  assert.equal((await callTool('update_task', { id, due: 'none' }, b, now)).data.due, null);
  await assert.rejects(callTool('add_task', { text: 'x', due: 'Friday' }, b, now), /due must be a date as YYYY-MM-DD/);
  await assert.rejects(callTool('update_task', { id, due: '' }, b, now), /due must be a date as YYYY-MM-DD, or "none"/);
  await assert.rejects(callTool('update_task', { id, due: '2026-02-30' }, b, now), /YYYY-MM-DD/);
  assert.ok(TOOLS.find((t) => t.name === 'add_task').inputSchema.properties.due);
  assert.ok(TOOLS.find((t) => t.name === 'update_task').inputSchema.properties.due);
});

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
