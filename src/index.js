const express = require('express');
const fetch = require('node-fetch');

/**
 * Leantime sidecar over the JSON-RPC API. Verified gotchas from source:
 *  - Single endpoint POST /api/jsonrpc. Auth is the header "x-api-key: <key>"
 *    (format lt_{user}_{key}) — NOT Authorization/Bearer. There is NO general
 *    REST API (the old REST controllers were removed).
 *  - Method naming is leantime.rpc.{Module}.{Service}.{method} in StudlyCase
 *    (e.g. leantime.rpc.Tickets.Tickets.getAll). Only methods tagged @api are
 *    exposed.
 *  - Envelope {jsonrpc,result,id} / {jsonrpc,error,id}. HTTP is always 200 except
 *    a missing/bad key (401) — JSON-RPC errors come back inside a 200.
 *  - addTicket params are DIRECT (headline/type/projectId/...), NOT wrapped in a
 *    "values" object. updateTicket requires `id`.
 *  - Timesheets.getAll REQUIRES dateFrom + dateTo.
 *  - logTime nests the time fields under a `params` object.
 *  - getComments takes {module:"tickets", entityId}.
 *
 * Env:
 *   LEANTIME_BASE_URL   e.g. https://leantime.example.com  (we add /api/jsonrpc)
 *   LEANTIME_API_KEY    the API key (lt_user_key)
 */
function endpoint() {
  const u = process.env.LEANTIME_BASE_URL;
  if (!u) throw new Error('LEANTIME_BASE_URL not set');
  const base = u.replace(/\/$/, '');
  return base.endsWith('/api/jsonrpc') ? base : `${base}/api/jsonrpc`;
}
function apiKey() {
  const k = process.env.LEANTIME_API_KEY;
  if (!k) throw new Error('LEANTIME_API_KEY not set');
  return k;
}

