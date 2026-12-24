'use strict';
// node --test test/   - unit tests against a fake Leantime JSON-RPC (no network). Live run: /workspace/platforms/sidecar-instances/qa/plans/leantime.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const kit = require('../src/lib/servio-sidecar-kit');
const { createApp } = require('../src/index');
const { v, text, scrubSecrets, METHODS } = require('../src/services/leantimeApi');
const { tools } = require('../src/tools');
const { testUsers, listen, token, call } = require('./helpers');

const KEY = 'lt_user_secretkey123'; const SECRET = 'sk_live_ZZZZ1111AAAA2222';
const seen = [];
const PROJECTS = [{ id: 1, name: 'Alpha', details: '<p>Core</p>', clientId: 9, clientName: 'Acme', dollarBudget: 5000, hourBudget: '100', type: 'project', modified: '2026-12-01 10:00:00' }, { id: 2, name: 'Omega', details: 'Ops', clientId: 9, clientName: 'Acme', dollarBudget: 1, hourBudget: '0', type: 'project' }];
const TK = (id, project, extra = {}) => ({ id, headline: `Task ${id}`, description: `<p>Body ${id} api_key=${SECRET}</p>`, projectId: project, projectName: project === 1 ? 'Alpha' : project === 2 ? 'Omega' : 'Gamma', type: 'task', status: 3, priority: '3', editorId: '3', editorFirstname: 'Dana', editorLastname: 'Dev', tags: 'ui', date: '2026-12-01 10:00:00', modified: '2026-12-10 10:00:00', dateToFinish: '0000-00-00 00:00:00', bookedHours: '1.50', planHours: 2, hourRemaining: 0, ...extra });
const TICKETS = [TK(1, 1), TK(2, 1, { status: 0, headline: 'Lockfile upgrade', description: '<p>Zebra crossing</p>' }), TK(3, 1, { editorId: '0', editorFirstname: null, editorLastname: null, dateToFinish: '2020-01-01 00:00:00' }), TK(11, 2), TK(21, 3)];
function upstream(writeCapable = false) {
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}; seen.push({ method: req.method, url: req.url, key: req.headers['x-api-key'], rpc: body.method, params: body.params });
      const send = (result, error) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(error ? { jsonrpc: '2.0', error, id: body.id } : { jsonrpc: '2.0', result, id: body.id })); };
      if (req.headers['x-api-key'] !== KEY) { res.writeHead(401); return res.end('{}'); }
      const m = String(body.method || '').replace('leantime.rpc.', ''); const p = body.params || {};
      const denied = { code: -32001, message: 'You are not allowed to perform this action.', data: null };
      if (m === 'Projects.Projects.getProjectsUserHasAccessTo') return send(PROJECTS);
      if (m === 'Tickets.Tickets.addTicket') return writeCapable ? send({ msg: 'notifications.ticket_save_error_no_headline', type: 'error' }) : send(null, denied);
      if (m === 'Api.Config.getSystemInfo') return send({ version: '3.18.0', enabledPlugins: [] });
      if (m === 'Projects.Projects.getProject') return PROJECTS.some((x) => x.id === p.id) ? send(PROJECTS.find((x) => x.id === p.id)) : send(null, denied);
      if (m === 'Projects.Projects.getProjectProgress') return send({ percent: 25, plannedCompletionDate: '2027-01-31', estimatedCompletionDate: 'Complete more To-Dos to see that!', estimatedCompletionState: 'needs_more_data' });
      if (m === 'Projects.Projects.getUsersAssignedToProject') return send([{ id: 3, firstname: 'Dana', lastname: 'Dev', username: 'dana@corp.example.test', jobTitle: 'Dev', role: '20', status: 'a' }]);
      if (m === 'Tickets.Tickets.getTicketTypes') return send(['task', 'subtask', 'story', 'bug']);
      if (m === 'Tickets.Tickets.getStatusLabels') return send({ 0: { name: 'Done', statusType: 'DONE' }, 3: { name: 'New', statusType: 'NEW' }, 4: { name: 'In Progress', statusType: 'INPROGRESS' } });
      if (m === 'Tickets.Tickets.getAll') return send(TICKETS.filter((t) => t.projectId === p.searchCriteria.currentProject));
      if (m === 'Tickets.Tickets.getTicket') { const t = TICKETS.find((x) => x.id === p.id); return send(t ? { ...t, userId: 2, userFirstname: 'Seed', userLastname: 'Owner', collaborators: [] } : false); }
      if (m === 'Comments.Comments.getComments') return p.entityId === 21 ? send(null, denied) : send([{ id: 1, firstname: 'A', lastname: 'B', userId: 2, text: `<p>note token=${SECRET}</p>`, date: '2026-12-02 10:00:00', commentParent: 0 }]);
      if (m === 'Timesheets.Timesheets.getSumLoggedHoursForTicket') return send(4.5);
      if (m === 'Tickets.TicketHistory.getTicketHistory') return send([{ id: 1, userId: 2, userName: 'Seed Owner', dateModified: '2026-12-03 10:00:00', fieldLabel: 'Status', oldValue: 'New', newValue: 'Done', isDescriptionChange: false }]);
      return send(null, { code: -32601, message: 'Method not found' });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function setup(extra = {}, writeCapable = false) {
  const up = await upstream(writeCapable); seen.length = 0;
  const upstreamEnv = { LEANTIME_URL: up.url, LEANTIME_API_KEY: KEY, LEANTIME_HIDDEN_PROJECTS: 'Omega', ...extra };
  const app = createApp({ upstreamEnv, env: {}, dataDir: null, users: testUsers(kit), clients: kit.loadClients({}) });
  const s = await listen(app); const tok = await token(s.base, { user: 'reader', scope: 'read' });
  return { up, s, tok, close: () => { s.srv.close(); up.srv.close(); } };
}
const run = async (x, name, body) => { const r = await call(x.s.base, `leantime.${name}`, x.tok, body); return { status: r.status, text: await r.text() }; };
const data = (r) => JSON.parse(r.text).data;

