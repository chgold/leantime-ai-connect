'use strict';
/**
 * Leantime AI Connect - Servio sidecar for Leantime 3.x (project management), over its JSON-RPC API (/api/jsonrpc).
 *
 * 2.0.0 is a rewrite (Deep Research, 2026-12-24). 1.x had no inbound auth (anyone who reached the port could use the Leantime API key: create and change tasks, log time), listened on 0.0.0.0 and returned raw Leantime answers
 * (user e-mail addresses, client contact data, wages and rates, 'not allowed' vs 'false' telling what exists). Now:
 *   - inbound: OAuth 2 + PKCE, scope check, per-user rate limit, 127.0.0.1 bind (servio-sidecar-kit 1.2.0, vendored in src/lib);
 *   - upstream: src/services/leantimeApi.js - an allow-list of 15 read-only methods, timeouts, size caps, scrubbing, the API key in memory only, a credential guard (harmless write probe) that refuses a key that could write, operator hide-list;
 *   - core = 21 READ tools (src/tools.js). Everything that writes (create / update tasks, comments, time entries): Pro. No tool takes a URL, so there is nothing to fetch from an agent-supplied address.
 * Run: LEANTIME_URL=... LEANTIME_API_KEY=... [LEANTIME_HIDDEN_PROJECTS=Name,12] SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=... node src/index.js   (listens on 127.0.0.1:${PORT:-3206})
 */
const express = require('express');
const { createServio, listen } = require('./lib/servio-sidecar-kit');
const { createClient } = require('./services/leantimeApi');
const { tools } = require('./tools');

const PORT = 3206;

function createApp(opts = {}) {
  const api = opts.api || createClient(opts.upstreamEnv || process.env);
  const servio = createServio({
    slug: 'leantime-ai-connect',
    name: 'Leantime AI Connect',
    version: require('../package.json').version,
    description: 'Leantime project management (projects, tasks, milestones, comments, history, hours, statistics) as read-only Servio tools',
    tools: tools(api),
    port: PORT,
    env: opts.env,
    dataDir: opts.dataDir,
    users: opts.users,
    clients: opts.clients,
    execute: async (tool, params) => tool.handler(params || {}),
  });
  return servio.mount(express(), express);
}

if (require.main === module) {
  listen(createApp(), { port: Number(process.env.PORT || PORT), label: 'Leantime AI Connect' });
}

module.exports = { createApp };