let rpcId = 0;
async function rpc(method, params) {
  const body = { jsonrpc: '2.0', method, id: ++rpcId };
  if (params !== undefined) body.params = params;
  const res = await fetch(endpoint(), { method: 'POST', headers: { 'x-api-key': apiKey(), 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = null; }
  if (res.status === 401) { const e = new Error('Leantime auth failed (x-api-key)'); e.statusCode = 401; e.code = 'leantime_auth'; throw e; }
  if (!res.ok && !json) { const e = new Error(`Leantime ${res.status}`); e.statusCode = res.status; e.code = 'leantime_error'; throw e; }
  if (json && json.error) { const e = new Error(json.error.message || `RPC error ${json.error.code}`); e.statusCode = 400; e.code = 'leantime_rpc_error'; throw e; }
  return json ? json.result : undefined;
}

const tools = [
  {
    name: 'leantime.listProjects',
    description: 'List all projects.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: () => rpc('leantime.rpc.Projects.Projects.getAll', {}),
  },
  {
    name: 'leantime.getProject',
    description: 'Get a project by id.',
    input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Projects.Projects.getProject', { id: p.id }),
  },
  {
    name: 'leantime.listTasks',
    description: 'List tasks/tickets. Optional searchCriteria {currentProject, status, type}.',
    input_schema: { type: 'object', properties: { currentProject: { type: 'integer' }, status: { type: 'string' }, type: { type: 'string' } } },
    required_scope: 'read',
    handler: (p) => { const sc = {}; for (const k of ['currentProject', 'status', 'type']) if (p[k] !== undefined) sc[k] = p[k]; return rpc('leantime.rpc.Tickets.Tickets.getAll', { searchCriteria: sc }); },
  },
  {
    name: 'leantime.getTask',
    description: 'Get a task/ticket by id.',
    input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Tickets.Tickets.getTicket', { id: p.id }),
  },
  {
    name: 'leantime.createTask',
    description: 'Create a task/ticket. Params are direct (NOT wrapped in values). headline + projectId required.',
    input_schema: { type: 'object', required: ['headline', 'projectId'], properties: { headline: { type: 'string' }, projectId: { type: 'integer' }, type: { type: 'string' }, description: { type: 'string' }, editorId: { type: 'integer' }, priority: { type: 'string' }, status: { type: 'integer' }, dateToFinish: { type: 'string' } } },
    required_scope: 'write',
    handler: (p) => { const v = { headline: p.headline, projectId: p.projectId, type: p.type || 'task' }; for (const k of ['description', 'editorId', 'priority', 'status', 'dateToFinish']) if (p[k] !== undefined) v[k] = p[k]; return rpc('leantime.rpc.Tickets.Tickets.addTicket', v); },
  },
  {
    name: 'leantime.updateTask',
    description: 'Update a task/ticket. id required; send only the fields to change.',
    input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, headline: { type: 'string' }, description: { type: 'string' }, status: { type: 'integer' }, priority: { type: 'string' } } },
    required_scope: 'write',
    handler: (p) => { const v = { id: p.id }; for (const k of ['headline', 'description', 'status', 'priority']) if (p[k] !== undefined) v[k] = p[k]; return rpc('leantime.rpc.Tickets.Tickets.updateTicket', v); },
  },
  {
    name: 'leantime.listMilestones',
    description: 'List milestones of a project.',
    input_schema: { type: 'object', required: ['currentProject'], properties: { currentProject: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Tickets.Tickets.getAllMilestones', { searchCriteria: { currentProject: p.currentProject } }),
  },
  {
    name: 'leantime.listUsers',
    description: 'List all users.',
    input_schema: { type: 'object', properties: { activeOnly: { type: 'boolean' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Users.Users.getAll', { activeOnly: p.activeOnly === undefined ? false : p.activeOnly }),
  },
  {
    name: 'leantime.getUser',
    description: 'Get a user by id.',
    input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Users.Users.getUser', { id: p.id }),
  },
  {
    name: 'leantime.listClients',
    description: 'List all clients.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: () => rpc('leantime.rpc.Clients.Clients.getAll', {}),
  },
  {
    name: 'leantime.getTimesheets',
    description: 'Get timesheets. dateFrom + dateTo (YYYY-MM-DD) REQUIRED.',
    input_schema: { type: 'object', required: ['dateFrom', 'dateTo'], properties: { dateFrom: { type: 'string' }, dateTo: { type: 'string' }, projectId: { type: 'integer' }, kind: { type: 'string' }, userId: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Timesheets.Timesheets.getAll', { dateFrom: p.dateFrom, dateTo: p.dateTo, projectId: p.projectId == null ? -1 : p.projectId, kind: p.kind || 'all', userId: p.userId == null ? null : p.userId }),
  },
  {
    name: 'leantime.logTime',
    description: 'Log time on a ticket. Time fields nest under params {hours,date,kind,description}.',
    input_schema: { type: 'object', required: ['ticketId', 'hours', 'date'], properties: { ticketId: { type: 'integer' }, hours: { type: 'number' }, date: { type: 'string' }, kind: { type: 'string' }, description: { type: 'string' } } },
    required_scope: 'write',
    handler: (p) => rpc('leantime.rpc.Timesheets.Timesheets.logTime', { ticketId: p.ticketId, params: { hours: p.hours, date: p.date, kind: p.kind || 'GENERAL_BILLABLE', description: p.description } }),
  },
  {
    name: 'leantime.listComments',
    description: 'List comments of a ticket.',
    input_schema: { type: 'object', required: ['entityId'], properties: { entityId: { type: 'integer' }, module: { type: 'string' } } },
    required_scope: 'read',
    handler: (p) => rpc('leantime.rpc.Comments.Comments.getComments', { module: p.module || 'tickets', entityId: p.entityId }),
  },
];

function loadPro() {
  try {
    const Pro = require('leantime-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ rpc }) : (Array.isArray(Pro) ? Pro : []);
  } catch (_e) { return []; }
}

function buildManifest(all) {
  return {
    protocol: 'servio/1.0',
    plugin: { slug: 'leantime-ai-connect', name: 'Leantime AI Connect', version: require('../package.json').version },
    tools: all.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, required_scope: t.required_scope })),
  };
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  const all = [...tools, ...loadPro()];
  const byName = Object.fromEntries(all.map((t) => [t.name, t]));
  app.get('/api/aiconnect-manifest', (req, res) => res.json(buildManifest(all)));
  app.post('/api/aiconnect-tools/:name', async (req, res) => {
    const t = byName[req.params.name];
    if (!t) return res.status(404).json({ success: false, code: 'not_found', error: 'Tool not found' });
    try { res.json({ success: true, data: await t.handler(req.body || {}) }); }
    catch (err) { res.status(err.statusCode || 500).json({ success: false, code: err.code || 'error', error: err.message }); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, tools: all.length }));
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3206);
  createApp().listen(port, '0.0.0.0', () => console.log(`Leantime AI Connect on ${port}`));
}

module.exports = { createApp, rpc, tools };