test('manifest: 21 read-only tools, every tool read scope', () => {
  const t = tools({});
  assert.strictEqual(t.length, 21);
  for (const x of t) { assert.strictEqual(x.required_scope, 'read'); assert.strictEqual(x.input_schema.additionalProperties, false); assert.ok(x.annotations.readOnlyHint); assert.ok(/^leantime\.(get|list|search)[A-Z]/.test(x.name)); }
  for (const m of METHODS) assert.ok(!/\.(add|create|update|upsert|delete|del|patch|log|punch|set|save|clear|plan|remove|import|upload)/.test(m.replace(/^.*\.([^.]+)$/, '.$1')), `${m} looks like a write`);
});

test('text helpers', () => {
  assert.strictEqual(text('<p>a &amp; b</p><p>c</p>'), 'a & b\nc');
  assert.ok(!scrubSecrets(`x api_key=${SECRET} y Bearer abcdefgh12345 z https://u:pw@h/`).match(/sk_live|abcdefgh|u:pw/));
  for (const bad of [0, -1, 1.5, '1;2', 'a', null, [1], 2147483648]) assert.throws(() => v.id(bad, 'x'));
});

test('read tools: no e-mail, no money, no secrets; hidden project and outside tasks answer not found', async () => {
  const x = await setup();
  try {
    const out = [];
    for (const [n, b] of [['getServerInfo', {}], ['listProjects', {}], ['getProject', { project_id: 1 }], ['listProjectMembers', { project_id: 1 }], ['listTasks', {}], ['getTask', { task_id: 1 }], ['listTaskComments', { task_id: 1 }], ['getTaskHistory', { task_id: 1 }], ['getTaskHours', { task_id: 1 }],
      ['getProjectSummary', { project_id: 1 }], ['getTaskStatistics', {}], ['listOverdueTasks', {}], ['listRecentTasks', { days: 365 }], ['listStaleTasks', { days: 1 }], ['listUnassignedTasks', {}], ['searchTasks', { query: 'task' }], ['getEnumerations', {}]]) {
      const r = await run(x, n, b); assert.strictEqual(r.status, 200, `${n}: ${r.text}`); out.push(r.text);
    }
    const all = out.join('\n');
    assert.ok(!/example\.test|dollar|5000/.test(all), 'e-mail / money leaked');
    assert.ok(!all.includes(SECRET), 'secret leaked');
    assert.ok(!/Omega|Task 11|Task 21|Gamma/.test(all), 'hidden / foreign project leaked');
    assert.strictEqual(data({ text: out[1] }).total, 1);
    for (const [n, b] of [['getTask', { task_id: 11 }], ['getTask', { task_id: 21 }], ['getTask', { task_id: 99 }], ['getProject', { project_id: 2 }], ['getProject', { project_id: 3 }], ['listTaskComments', { task_id: 21 }], ['listTasks', { project_id: 2 }], ['getMilestone', { milestone_id: 1 }]]) {
      const r = await run(x, n, b); assert.strictEqual(r.status, 404, `${n} ${JSON.stringify(b)} -> ${r.status}`); assert.strictEqual(JSON.parse(r.text).code, 'not_found');
    }
  } finally { x.close(); }
});

