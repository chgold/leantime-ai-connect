# Leantime AI Connect (2.0.0)

Servio sidecar that lets an AI agent (goldnat, Claude, ChatGPT ...) **read** a self-hosted [Leantime](https://leantime.io/) project-management system (3.x) through its JSON-RPC API (`/api/jsonrpc`).
Free core = **21 read-only tools** (`leantime.*`): projects (progress, members), tasks (list, search, one task with subtasks, comments, history, hours), milestones, sprints, overdue / recent / stale / unassigned tasks and computed statistics.
Creating and changing tasks, comments, milestones and time entries belong to the Pro package (user confirmation needed there).

## Security
- Inbound: OAuth 2 + PKCE and a scope check (servio-sidecar-kit 1.2.0), per-user rate limit, binds `127.0.0.1` (put a TLS reverse proxy in front).
- Upstream: JSON-RPC to an **allow-list of 15 read-only methods** (every other method is refused before a request is made), timeouts, size caps, redirects refused. No tool takes a URL. The API key stays in memory and is sent only as the `x-api-key` header.
- **The agent is the Leantime API key's user** and sees what that user sees (projects by assignment). **Create the key (Company settings -> API keys) with the role "Read Only" and assign only the projects the agent may see.** The sidecar then runs a harmless write probe (`Tickets.addTicket` with a project id and no headline: a read-only key is answered "not allowed", a write-capable key is answered "no headline" and nothing is created) and **refuses every tool** when the key could write (`LEANTIME_ALLOW_WRITE_CAPABLE_KEY=1` overrides, not recommended). A key with no project is refused too.
- Closed leaks (verified live on Leantime 3.18.0): forbidden / hidden / missing all answer "not found" (Leantime answers -32001, -32002 or `false`); user names in Leantime ARE e-mail addresses (never returned); client contact data, money budgets, wages / rates and invoice flags are never returned; the Timesheets list is never called (only the hour sum of a task); **the wiki is never touched (reading it creates a default wiki)**; the built-in search is not used (filters and text search run here, on returned fields only); HTML is turned into text and pasted secrets (`key=...`, Bearer values, well-known token shapes) are blanked.
- Operator hide-list: `LEANTIME_HIDDEN_PROJECTS` (names or ids) removes projects the key may see from every list, count, statistic and search; by id they answer "not found".

## Run
```
LEANTIME_URL=http://127.0.0.1:8080 LEANTIME_API_KEY=lt_... [LEANTIME_HIDDEN_PROJECTS="Internal Ops,12"] SERVIO_PUBLIC_URL=https://your-host/sidecars/leantime-ai-connect SERVIO_USERS_FILE=users.json node src/index.js
```
Listens on `127.0.0.1:3206`. `npm test` runs the unit tests against a fake Leantime.
