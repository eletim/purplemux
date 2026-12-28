#!/usr/bin/env node
// purplemux CLI — workspace-scoped HTTP API wrapper
// Falls back to ~/.purplemux/{port,cli-token} when env vars absent.

'use strict';

const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const readFileOrNull = (file) => {
  try {
    return fs.readFileSync(file, 'utf-8').trim() || null;
  } catch {
    return null;
  }
};

const PORT = process.env.PMUX_PORT || readFileOrNull(path.join(os.homedir(), '.purplemux', 'port'));
const TOKEN = process.env.PMUX_TOKEN || readFileOrNull(path.join(os.homedir(), '.purplemux', 'cli-token'));
const BASE = `http://localhost:${PORT}`;

const die = (msg) => {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(1);
};

const requireEnv = () => {
  if (!PORT) die('PMUX_PORT not set and ~/.purplemux/port missing (is the server running?)');
  if (!TOKEN) die('PMUX_TOKEN not set and ~/.purplemux/cli-token missing (is the server running?)');
};

const out = (body) => {
  process.stdout.write(JSON.stringify(body, null, 2) + '\n');
};

const api = async (method, path, data) => {
  const url = `${BASE}${path}`;
  const opts = {
    method,
    headers: { 'X-Pmux-Token': TOKEN, 'Content-Type': 'application/json' },
  };
  if (data !== undefined) opts.body = JSON.stringify(data);
  const resp = await fetch(url, opts);
  const body = resp.headers.get('content-type')?.includes('json')
    ? await resp.json()
    : null;
  if (!resp.ok) {
    const msg = body?.error || `HTTP ${resp.status}`;
    die(msg);
  }
  return { resp, body };
};

const apiRaw = async (method, path) => {
  const url = `${BASE}${path}`;
  const resp = await fetch(url, {
    method,
    headers: { 'X-Pmux-Token': TOKEN },
  });
  if (!resp.ok) {
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('json')) {
      const body = await resp.json();
      die(body?.error || `HTTP ${resp.status}`);
    }
    die(`HTTP ${resp.status}`);
  }
  return resp;
};

const cmdWorkspaces = async () => {
  requireEnv();
  const { body } = await api('GET', '/api/cli/workspaces');
  out(body);
};

const isWorkspace = (value) =>
  value
  && typeof value === 'object'
  && typeof value.id === 'string'
  && value.id.startsWith('ws-')
  && typeof value.name === 'string'
  && Array.isArray(value.directories)
  && value.directories.every((directory) => typeof directory === 'string');

const isInitialTab = (value, workspaceId) =>
  value
  && typeof value === 'object'
  && typeof value.tabId === 'string'
  && value.tabId.startsWith('tab-')
  && value.workspaceId === workspaceId
  && typeof value.name === 'string'
  && typeof value.panelType === 'string'
  && (typeof value.agentProviderId === 'string' || value.agentProviderId === null);

const workspaceCreateOutcomeUnknown = (reason) => {
  die(`workspace creation outcome unknown; do not retry automatically (${reason})`);
};

