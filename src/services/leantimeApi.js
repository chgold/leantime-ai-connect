'use strict';
/**
 * Leantime upstream client (Leantime 3.x JSON-RPC, POST /api/jsonrpc, header x-api-key: lt_{user}_{secret}). READ ONLY by construction: only methods named in METHODS can ever be called, every one of them verified read-only live.
 *
 * ENV (operator only, never taken from a tool call):
 *   LEANTIME_URL              base URL, e.g. http://127.0.0.1:8080 (a trailing /api/jsonrpc is accepted)
 *   LEANTIME_API_KEY          the API key (Company settings -> API keys). Create it with the role "Read Only" and assign only the projects the agent may see. Memory only, sent only as the x-api-key header, never returned, logged or put into an error message
 *   LEANTIME_HIDDEN_PROJECTS  optional, comma separated project names or ids that this sidecar never shows (projects the key may see but the operator wants kept away from the agent)
 *
 * WHO THE AGENT IS (verified live, Deep Research 2026-12-24, Leantime 3.18.0): the key is a user (source "api") with a role and project memberships, and Leantime enforces both: a project the key is not assigned to answers "not allowed" (-32001) on every by-project read,
 * getTicket answers `false` for a ticket outside the key's projects, writes answer -32001 for a "Read Only" key, Users / Clients / Timesheets lists are refused to it. The sidecar adds NO permission model - it only (1) refuses an unsafe credential, (2) closes the leaks Leantime itself has, (3) adds the hide-list.
 *
 * CREDENTIAL GUARD: a key above "Read Only" can create and change tasks. There IS a harmless probe: Tickets.addTicket with {values:{projectId:<a visible project>}} and NO headline - a read-only key answers -32001 (not allowed), a write-capable key gets past the permission check and is answered with a "no headline" error
 * (verified: nothing is created). Any other answer than -32001 = the key could write = REFUSED for every tool (override: LEANTIME_ALLOW_WRITE_CAPABLE_KEY=1, not recommended). A key with no visible project is refused too (nothing to read, and a global role could still create projects).
 *
 * LEAKS closed here (all verified live):
 *   - existence oracle: a forbidden project answers -32001, a missing one -32001/-32002, a ticket outside the key's projects `false` -> every refusal and every miss answers "not found".
 *   - users' `username` IS their e-mail address (getUsersAssignedToProject) -> never returned; only id, first / last name, job title, role.
 *   - client records (e-mail, phone, address) are never requested; only the client NAME that comes with a project / task is shown. Project dollar budgets, hourly wages / rates and invoice flags are never returned; the Timesheets list (rates, invoiced flags) is never called, only the hour SUM of a task.
 *   - Wiki.getAllProjectWikis CREATES a default wiki when a project has none (a write behind a read - verified: a read-only key left a row) -> the wiki is never touched.
 *   - the built-in quick search is not used (it matches fields this sidecar does not return); filters and text search run here, on returned fields only.
 *   - texts are HTML (Leantime editor): tags are stripped; pasted secrets (key=value pairs, Bearer values, well-known token shapes) are blanked; long texts are cut.
 * Answers are size-capped; timeouts everywhere; redirects are never followed.
 */
const fetch = require('node-fetch');

const TIMEOUT_MS = 20000;
const MAX_BYTES = 8 * 1024 * 1024;
const GUARD_TTL_MS = 60000;
const fail = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });
const bad = (m) => fail(m, 'validation_error', 422);
const notFound = () => fail('Not found', 'not_found', 404);