test('filters and search work on returned fields only; paging; overdue; unassigned', async () => {
  const x = await setup();
  try {
    assert.strictEqual(data(await run(x, 'listTasks', { status: 'done' })).total, 1);
    assert.strictEqual(data(await run(x, 'listTasks', { open_only: true })).total, 2);
    assert.strictEqual(data(await run(x, 'listTasks', { assignee: 'dana dev' })).total, 2);
    assert.strictEqual(data(await run(x, 'listTasks', { page: 2, page_size: 2 })).count, 1);
    assert.strictEqual(data(await run(x, 'searchTasks', { query: 'zebra' })).total, 1, 'description is searched');
    assert.strictEqual(data(await run(x, 'searchTasks', { query: 'Omega' })).total, 0);
    assert.ok(!(await run(x, 'searchTasks', { query: SECRET })).text.includes(SECRET));
    assert.deepStrictEqual(data(await run(x, 'listOverdueTasks', {})).tasks.map((t) => t.id), [3]);
    assert.deepStrictEqual(data(await run(x, 'listUnassignedTasks', {})).tasks.map((t) => t.id), [3]);
  } finally { x.close(); }
});

test('credential guard: a write-capable key is refused by every tool (harmless probe)', async () => {
  const x = await setup({}, true);
  try {
    for (const n of ['getServerInfo', 'listProjects', 'listTasks']) { const r = await run(x, n, {}); assert.strictEqual(r.status, 403, n); assert.strictEqual(JSON.parse(r.text).code, 'forbidden'); assert.ok(/Read Only/.test(r.text)); }
    const probe = seen.filter((s) => s.rpc === 'leantime.rpc.Tickets.Tickets.addTicket'); assert.ok(probe.length >= 1);
    for (const s of probe) assert.deepStrictEqual(s.params, { values: { projectId: 1 } }, 'the probe never carries a headline');
  } finally { x.close(); }
  const y = await setup({ LEANTIME_ALLOW_WRITE_CAPABLE_KEY: '1' }, true);
  try { assert.strictEqual((await run(y, 'getServerInfo', {})).status, 200); } finally { y.close(); }
});

test('only allow-listed read methods, the key only as header, never wiki / users / clients / timesheet lists', async () => {
  const x = await setup();
  try {
    await run(x, 'getTask', { task_id: 1 }); await run(x, 'listTasks', {}); await run(x, 'listProjectMembers', { project_id: 1 });
    assert.ok(seen.length > 4);
    for (const r of seen) { assert.strictEqual(r.method, 'POST'); assert.strictEqual(r.key, KEY); assert.ok(r.url === '/api/jsonrpc'); const m = r.rpc.replace('leantime.rpc.', ''); assert.ok(METHODS.has(m) || m === 'Tickets.Tickets.addTicket', m); }
    assert.ok(!seen.some((r) => /Wiki|Clients|Users\.Users|Timesheets\.Timesheets\.(getAll|logTime)/.test(r.rpc)));
  } finally { x.close(); }
});

test('injection and bounds are refused with 422 before any upstream call', async () => {
  const x = await setup();
  try {
    seen.length = 0;
    for (const [n, b] of [['getTask', { task_id: '../x' }], ['getTask', { task_id: 0 }], ['getTask', {}], ['getProject', { project_id: '1;DROP' }], ['listTasks', { page_size: 101 }], ['listTasks', { page: 0 }], ['listTasks', { open_only: 'yes' }], ['listTasks', { sort: 'x' }], ['searchTasks', { query: 'a' }],
      ['searchTasks', { query: 'x'.repeat(101) }], ['listRecentTasks', { days: 0 }], ['listStaleTasks', { days: 9999 }], ['getServerInfo', { evil: 1 }], ['listTasks', { status: 'a\u0000b' }], ['getMilestone', { milestone_id: -1 }]]) {
      const r = await run(x, n, b); assert.strictEqual(r.status, 422, `${n} ${JSON.stringify(b)} -> ${r.status}`);
    }
    assert.strictEqual(seen.length, 0, 'nothing may reach the upstream: ' + seen.map((s) => s.rpc).join(' '));
  } finally { x.close(); }
});