const createWorkspace = async (data) => {
  let resp;
  try {
    resp = await fetch(`${BASE}/api/cli/workspaces`, {
      method: 'POST',
      headers: { 'X-Pmux-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  } catch {
    workspaceCreateOutcomeUnknown('transport failure');
  }

  let body = null;
  if (resp.headers.get('content-type')?.includes('json')) {
    try {
      body = await resp.json();
    } catch {
      workspaceCreateOutcomeUnknown('invalid JSON response');
    }
  }

  if (!resp.ok) {
    const message = body?.error || `HTTP ${resp.status}`;
    if (resp.status >= 500) {
      workspaceCreateOutcomeUnknown(`server error: ${message}`);
    }
    die(message);
  }
  if (!isWorkspace(body) || !isInitialTab(body.initialTab, body.id)) {
    workspaceCreateOutcomeUnknown('invalid workspace response');
  }
  return body;
};

const cmdWorkspaceCreate = async (args) => {
  requireEnv();
  const cwd = flagValue(args, '--cwd');
  const name = flagValue(args, '--name');
  if (!cwd) die('--cwd is required');
  if (!path.isAbsolute(cwd)) die('--cwd must be an absolute path');

  const body = await createWorkspace({
    cwd,
    ...(name ? { name } : {}),
  });
  out(body);
};

const isWorkspaceDeleteResult = (body, workspaceId) =>
  body
  && typeof body === 'object'
  && body.workspaceId === workspaceId
  && body.deleted === (body.status === 'deleted')
  && ['deleted', 'absent', 'not-empty'].includes(body.status);

const workspaceDeleteOutcomeUnknown = (workspaceId, reason) => {
  die(`workspace deletion outcome unknown for ${workspaceId}; reconcile with 'purplemux workspaces' (${reason})`);
};

const cmdWorkspaceDelete = async (args) => {
  requireEnv();
  const workspaceId = flagValue(args, '--workspace') || flagValue(args, '-w');
  if (!workspaceId) die('--workspace is required');
  if (!args.includes('--if-empty')) die('--if-empty is required');

  let resp;
  try {
    resp = await fetch(
      `${BASE}/api/cli/workspaces/${encodeURIComponent(workspaceId)}?ifEmpty=true`,
      { method: 'DELETE', headers: { 'X-Pmux-Token': TOKEN } },
    );
  } catch {
    workspaceDeleteOutcomeUnknown(workspaceId, 'transport failure');
  }

  let body;
  try {
    body = await resp.json();
  } catch {
    workspaceDeleteOutcomeUnknown(workspaceId, 'invalid JSON response');
  }

  if ((resp.ok || resp.status === 409) && isWorkspaceDeleteResult(body, workspaceId)) {
    out(body);
    if (body.status === 'not-empty') process.exitCode = 2;
    return;
  }

  if (resp.status >= 500) {
    workspaceDeleteOutcomeUnknown(workspaceId, `server error: ${body?.error || `HTTP ${resp.status}`}`);
  }
  die(body?.error || `HTTP ${resp.status}`);
};

const cmdExtReviewCreate = async (args) => {
  const selectors = { socketPath: null, session: null, windowTargets: [] };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!['--socket', '--session', '--window'].includes(flag)) {
      die(`unknown ext-review create option: ${flag}`);
    }
    const value = args[i + 1];
    if (!value || value.startsWith('--')) die(`${flag} requires a value`);
    if (flag === '--window') {
      selectors.windowTargets.push(value);
    } else {
      const key = flag === '--socket' ? 'socketPath' : 'session';
      if (selectors[key] !== null) die(`${flag} may only be specified once`);
      selectors[key] = value;
    }
  }
  if (!selectors.socketPath) die('--socket is required');
  if (!path.isAbsolute(selectors.socketPath)) die('--socket must be an absolute path');
  if (!selectors.session) die('--session is required');
  if (!selectors.windowTargets.length) die('--window is required (repeat for each target)');
  requireEnv();
  const { body } = await api('POST', '/api/cli/ext-reviews', selectors);
  if (!body || typeof body.id !== 'string' || !body.id
      || typeof body.url !== 'string' || !body.url) {
    die('invalid review creation response: expected id and url');
  }
  out({ ...body, url: new URL(body.url, BASE).href });
};

const isReviewId = (value) => value && (!value.startsWith('-') || /^[-_A-Za-z0-9]{21}$/.test(value));

const cmdExtReviewGet = async (args) => {
  if (args.length !== 1 || !isReviewId(args[0])) die('exactly one Review ID is required');
  requireEnv();
  const { body } = await api('GET', `/api/cli/ext-reviews/${encodeURIComponent(args[0])}`);
  out(body);
};

const cmdExtReviewDelete = async (args) => {
  if (args.length !== 1 || !isReviewId(args[0])) die('exactly one Review ID is required');
  requireEnv();
  const { body } = await api('DELETE', `/api/cli/ext-reviews/${encodeURIComponent(args[0])}`);
  out(body);
};

const cmdExternalServerRegister = async (args) => {
  const input = { name: null, socketPath: null };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!['--name', '--socket'].includes(flag)) die(`unknown external-server register option: ${flag}`);
    const value = args[i + 1];
    if (!value || value.startsWith('--')) die(`${flag} requires a value`);
    const key = flag === '--name' ? 'name' : 'socketPath';
    if (input[key] !== null) die(`${flag} may only be specified once`);
    input[key] = value;
  }
  if (!input.socketPath) die('--socket is required');
  if (!path.isAbsolute(input.socketPath)) die('--socket must be an absolute path');
  if (!input.name) die('--name is required');
  requireEnv();
  const { body } = await api('POST', '/api/cli/external-servers', input);
  if (!body || typeof body.id !== 'string' || !body.id) {
    die('invalid external server registration response: expected id');
  }
  out(body);
};