const v = {
  id(val, k = 'id') { const n = typeof val === 'string' && /^\d{1,9}$/.test(val) ? Number(val) : val; if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw bad(`${k} must be a positive integer`); return n; },
  text(val, k, max = 100, min = 1) {
    if (typeof val !== 'string' || val.length < min || val.length > max) throw bad(`${k} must be a string of ${min} to ${max} characters`);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(val)) throw bad(`${k} contains control characters`); // eslint-disable-line no-control-regex
    return val;
  },
  int(val, k, min, max) { const n = typeof val === 'string' && /^-?\d{1,9}$/.test(val) ? Number(val) : val; if (!Number.isInteger(n) || n < min || n > max) throw bad(`${k} must be an integer ${min}..${max}`); return n; },
  oneOf(val, k, list) { if (!list.includes(val)) throw bad(`${k} must be one of ${list.join(', ')}`); return val; },
};
const arr = (x) => (Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]);
const cap = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + '…' : s);
const lc = (s) => String(s === undefined || s === null ? '' : s).toLowerCase();
const scrubSecrets = (t) => {
  t = t.replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [redacted]');
  t = t.replace(/\b([\w-]*(?:token|key|secret|passw(?:or)?d|credential|signature|api[_-]?key)[\w-]*)\s*[=:]\s*[^\s&"',;<]+/gi, '$1=[redacted]');
  t = t.replace(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, '[redacted]').replace(/\b(?:ghp|gho|ghs|github_pat|xox[abpr]|glpat|AKIA)[-_A-Za-z0-9]{12,}\b/g, '[redacted]');
  return t.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/gi, (m) => m.replace(/\/\/[^@]*@/, '//[redacted]@'));
};
/** Leantime editor HTML -> plain text, secrets blanked, cut. */
const text = (s, max = 4000) => {
  if (s === undefined || s === null) return undefined;
  let t = String(s).replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]*>/g, '');
  t = t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();
  return cap(scrubSecrets(t), max);
};
const line = (s, max = 300) => (s === undefined || s === null ? undefined : cap(scrubSecrets(String(s).replace(/<[^>]*>/g, '').trim()), max));
const date = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) && !d.startsWith('0000-00-00') ? d.replace(' ', 'T') : undefined);
const person = (first, last, id) => { const n = [first, last].filter(Boolean).join(' ').trim(); return n || id ? { id: id === undefined || id === '' ? undefined : Number(id) || undefined, name: n || undefined } : undefined; };

// the only methods this client can ever call (all read-only, verified live) + the single probe method
const METHODS = new Set([
  'Api.Config.getSystemInfo', 'Projects.Projects.getProjectsUserHasAccessTo', 'Projects.Projects.getProject', 'Projects.Projects.getProjectProgress', 'Projects.Projects.getUsersAssignedToProject',
  'Tickets.Tickets.getAll', 'Tickets.Tickets.getTicket', 'Tickets.Tickets.getAllMilestones', 'Tickets.Tickets.getStatusLabels', 'Tickets.Tickets.getTicketTypes', 'Tickets.Tickets.getPriorityLabels',
  'Tickets.TicketHistory.getTicketHistory', 'Comments.Comments.getComments', 'Sprints.Sprints.getAllSprints', 'Timesheets.Timesheets.getSumLoggedHoursForTicket',
]);
const PROBE = 'Tickets.Tickets.addTicket';

