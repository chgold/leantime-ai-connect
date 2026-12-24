'use strict';
/**
 * Leantime AI Connect - core (free) tools. READ ONLY: every tool has required_scope 'read'. Creating and changing tasks, comments, milestones and time entries belong to the Pro package (separate; user confirmation there;
 * v1's leantime.createTask / updateTask / logTime moved there). Built against Leantime 3.18.0 (JSON-RPC) - Deep Research round; every method was called live (curl-verify file).
 * ISOLATION: the agent is the Leantime API key's user and sees what that user sees (projects by assignment, role "Read Only" recommended). The sidecar only (1) refuses a write-capable key (harmless probe), (2) answers "not found" for forbidden / hidden / missing alike,
 * (3) never returns user e-mail addresses, client contact data, money budgets, wages / rates / invoice flags, (4) does filters and text search itself on returned fields, (5) applies the operator hide-list LEANTIME_HIDDEN_PROJECTS.
 * NOT offered: users / clients / timesheet lists, wiki (reading it CREATES a default wiki), built-in search, goals, ideas, reports, anything that writes.
 */
const { v, bad, notFound, arr, lc } = require('./services/leantimeApi');

const intIn = (p, k, def, min, max) => (p[k] === undefined || p[k] === null || p[k] === '' ? def : v.int(p[k], k, min, max));