const cmdExternalServerList = async (args) => {
  if (args.length) die('external-server list takes no arguments');
  requireEnv();
  const { body } = await api('GET', '/api/cli/external-servers');
  out(body);
};

const cmdExternalServerUnregister = async (args) => {
  if (args.length !== 1 || !isReviewId(args[0])) die('exactly one external server ID is required');
  requireEnv();
  const { body } = await api('DELETE', `/api/cli/external-servers/${encodeURIComponent(args[0])}`);
  out(body);
};

const cmdTabList = async (args) => {
  requireEnv();
  const wsId = flagValue(args, '--workspace') || flagValue(args, '-w');
  const qs = wsId ? `?workspaceId=${encodeURIComponent(wsId)}` : '';
  const { body } = await api('GET', `/api/cli/tabs${qs}`);
  out(body);
};

const cmdTabCreate = async (args) => {
  requireEnv();
  const wsId = flagValue(args, '--workspace') || flagValue(args, '-w');
  const name = flagValue(args, '--name') || flagValue(args, '-n');
  const panelType = flagValue(args, '--type') || flagValue(args, '-t');
  if (!wsId) die('--workspace is required');
  const profileText = flagValue(args, '--launch-profile');
  const { body } = await api('POST', '/api/cli/tabs', {
    ...(profileText ? { launchProfile: JSON.parse(profileText) } : {}),
    workspaceId: wsId,
    ...(name ? { name } : {}),
    ...(panelType ? { panelType } : {}),
  });
  out(body);
};

const resolveWsForTab = (args) => {
  const wsId = flagValue(args, '--workspace') || flagValue(args, '-w');
  if (!wsId) die('--workspace is required');
  return wsId;
};

const cmdTabSend = async (args) => {
  requireEnv();
  // Options stop at TAB_ID. Everything after it is literal message content.
  let i = 0, guarded = false, wsId;
  while (i < args.length) {
    if (args[i] === '--require-empty-codex') { guarded = true; i++; }
    else if (args[i] === '--workspace' || args[i] === '-w') { wsId = args[i + 1]; i += 2; }
    else break;
  }
  const rest = args.slice(i);
  const tabId = rest[0];
  const content = rest.slice(1).join(' ');
  if (!tabId) die('tab ID is required');
  if (!content) die('content is required');
  if (!wsId) die('--workspace is required before tab ID');
  const { body } = await api(
    'POST',
    `/api/cli/tabs/${tabId}/send?workspaceId=${encodeURIComponent(wsId)}`,
    { content, ...(guarded ? { requireEmptyCodex: true } : {}) },
  );
  out(body);
};

const cmdTabInterrupt = async (args) => {
  requireEnv();
  const rest = stripFlags(args, ['--workspace', '-w']);
  const tabId = rest[0];
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const { body } = await api(
    'POST',
    `/api/cli/tabs/${tabId}/interrupt?workspaceId=${encodeURIComponent(wsId)}`,
  );
  out(body);
};