function createClient(env = process.env) {
  const cfg = () => ({
    base: String(env.LEANTIME_URL || '').replace(/\/+$/, '').replace(/\/api\/jsonrpc$/, ''), key: env.LEANTIME_API_KEY || '',
    hidden: new Set(String(env.LEANTIME_HIDDEN_PROJECTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)), allowWrite: env.LEANTIME_ALLOW_WRITE_CAPABLE_KEY === '1',
  });
  const isHiddenProject = (c, p) => !!p && (c.hidden.has(String(p.id)) || c.hidden.has(lc(p.name || p.projectName)));

  let rpcId = 0;
  /** one JSON-RPC call; returns the `result`, or throws: -32001 / -32002 / false-like -> handled by callers through `soft`. */
  async function rpcRaw(method, params, { probe = false, attempt = 0 } = {}) {
    const c = cfg();
    if (!c.base) throw fail('LEANTIME_URL is not configured', 'config_error', 500);
    if (!c.key) throw fail('LEANTIME_API_KEY is not configured', 'config_error', 500);
    if (!(probe ? method === PROBE : METHODS.has(method))) throw fail('internal: method not allowed', 'internal_error', 500);
    const url = new URL(c.base + '/api/jsonrpc'); const baseUrl = new URL(c.base);
    if (url.origin !== baseUrl.origin || url.pathname !== baseUrl.pathname.replace(/\/+$/, '') + '/api/jsonrpc') throw bad('refused: the request path would leave the intended API endpoint');
    const body = { jsonrpc: '2.0', method: `leantime.rpc.${method}`, id: ++rpcId }; if (params !== undefined) body.params = params;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res;
    try { res = await fetch(url.toString(), { method: 'POST', redirect: 'manual', signal: ctl.signal, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': c.key }, body: JSON.stringify(body) }); } catch (e) { clearTimeout(timer); throw fail(e.name === 'AbortError' ? 'Leantime did not answer in time' : 'Leantime is not reachable', 'leantime_unreachable', 502); }
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) throw fail(`Leantime answered a redirect (${res.status})`, 'leantime_error', 502);
      const chunks = []; let n = 0; let over = false;
      await new Promise((resolve, reject) => {
        res.body.on('data', (d) => { if (over) return; if (n + d.length > MAX_BYTES) { over = true; res.body.destroy(); reject(fail(`Leantime answer is larger than ${MAX_BYTES} bytes`, 'too_large', 413)); return; } n += d.length; chunks.push(d); });
        res.body.on('end', resolve); res.body.on('close', resolve); res.body.on('error', (e) => (over ? resolve() : reject(e)));
      });
      const raw = Buffer.concat(chunks).toString('utf8');
      if (res.status === 429) {
        // Leantime throttles its API (verified: ~77 calls, then 429 "Too many requests" for a while) - wait for the window instead of failing, at most 3 times
        if (attempt >= 3) throw fail('Leantime is rate limiting this key; try again in a minute', 'upstream_rate_limited', 503);
        const wait = Math.min(20, Math.max(2, Number(res.headers.get('retry-after')) || 8)) * 1000;
        await new Promise((r) => setTimeout(r, wait));
        return rpcRaw(method, params, { probe, attempt: attempt + 1 });
      }
      if (res.status === 401 || res.status === 403) throw fail('Leantime refused the API key', 'upstream_auth_error', 502);
      let j; try { j = raw ? JSON.parse(raw) : null; } catch (_e) { throw fail('Leantime answered a non-JSON body', 'leantime_error', 502); }
      if (!j) throw fail(`Leantime answered HTTP ${res.status}`, 'leantime_error', 502);
      if (j.error) { const code = Number(j.error.code); if (code === -32001 || code === -32002) throw notFound(); if (code === -32602) throw bad('Leantime refused the parameters'); throw Object.assign(fail(`Leantime answered an error (code ${Number.isFinite(code) ? code : 'n/a'})`, 'leantime_error', 502), { rpcCode: code }); }
      return j.result;
    } catch (e) { if (e.code) throw e; throw fail('Leantime answer could not be read', 'leantime_error', 502); } finally { clearTimeout(timer); }
  }

  // ---- credential guard (cached) ------------------------------------------------------------------------------------------------------------------
  let guard = null;
  async function checkCredential() {
    const c = cfg(); const mine = arr(await rpcRaw('Projects.Projects.getProjectsUserHasAccessTo', {}));
    const visible = mine.filter((p) => !isHiddenProject(c, p)); const any = visible[0] || mine[0];
    if (!any) return { ok: false, reason: 'no_project', at: Date.now() };
    let writes = false;
    try { await rpcRaw(PROBE, { values: { projectId: any.id } }, { probe: true }); writes = true; } catch (e) { writes = e.code !== 'not_found'; }
    return { ok: !writes || c.allowWrite, writes, reason: writes ? 'write_capable' : 'ok', at: Date.now() };
  }
  async function credential() {
    if (!guard || Date.now() - guard.at > GUARD_TTL_MS) guard = await checkCredential();
    if (guard.reason === 'no_project') throw fail('refused: this Leantime key has no project assigned (nothing to read). Create the key with role "Read Only" and assign the projects the agent may see.', 'forbidden', 403);
    if (!guard.ok) throw fail('refused: this Leantime key could create or change tasks (the write probe passed the permission check). Create the key with the role "Read Only", or set LEANTIME_ALLOW_WRITE_CAPABLE_KEY=1 on the sidecar (not recommended).', 'forbidden', 403);
    return guard;
  }
  const rpc = async (method, params) => { await credential(); return rpcRaw(method, params); };

  // ---- projects -----------------------------------------------------------------------------------------------------------------------------------
  const cleanProject = (p) => ({ id: p.id, name: p.name, description: text(p.details, 1500) || undefined, client: p.clientName || undefined, type: p.type, hour_budget: Number(p.hourBudget) || undefined, start: date(p.start), end: date(p.end), parent: p.parentName || undefined, modified: date(p.modified) });
  let projCache = null;
  async function projects() {
    if (projCache && Date.now() - projCache.at < 15000) return projCache.w;
    const c = cfg(); const list = arr(await rpc('Projects.Projects.getProjectsUserHasAccessTo', {})).filter((p) => !isHiddenProject(c, p));
    const w = { list, byId: new Map(list.map((p) => [p.id, p])), clean: list.map(cleanProject) }; projCache = { at: Date.now(), w };
    return w;
  }
  async function project(id) { v.id(id, 'project_id'); const w = await projects(); const hit = w.byId.get(id); if (!hit) throw notFound(); return hit; }

  // ---- tasks --------------------------------------------------------------------------------------------------------------------------------------
  const STATUS = { '-1': 'archived', 0: 'done', 1: 'blocked', 2: 'in review', 3: 'new', 4: 'in progress' };
  let labels = null;
  async function statusLabels() { if (!labels) { const j = await rpc('Tickets.Tickets.getStatusLabels', {}); labels = {}; for (const [k, x] of Object.entries(j || {})) labels[k] = { name: String(x.name || STATUS[k] || k).toLowerCase(), type: x.statusType }; } return labels; }
  const isOpen = (t) => Number(t.status) > 0;
  const row = (t, lab) => ({
    id: t.id, headline: line(t.headline, 300), type: t.type, status: (lab[String(t.status)] && lab[String(t.status)].name) || String(t.status), priority: PRIORITY[String(t.priority)] || String(t.priority), project: t.projectName ? { id: t.projectId, name: t.projectName } : { id: t.projectId },
    assignee: person(t.editorFirstname, t.editorLastname, t.editorId), milestone: t.milestoneHeadline ? { id: t.milestoneid, headline: line(t.milestoneHeadline, 200) } : undefined, due: date(t.dateToFinish), start: date(t.editFrom), end: date(t.editTo),
    tags: t.tags && t.type !== 'milestone' ? String(t.tags).split(',').map((x) => x.trim()).filter(Boolean) : [], storypoints: Number(t.storypoints) || undefined, planned_hours: Number(t.planHours) || undefined, booked_hours: Number(t.bookedHours) || undefined, remaining_hours: Number(t.hourRemaining) || undefined, modified: date(t.modified) || date(t.date), created: date(t.date),
  });
  const PRIORITY = { 1: 'critical', 2: 'high', 3: 'medium', 4: 'low', 5: 'lowest' };
  /** every task of the visible projects (or of one), hidden projects removed. */
  async function tasks({ projectId } = {}) {
    const c = cfg(); const w = await projects(); const lab = await statusLabels();
    if (projectId !== undefined && !w.byId.has(projectId)) throw notFound();
    const ids = projectId !== undefined ? [projectId] : [...w.byId.keys()]; const rows = [];
    for (const id of ids) for (const t of arr(await rpc('Tickets.Tickets.getAll', { searchCriteria: { currentProject: id } }))) { if (t.projectId !== id || !w.byId.has(t.projectId) || isHiddenProject(c, { id: t.projectId, name: t.projectName })) continue; rows.push(t); }
    return { rows, lab, projects: w };
  }
  async function task(id) {
    v.id(id, 'task_id'); const c = cfg(); const w = await projects(); const lab = await statusLabels();
    const t = await rpc('Tickets.Tickets.getTicket', { id });
    if (!t || typeof t !== 'object' || !w.byId.has(t.projectId) || isHiddenProject(c, { id: t.projectId, name: t.projectName })) throw notFound();
    return { t, lab, w };
  }
  const comment = (x) => ({ id: x.id, author: person(x.firstname, x.lastname, x.userId), text: text(x.text, 3000), parent: x.commentParent ? x.commentParent : undefined, date: date(x.date) });

  return {
    cfg, credential, projects, project, tasks, task, statusLabels, row, comment, text, line, date, person, cleanProject, isOpen,
    info: async () => { const j = await rpc('Api.Config.getSystemInfo', {}); return { version: String((j && j.version) || '').slice(0, 20) }; },
    progress: async (id) => { await project(id); const j = (await rpc('Projects.Projects.getProjectProgress', { projectId: id })) || {}; return { percent: j.percent, planned_completion: date(j.plannedCompletionDate), estimated_completion: date(j.estimatedCompletionDate), state: j.estimatedCompletionState }; },
    members: async (id) => { await project(id); return arr(await rpc('Projects.Projects.getUsersAssignedToProject', { projectId: id })).map((u) => ({ id: u.id, name: [u.firstname, u.lastname].filter(Boolean).join(' ') || undefined, job_title: u.jobTitle || undefined, role: ROLE[String(u.role)] || undefined, project_role: u.projectRole || undefined, active: u.status === 'a' })); },
    milestones: async (id) => { await project(id); const lab = await statusLabels(); return arr(await rpc('Tickets.Tickets.getAllMilestones', { searchCriteria: { currentProject: id } })).filter((t) => t.projectId === id).map((t) => ({ ...row(t, lab), description: text(t.description, 1500), percent_done: t.percentDone === null || t.percentDone === undefined ? undefined : Number(t.percentDone), tasks_total: t.allTickets === undefined ? undefined : Number(t.allTickets), tasks_done: t.doneTickets === undefined ? undefined : Number(t.doneTickets) })); },
    comments: async (taskId) => { await task(taskId); return arr(await rpc('Comments.Comments.getComments', { module: 'ticket', entityId: taskId })).map(comment); },
    projectComments: async (id) => { await project(id); return arr(await rpc('Comments.Comments.getComments', { module: 'project', entityId: id })).map(comment); },
    history: async (taskId) => { await task(taskId); const j = await rpc('Tickets.TicketHistory.getTicketHistory', { ticketId: taskId }); return arr(j).slice(0, 300).map((h) => ({ date: date(h.dateModified), user: h.userName ? { id: h.userId, name: line(h.userName, 100) } : undefined, field: line(h.fieldLabel || h.field, 100), from: h.isDescriptionChange ? undefined : line(h.oldValue, 200), to: h.isDescriptionChange ? '(description changed)' : line(h.newValue, 200) })); },
    hours: async (taskId) => { await task(taskId); const n = await rpc('Timesheets.Timesheets.getSumLoggedHoursForTicket', { ticketId: taskId }); return Number(n) || 0; },
    sprints: async (id) => { await project(id); return arr(await rpc('Sprints.Sprints.getAllSprints', { projectId: id })).map((s) => ({ id: s.id, name: line(s.name, 200), start: date(s.startDate), end: date(s.endDate), project_id: s.projectId })); },
    enums: async () => { const lab = await statusLabels(); return { statuses: Object.entries(lab).map(([id, x]) => ({ id: Number(id), name: x.name, type: x.type })), types: arr(await rpc('Tickets.Tickets.getTicketTypes', {})), priorities: Object.entries(PRIORITY).map(([id, name]) => ({ id: Number(id), name })) }; },
  };
}
const ROLE = { 5: 'read only', 10: 'commenter', 20: 'editor', 30: 'manager', 40: 'administrator', 50: 'owner' };

module.exports = { createClient, v, fail, bad, notFound, arr, cap, lc, text, line, date, person, scrubSecrets, METHODS };