function tools(api) {
  const T = [];
  const add = (def, handler) => T.push({
    ...def,
    annotations: { readOnlyHint: true, destructiveHint: false },
    handler: async (params) => {
      const p = params || {};
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(def.input_schema.properties, k) && k !== 'confirmation_id') throw bad(`unknown parameter: ${k}`);
      return handler(p);
    },
  });
  const req = (p, k) => { if (p[k] === undefined || p[k] === null || p[k] === '') throw bad(`${k} is required`); return p[k]; };
  const paging = (p, def = 25) => ({ page: intIn(p, 'page', 1, 1, 100000), size: intIn(p, 'page_size', def, 1, 100) });
  const slice = (rows, { page, size }) => rows.slice((page - 1) * size, page * size);
  const shape = (rows, pg, key, extra = {}) => ({ page: pg.page, page_size: pg.size, total: rows.length, count: slice(rows, pg).length, ...extra, [key]: slice(rows, pg) });
  const opt = (p, k, max = 100) => (p[k] !== undefined && p[k] !== null && p[k] !== '' ? v.text(p[k], k, max) : null);
  const parseFilters = (p) => ({
    project_id: p.project_id === undefined || p.project_id === null || p.project_id === '' ? undefined : v.id(p.project_id, 'project_id'),
    status: opt(p, 'status', 50), type: opt(p, 'type', 30), assignee: opt(p, 'assignee', 100), priority: opt(p, 'priority', 30), tag: opt(p, 'tag', 100),
    milestone_id: p.milestone_id === undefined || p.milestone_id === null || p.milestone_id === '' ? null : v.id(p.milestone_id, 'milestone_id'),
    open_only: p.open_only === undefined ? false : (typeof p.open_only === 'boolean' ? p.open_only : (() => { throw bad('open_only must be true or false'); })()),
  });
  const PRIO = { 1: 'critical', 2: 'high', 3: 'medium', 4: 'low', 5: 'lowest' };
  const eq = (a, b) => b === null || b === undefined || lc(a) === lc(b);
  const matches = (t, f, lab) => eq((lab[String(t.status)] || {}).name, f.status) && eq(t.type, f.type) && eq(PRIO[String(t.priority)], f.priority) && (f.milestone_id === null || t.milestoneid === f.milestone_id)
    && eq([t.editorFirstname, t.editorLastname].filter(Boolean).join(' '), f.assignee) && (f.tag === null || String(t.tags || '').split(',').some((x) => lc(x.trim()) === lc(f.tag))) && (!f.open_only || api.isOpen(t));
  const sortKey = (p) => (p.sort === undefined ? 'modified' : v.oneOf(p.sort, 'sort', ['modified', 'created', 'due', 'id']));
  const when = (t) => Date.parse((api.date(t.modified) || api.date(t.date) || '1970-01-01T00:00:00') + 'Z');
  const listShape = (r, rows, pg, sort) => {
    let list = rows;
    if (sort === 'modified') list = [...rows].sort((a, b) => when(b) - when(a) || b.id - a.id);
    else if (sort === 'created') list = [...rows].sort((a, b) => Date.parse((api.date(b.date) || '1970-01-01T00:00:00') + 'Z') - Date.parse((api.date(a.date) || '1970-01-01T00:00:00') + 'Z') || b.id - a.id);
    else if (sort === 'due') list = [...rows].sort((a, b) => (api.date(a.dateToFinish) ? Date.parse(api.date(a.dateToFinish) + 'Z') : Infinity) - (api.date(b.dateToFinish) ? Date.parse(api.date(b.dateToFinish) + 'Z') : Infinity) || a.id - b.id);
    else if (sort === 'id') list = [...rows].sort((a, b) => b.id - a.id);
    return shape(list.map((t) => api.row(t, r.lab)), pg, 'tasks');
  };
  const count = (rows, fn) => { const o = {}; for (const t of rows) { const k = fn(t) || '(none)'; o[k] = (o[k] || 0) + 1; } return Object.entries(o).map(([name, tasks]) => ({ name, tasks })).sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name)); };
  const summarize = (rows, lab) => {
    const now = Date.now(); const d30 = now - 30 * 86400000; const work = rows.filter((t) => t.type !== 'milestone');
    return {
      total: work.length, open: work.filter((t) => api.isOpen(t)).length, done_or_archived: work.filter((t) => !api.isOpen(t)).length, milestones: rows.length - work.length,
      by_status: count(work, (t) => (lab[String(t.status)] || {}).name), by_priority: count(work, (t) => PRIO[String(t.priority)]), by_type: count(work, (t) => t.type), by_assignee: count(work, (t) => [t.editorFirstname, t.editorLastname].filter(Boolean).join(' ')),
      overdue: work.filter((t) => api.isOpen(t) && api.date(t.dateToFinish) && Date.parse(api.date(t.dateToFinish) + 'Z') < now).length, changed_last_30_days: work.filter((t) => when(t) >= d30).length,
      planned_hours: Math.round(work.reduce((s, t) => s + (Number(t.planHours) || 0), 0) * 10) / 10, booked_hours: Math.round(work.reduce((s, t) => s + (Number(t.bookedHours) || 0), 0) * 10) / 10,
    };
  };

  add({
    name: 'leantime.getServerInfo',
    description: "Check that Leantime answers with the agent's API key and report its version and how many projects the key may see. The key's role, settings, plugins and user list are not returned.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {},
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const [info, w] = await Promise.all([api.info(), api.projects()]);
    return { reachable: true, version: info.version, read_only_credential: true, projects_visible: w.list.length };
  });

  add({
    name: 'leantime.listProjects',
    description: "List the projects the key may see, in pages: id, name, description, client name, type, hour budget, start / end, parent. Projects the operator hides are not shown. Budgets in money and client contact data are not returned.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const w = await api.projects();
    return shape([...w.clean].sort((a, b) => a.name.localeCompare(b.name)), pg, 'projects');
  });

  add({
    name: 'leantime.getProject',
    description: "One project by id: description, client name, hour budget, dates and its progress (percent, planned and estimated completion). A project the key is not assigned to, a hidden one and a missing one all answer not found.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'project_id'), 'project_id'); const hit = await api.project(id);
    return { project: { ...api.cleanProject(hit), progress: await api.progress(id) } };
  });

  add({
    name: 'leantime.listProjectMembers',
    description: "The people assigned to one project: id, name, job title, role (read only ... owner) and project role. E-mail addresses (Leantime uses them as user names) are not returned.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p, 50); const id = v.id(req(p, 'project_id'), 'project_id');
    return shape((await api.members(id)).sort((a, b) => String(a.name).localeCompare(String(b.name))), pg, 'members', { project_id: id });
  });

  add({
    name: 'leantime.listTasks',
    description: "List the tasks (tasks, subtasks, stories, bugs, milestones) of the projects the key may see, the latest change first, in pages: headline, type, status, priority, project, assignee, milestone, due date, tags, story points, planned and booked hours. Optional filters (matched here, on the fields returned): project, status, type, assignee, priority, tag, milestone, open only.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "status": {
                      "type": "string",
                      "description": "status name: new, in progress, blocked, in review, done (see getEnumerations)"
                },
                "type": {
                      "type": "string",
                      "description": "task type: task, subtask, story, bug, milestone"
                },
                "assignee": {
                      "type": "string",
                      "description": "name of the assignee (first and last name, as returned)"
                },
                "priority": {
                      "type": "string",
                      "description": "priority name: critical, high, medium, low, lowest"
                },
                "tag": {
                      "type": "string",
                      "description": "tag"
                },
                "milestone_id": {
                      "type": "integer",
                      "description": "only tasks of this milestone"
                },
                "open_only": {
                      "type": "boolean",
                      "description": "only tasks that are not done or archived"
                },
                "sort": {
                      "type": "string",
                      "enum": [
                            "modified",
                            "created",
                            "due",
                            "id"
                      ],
                      "description": "sort order (default modified, newest first; due = soonest first)"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p); const sort = sortKey(p);
    const r = await api.tasks({ projectId: f.project_id });
    return listShape(r, r.rows.filter((t) => matches(t, f, r.lab)), pg, sort);
  });

  add({
    name: 'leantime.searchTasks',
    description: "Search tasks by words in the headline, description or tags (case-insensitive, plain text, every word must appear). Only tasks of projects the key may see are searched, and only text this sidecar returns. Optional project, status and open-only filters.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "query": {
                      "type": "string",
                      "description": "words to look for, 2 to 100 characters"
                },
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "status": {
                      "type": "string",
                      "description": "status name: new, in progress, blocked, in review, done (see getEnumerations)"
                },
                "open_only": {
                      "type": "boolean",
                      "description": "only tasks that are not done or archived"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "query"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p);
    const words = v.text(req(p, 'query'), 'query', 100, 2).toLowerCase().split(/\s+/).filter(Boolean);
    const r = await api.tasks({ projectId: f.project_id });
    const rows = r.rows.filter((t) => matches(t, f, r.lab)).filter((t) => { const h = lc(api.line(t.headline, 1000)) + ' ' + lc(api.text(t.description, 20000)) + ' ' + lc(t.tags); return words.every((w) => h.includes(w)); });
    return listShape(r, rows, pg, 'modified');
  });

  add({
    name: 'leantime.getTask',
    description: "One task by id with everything the key may read: description, status, priority, type, assignee and author names, milestone, dates, hours (planned, booked, remaining), tags, dependencies and its subtasks. A task outside the key's projects, in a hidden project or missing answers not found.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "task_id": {
                      "type": "integer",
                      "description": "task id as listTasks returns it"
                }
          },
          "required": [
                "task_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'task_id'), 'task_id'); const { t, lab } = await api.task(id);
    const kids = (await api.tasks({ projectId: t.projectId })).rows.filter((x) => x.dependingTicketId === t.id && x.type === 'subtask').map((x) => api.row(x, lab));
    const booked = await api.hours(id);
    return { task: { ...api.row(t, lab), booked_hours: booked || undefined, description: api.text(t.description), author: api.person(t.userFirstname, t.userLastname, t.userId), depends_on: t.dependingTicketId || undefined, acceptance_criteria: api.text(t.acceptanceCriteria, 2000) || undefined, collaborators: arr(t.collaborators).length || undefined, subtasks: kids } };
  });

  add({
    name: 'leantime.listMilestones',
    description: "The milestones of one project with their progress: headline, dates, assignee, tasks done out of total and percent done.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const id = v.id(req(p, 'project_id'), 'project_id');
    return shape(await api.milestones(id), pg, 'milestones', { project_id: id });
  });

  add({
    name: 'leantime.getMilestone',
    description: "One milestone by id (a task of type milestone): description, dates, progress and the tasks that belong to it. Anything else, or a hidden one, answers not found.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "milestone_id": {
                      "type": "integer",
                      "description": "milestone id as listMilestones returns it"
                }
          },
          "required": [
                "milestone_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'milestone_id'), 'milestone_id'); const { t, lab } = await api.task(id);
    if (t.type !== 'milestone') throw notFound();
    const kids = (await api.tasks({ projectId: t.projectId })).rows.filter((x) => x.milestoneid === t.id).map((x) => api.row(x, lab));
    return { milestone: { ...api.row(t, lab), description: api.text(t.description), percent_done: t.percentDone === null || t.percentDone === undefined ? undefined : Number(t.percentDone), tasks: kids } };
  });

  add({
    name: 'leantime.listTaskComments',
    description: "The comments of one task in the order they were written: author name, text (plain, secrets blanked) and date.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "task_id": {
                      "type": "integer",
                      "description": "task id as listTasks returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "task_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p, 50); const id = v.id(req(p, 'task_id'), 'task_id');
    return shape((await api.comments(id)).sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id), pg, 'comments', { task_id: id });
  });

  add({
    name: 'leantime.listProjectComments',
    description: "The comments written on one project itself (not on its tasks): author name, text and date.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p, 50); const id = v.id(req(p, 'project_id'), 'project_id');
    return shape((await api.projectComments(id)).sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id), pg, 'comments', { project_id: id });
  });

  add({
    name: 'leantime.getTaskHistory',
    description: "The change history of one task (when, who, which field, from what to what). Texts are cut and scrubbed.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "task_id": {
                      "type": "integer",
                      "description": "task id as listTasks returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [
                "task_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p, 50); const id = v.id(req(p, 'task_id'), 'task_id');
    return shape(await api.history(id), pg, 'history', { task_id: id });
  });

  add({
    name: 'leantime.getTaskHours',
    description: "The hours booked on one task: total booked, planned and remaining. Hourly rates, wages and invoice flags are never returned.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "task_id": {
                      "type": "integer",
                      "description": "task id as listTasks returns it"
                }
          },
          "required": [
                "task_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'task_id'), 'task_id'); const { t } = await api.task(id);
    return { task_id: id, booked_hours: await api.hours(id), planned_hours: Number(t.planHours) || 0, remaining_hours: Number(t.hourRemaining) || 0 };
  });

  add({
    name: 'leantime.getProjectSummary',
    description: "Computed summary of one project from the tasks the key can see: total, open and done, counts per status, priority, type and assignee, overdue tasks, tasks changed in the last 30 days, hours planned and booked.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'project_id'), 'project_id'); const hit = await api.project(id); const r = await api.tasks({ projectId: id });
    return { project: { id: hit.id, name: hit.name }, ...summarize(r.rows, r.lab) };
  });

  add({
    name: 'leantime.getTaskStatistics',
    description: "Computed statistics across every project the key can see: totals, open and done, counts per project, status, priority and type, overdue tasks and tasks changed in the last 30 days. Hidden projects are not counted.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {},
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const r = await api.tasks({}); const per = {};
    for (const t of r.rows.filter((x) => x.type !== 'milestone')) { const k = t.projectName; per[k] = per[k] || { project: k, total: 0, open: 0 }; per[k].total += 1; if (api.isOpen(t)) per[k].open += 1; }
    return { ...summarize(r.rows, r.lab), by_project: Object.values(per).sort((a, b) => a.project.localeCompare(b.project)) };
  });

  add({
    name: 'leantime.listOverdueTasks',
    description: "Open tasks whose due date has passed, the longest overdue first, in pages. Optional project filter.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p); const now = Date.now();
    const r = await api.tasks({ projectId: f.project_id });
    const due = (t) => Date.parse(String(t.dateToFinish).replace(' ', 'T') + 'Z');
    const rows = r.rows.filter((t) => api.isOpen(t) && t.type !== 'milestone' && api.date(t.dateToFinish) && due(t) < now).sort((a, b) => due(a) - due(b));
    return listShape(r, rows, pg, null);
  });

  add({
    name: 'leantime.listRecentTasks',
    description: "Tasks created or changed in the last N days (default 7), the latest first, in pages. Optional project and open-only filters.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "days": {
                      "type": "integer",
                      "description": "look back this many days (1 to 365, default 7)"
                },
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "open_only": {
                      "type": "boolean",
                      "description": "only tasks that are not done or archived"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p); const days = intIn(p, 'days', 7, 1, 365); const since = Date.now() - days * 86400000;
    const r = await api.tasks({ projectId: f.project_id });
    return listShape(r, r.rows.filter((t) => matches(t, f, r.lab) && Date.parse((api.date(t.modified) || api.date(t.date) || '1970-01-01T00:00:00') + 'Z') >= since), pg, 'modified');
  });

  add({
    name: 'leantime.listStaleTasks',
    description: "Open tasks nobody changed for N days (default 30), the longest untouched first, in pages. Optional project filter.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "days": {
                      "type": "integer",
                      "description": "not changed for this many days (1 to 3650, default 30)"
                },
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p); const days = intIn(p, 'days', 30, 1, 3650); const before = Date.now() - days * 86400000;
    const r = await api.tasks({ projectId: f.project_id }); const when = (t) => Date.parse((api.date(t.modified) || api.date(t.date) || '1970-01-01T00:00:00') + 'Z');
    const rows = r.rows.filter((t) => api.isOpen(t) && t.type !== 'milestone' && when(t) < before).sort((a, b) => when(a) - when(b));
    return listShape(r, rows, pg, null);
  });

  add({
    name: 'leantime.listUnassignedTasks',
    description: "Open tasks with nobody assigned, the latest change first, in pages. Optional project filter.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                },
                "page": {
                      "type": "integer",
                      "description": "page number, 1-based (default 1)"
                },
                "page_size": {
                      "type": "integer",
                      "description": "rows per page (default 25, max 100)"
                }
          },
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    const pg = paging(p); const f = parseFilters(p); const r = await api.tasks({ projectId: f.project_id });
    return listShape(r, r.rows.filter((t) => api.isOpen(t) && t.type !== 'milestone' && (!t.editorId || String(t.editorId) === '0')), pg, 'modified');
  });

  add({
    name: 'leantime.listSprints',
    description: "The sprints of one project (name, start, end).",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {
                "project_id": {
                      "type": "integer",
                      "description": "project id as listProjects returns it"
                }
          },
          "required": [
                "project_id"
          ],
          "additionalProperties": false
    },
  }, async (p) => {
    const id = v.id(req(p, 'project_id'), 'project_id'); return { project_id: id, sprints: await api.sprints(id) };
  });

  add({
    name: 'leantime.getEnumerations',
    description: "The value lists Leantime uses: task statuses (id, name, type), task types and priorities.",
    required_scope: 'read',
    input_schema: {
          "type": "object",
          "properties": {},
          "required": [],
          "additionalProperties": false
    },
  }, async (p) => {
    return api.enums();
  });

  return T;
}

module.exports = { tools };