const cmdTabStatus = async (args) => {
  requireEnv();
  const rest = stripFlags(args, ['--workspace', '-w']);
  const tabId = rest[0];
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const { body } = await api(
    'GET',
    `/api/cli/tabs/${tabId}/status?workspaceId=${encodeURIComponent(wsId)}`,
  );
  out(body);
};

const cmdTabResult = async (args) => {
  requireEnv();
  const rest = stripFlags(args, ['--workspace', '-w']);
  const tabId = rest[0];
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const { body } = await api(
    'GET',
    `/api/cli/tabs/${tabId}/result?workspaceId=${encodeURIComponent(wsId)}`,
  );
  out(body);
};

const cmdTabCapture = async (args) => {
  requireEnv();
  const rest = stripFlags(args, ['--workspace', '-w']);
  const tabId = rest[0];
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const { body } = await api(
    'GET',
    `/api/cli/tabs/${tabId}/capture?workspaceId=${encodeURIComponent(wsId)}`,
  );
  out(body);
};

const cmdTabClose = async (args) => {
  requireEnv();
  const rest = stripFlags(args, ['--workspace', '-w']);
  const tabId = rest[0];
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const { resp } = await api(
    'DELETE',
    `/api/cli/tabs/${tabId}?workspaceId=${encodeURIComponent(wsId)}`,
  );
  if (resp.ok) process.stdout.write('ok\n');
};

const cmdTabBrowser = async (args) => {
  requireEnv();
  const sub = args[0];
  const rest = stripFlags(args.slice(1), ['--workspace', '-w', '-o', '--since', '--level', '--method', '--url', '--status', '--request', '--full']);
  const tabId = rest[0];
  if (!sub) die('browser subcommand required (url | screenshot | console | network | eval)');
  if (!tabId) die('tab ID is required');
  const wsId = resolveWsForTab(args);
  const qs = `workspaceId=${encodeURIComponent(wsId)}`;

  switch (sub) {
    case 'url': {
      const { body } = await api('GET', `/api/cli/tabs/${tabId}/browser/url?${qs}`);
      out(body);
      return;
    }
    case 'screenshot': {
      const outPath = flagValue(args, '-o') || flagValue(args, '--output');
      const full = args.includes('--full') ? '1' : '0';
      const path = `/api/cli/tabs/${tabId}/browser/screenshot?${qs}&full=${full}`;
      if (outPath) {
        const resp = await apiRaw('GET', path);
        const buf = Buffer.from(await resp.arrayBuffer());
        fs.writeFileSync(outPath, buf);
        out({ saved: outPath, bytes: buf.byteLength });
      } else {
        const { body } = await api('GET', `${path}&format=base64`);
        out(body);
      }
      return;
    }
    case 'console': {
      const since = flagValue(args, '--since');
      const level = flagValue(args, '--level');
      const params = [qs];
      if (since) params.push(`since=${encodeURIComponent(since)}`);
      if (level) params.push(`level=${encodeURIComponent(level)}`);
      const { body } = await api('GET', `/api/cli/tabs/${tabId}/browser/console?${params.join('&')}`);
      out(body);
      return;
    }
    case 'network': {
      const since = flagValue(args, '--since');
      const method = flagValue(args, '--method');
      const urlFilter = flagValue(args, '--url');
      const status = flagValue(args, '--status');
      const requestId = flagValue(args, '--request');
      const params = [qs];
      if (requestId) params.push(`requestId=${encodeURIComponent(requestId)}`);
      if (since) params.push(`since=${encodeURIComponent(since)}`);
      if (method) params.push(`method=${encodeURIComponent(method)}`);
      if (urlFilter) params.push(`url=${encodeURIComponent(urlFilter)}`);
      if (status) params.push(`status=${encodeURIComponent(status)}`);
      const { body } = await api('GET', `/api/cli/tabs/${tabId}/browser/network?${params.join('&')}`);
      out(body);
      return;
    }
    case 'eval': {
      const expression = rest.slice(1).join(' ');
      if (!expression) die('expression is required');
      const { body } = await api('POST', `/api/cli/tabs/${tabId}/browser/eval?${qs}`, { expression });
      out(body);
      return;
    }
    default:
      die(`unknown browser subcommand: ${sub}. Use url | screenshot | console | network | eval`);
  }
};

const cmdApiGuide = async () => {
  requireEnv();
  const resp = await fetch(`${BASE}/api/cli/api-guide`, {
    headers: { 'X-Pmux-Token': TOKEN },
  });
  if (!resp.ok) die(`HTTP ${resp.status}`);
  process.stdout.write((await resp.text()) + '\n');
};

const flagValue = (args, name) => {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
};

const stripFlags = (args, names) => {
  const result = [];
  let i = 0;
  while (i < args.length) {
    if (names.includes(args[i])) {
      i += 2;
    } else {
      result.push(args[i]);
      i++;
    }
  }
  return result;
};

const usage = () => {
  process.stdout.write(`purplemux CLI

Usage: purplemux <command> [args...]
       purplemux --version

Commands:
  workspaces                               List workspaces
  workspace create --cwd PATH [--name NAME]
                                           Create a workspace and print its JSON
                                           Contract: workspace create response includes initialTab
  workspace delete -w WS --if-empty        Delete an empty workspace and print its JSON result
  ext-review create --socket PATH --session SESSION --window @ID [--window @ID ...]
                                           Create a Review; print JSON with id and browser url
                                           Use a known absolute socket path and exact session name or $ID
  ext-review get ID                        Get a Review by ID
  ext-review delete ID                     Delete only the Review definition
  external-server register --socket PATH --name NAME
                                           Register an external tmux server; print its stable ID
  external-server list                     List registrations with fresh tmux runtime inventory
  external-server unregister ID            Remove registration and internal shadow sessions;
                                           preserve original/discovered external tmux resources
  tab list [-w WS]                         List tabs (optionally scoped to workspace)
  tab capabilities                       Show versioned launch-profile support
  tab initial-launch JSON                Launch one reserved fresh Codex TUI (no composer input)
  tab initial-status OPERATION_ID        Query a launch; unknown is never replayed
  tab create -w WS [-n NAME] [-t TYPE] [--launch-profile JSON]     Create a tab in workspace (type: terminal | claude-code | codex-cli | agent-sessions | web-browser | diff)
  tab send -w WS [--require-empty-codex] TAB_ID CONTENT...  Submit; optional read-only empty composer guard
  tab interrupt -w WS TAB_ID               Interrupt the foreground agent
  tab status -w WS TAB_ID                  Tab status
  tab result -w WS TAB_ID                  Read the latest completed structured agent response
  tab capture -w WS TAB_ID                 Capture the current terminal pane content
  tab close -w WS TAB_ID                   Close a tab
  tab browser url -w WS TAB_ID             Current URL + title of a web-browser tab
  tab browser screenshot -w WS TAB_ID      Capture tab screenshot (PNG). Use -o FILE to save, --full for full page
                          [-o FILE] [--full]
  tab browser console -w WS TAB_ID         Read recent console entries (ring buffer, 500 entries)
                          [--since MS] [--level LEVEL]
  tab browser network -w WS TAB_ID         Read recent network entries, or with --request ID to fetch body
                          [--since MS] [--method M] [--url SUBSTR] [--status CODE] [--request ID]
  tab browser eval -w WS TAB_ID EXPR       Evaluate JS expression inside the tab; returns serialized value
  management-migration plan|get ID|apply JSON  Explicit archive/retire; stop attempts may remain unknown
  project-workspace identity|get [JSON]    Read endpoint identity / durable project binding
  project-workspace ACTION JSON            create, prepare, rename, rename-slot, fence, record-processes, release-shell, delete
                                           See docs/project-workspaces.md; unknown receipt is never replayed
  api-guide                                Print full HTTP API reference
  help                                     Show this usage

Environment:
  PMUX_PORT       Server port (required)
  PMUX_TOKEN      CLI token (required)
`);
};

const main = async () => {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const sub = args[1];
  const rest = args.slice(2);

  switch (cmd) {
    case 'workspace':
      if (sub === 'create') return cmdWorkspaceCreate(rest);
      if (sub === 'delete') return cmdWorkspaceDelete(rest);
      die(`unknown workspace command: ${sub || '(none)'}. Run 'purplemux help' for usage.`);
      break;
    case 'management-migration': {
      requireEnv();
      if(sub==='plan')return out((await api('GET','/api/cli/management-migration')).body);
      if(sub==='get')return out((await api('GET','/api/cli/management-migration?operationId='+encodeURIComponent(rest[0]))).body);
      if(sub==='apply')return out((await api('POST','/api/cli/management-migration',JSON.parse(rest[0]||'{}'))).body);
      return die('management-migration plan|get ID|apply JSON');
    }
    case 'project-workspace': {
      requireEnv();
      if(sub==='identity'){const {body}=await api('GET','/api/cli/project-workspaces');return out(body);}
      const x=JSON.parse(rest[0]||'{}');
      if(sub==='get'){const {body}=await api('GET','/api/cli/project-workspaces?villageId='+encodeURIComponent(x.villageId)+'&projectId='+encodeURIComponent(x.projectId));return out(body);}
      const {body}=await api('POST','/api/cli/project-workspaces',{...x,action:sub});return out(body);
    }
    case 'workspaces':
      return cmdWorkspaces();
    case 'ext-review':
      if (sub === 'create') return cmdExtReviewCreate(rest);
      if (sub === 'get') return cmdExtReviewGet(rest);
      if (sub === 'delete') return cmdExtReviewDelete(rest);
      die(`unknown ext-review command: ${sub || '(none)'}. Run 'purplemux help' for usage.`);
      break;
    case 'external-server':
      if (sub === 'register') return cmdExternalServerRegister(rest);
      if (sub === 'list') return cmdExternalServerList(rest);
      if (sub === 'unregister') return cmdExternalServerUnregister(rest);
      die(`unknown external-server command: ${sub || '(none)'}. Run 'purplemux help' for usage.`);
      break;
    case 'tab':
      switch (sub) {
        case 'list': return cmdTabList(rest);
        case 'capabilities': { requireEnv(); const {body}=await api('GET', '/api/cli/tabs?capabilities=1'); if(body.initialCodexLaunch?.version===1)body.initialCodexLaunch.client=1; if(body.guardedCodexInput?.version===1)body.guardedCodexInput.client=1; return out(body); }
        case 'initial-launch': { requireEnv(); const {body}=await api('POST', '/api/cli/tabs/initial', JSON.parse(rest[0])); return out(body); }
        case 'initial-status': { requireEnv(); const {body}=await api('GET', '/api/cli/tabs/initial?operationId='+encodeURIComponent(rest[0])); return out(body); }
        case 'create': return cmdTabCreate(rest);
        case 'send': return cmdTabSend(rest);
        case 'interrupt': return cmdTabInterrupt(rest);
        case 'status': return cmdTabStatus(rest);
        case 'result': return cmdTabResult(rest);
        case 'capture': return cmdTabCapture(rest);
        case 'close': return cmdTabClose(rest);
        case 'browser': return cmdTabBrowser(rest);
        default: die(`unknown tab command: ${sub || '(none)'}. Run 'purplemux help' for usage.`);
      }
      break;
    case 'api-guide':
      return cmdApiGuide();
    case 'help':
    case '-h':
    case '--help':
      return usage();
    default:
      die(`unknown command: ${cmd}. Run 'purplemux help' for usage.`);
  }
};

main().catch((err) => {
  die(err.message || String(err));
});
