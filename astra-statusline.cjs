// Codex CLI statusline provider. Each resources/read describes the displayed thread.
const { execFileSync } = require('node:child_process');
const { basename } = require('node:path');
const { createInterface } = require('node:readline');

const uri = 'ui://astra-statusline/footer';
const tool = {
  name: 'statusline',
  title: 'Astra statusline',
  description: 'Show the branch, model, context and quota pacing in the Codex footer.',
  inputSchema: { type: 'object', properties: {} },
  _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: uri }] } },
};

// Match the muted palette in statusline-command.sh.
const red = '#e06060', green = '#8ab28c', amber = '#cdb278', grey = '#6e6e76';
const text = (value, color) => ({ type: 'text', props: { color }, children: [value] });
const compact = value => Array.from(value.replace(/\p{Cc}/gu, '')).slice(0, 80).join('');

// Codex polls even while idle. Cache only Git, keyed by the displayed workspace.
let cached;
function gitSegments(cwd) {
  if (!cwd) return {};
  if (cached?.cwd === cwd && Date.now() < cached.until) return cached.segments;
  const git = (...args) => {
    try {
      return execFileSync('git', ['--no-optional-locks', ...args], {
        cwd, windowsHide: true, timeout: 800, encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
      }).trimEnd();
    } catch {
      return ''; // Outside a repo, missing Git, detached HEAD or a slow diff.
    }
  };
  const segments = {};
  const [dir, common, root] = git('rev-parse', '--path-format=absolute',
    '--git-dir', '--git-common-dir', '--show-toplevel').split('\n');
  if (root) {
    const branch = git('symbolic-ref', '--short', 'HEAD');
    if (branch) segments.branch = text(compact(branch), /^(main|master)$/.test(branch) ? red : amber);
    if (dir !== common) segments.worktree = text('wt:' + compact(basename(root)), grey);

    // The snapshot has no session edit counts. Show staged + unstaged changes vs HEAD.
    const diff = git('diff', '--shortstat', '--no-ext-diff', '--no-textconv',
      '--ignore-submodules=all', 'HEAD', '--');
    const added = diff.match(/(\d+) insertion/)?.[1] || '0';
    const removed = diff.match(/(\d+) deletion/)?.[1] || '0';
    if (added !== '0' || removed !== '0') {
      segments.diff = { type: 'text', children: [text('+' + added, green), '/', text('-' + removed, red)] };
    }
  }
  cached = { cwd, until: Date.now() + 5000, segments };
  return segments;
}

function quotaColor(used, pace) {
  if (pace == null) return used < 45 ? green : used < 70 ? amber : red;
  if (used < 15) return green;
  if (used >= 90) return red;
  const projected = used * 100 / Math.max(pace, 8);
  if (projected < 90) return used < 80 ? green : amber;
  return projected < 110 || used < 25 ? amber : red;
}

function duration(minutes) {
  if (minutes < 60) return minutes + 'm';
  if (minutes % 1440 === 0) return minutes / 1440 + 'd';
  if (minutes % 60 === 0) return minutes / 60 + 'h';
  return minutes + 'm';
}

function countdown(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return days + 'd' + (hours ? hours + 'h' : '');
  return (hours ? hours + 'h' : '') + minutes + 'm';
}

function quota(window, fallback, now) {
  const used = Math.floor(window.used_percent);
  const minutes = window.window_minutes;
  const remaining = window.resets_at - now;
  const pace = minutes > 0 && remaining > 0
    ? Math.max(0, 100 * (1 - remaining / (minutes * 60))) : null;
  const label = minutes > 0 ? duration(minutes) : fallback;
  const children = [text(label + ':' + used + '%', quotaColor(used, pace))];
  const fill = Math.round(Math.max(0, Math.min(100, used)) * 8 / 100);
  const bar = '█'.repeat(fill) + '░'.repeat(8 - fill);
  if (pace == null) {
    children.push(bar);
  } else {
    const i = Math.min(7, Math.floor(pace * 8 / 100));
    children.push(bar.slice(0, i), text('│', '#c8c8cd'), bar.slice(i + 1));
  }
  if (remaining > 0) children.push(text('→' + countdown(remaining), grey));
  return { type: 'text', children };
}

function render(state, now = Date.now() / 1000) {
  const { model, workspace, usage } = state.thread ?? {};
  const { branch, worktree, diff } = gitSegments(workspace?.cwd);
  const parts = [branch, worktree].filter(Boolean);
  const name = model?.display_name || model?.id;
  if (name) parts.push(text(compact(name), '#aa96c8'));
  if (model?.reasoning_level) parts.push(text('E:' + compact(model.reasoning_level), '#82aab9'));
  if (diff) parts.push(diff);

  const limits = state.account?.rate_limits?.find(limit => limit.limit_id === 'codex');
  const cost = usage?.cost?.total_cost_usd;
  if (!limits && cost > 0) parts.push(text('$' + cost.toFixed(2), green));
  const context = usage?.context;
  let used = context?.used_percentage;
  if (used == null && context?.context_window_size > 0 && context.used_tokens != null) {
    used = context.used_tokens * 100 / context.context_window_size;
  }
  if (Number.isFinite(used)) {
    parts.push(text('ctx:' + Math.floor(used) + '%', used < 15 ? green : used < 50 ? amber : red));
  }
  for (const [window, fallback] of [[limits?.primary_limit, 'P'], [limits?.secondary_limit, 'S']]) {
    if (Number.isFinite(window?.used_percent)) parts.push(quota(window, fallback, now));
  }
  if (!parts.length) return null;
  // Keep each bar and its countdown together when a narrow pane wraps.
  return {
    type: 'row', props: { gap: 0, wrap: 'wrap', rowGap: 0 },
    children: parts.map((part, i) => i ? { type: 'text', children: [text('|', grey), part] } : part),
  };
}

function respond(method, params) {
  switch (method) {
    case 'initialize':
      return { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'astra-statusline', version: '1.0.0' } };
    case 'ping': return {};
    case 'tools/list': return { tools: [tool] };
    case 'tools/call':
      if (params.name !== tool.name) throw new Error('Unknown tool');
      return { content: [{ type: 'text', text: 'Statusline resource: ' + uri }] };
    case 'resources/list': return { resources: [{ name: 'footer', uri, mimeType: 'application/json' }] };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'resources/read': {
      if (params.uri !== uri) throw new Error('Unknown resource');
      const state = params._meta?.['com.openai/codex-statusline-state'] ?? {};
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(render(state)) }] };
    }
    default: return undefined;
  }
}

function serve(line) {
  const reply = { jsonrpc: '2.0', id: null };
  try {
    const request = JSON.parse(line);
    if (typeof request?.method !== 'string') {
      reply.error = { code: -32600, message: 'Invalid request' };
    } else {
      if (!Object.hasOwn(request, 'id')) return; // Notification
      reply.id = request.id;
      reply.result = respond(request.method, request.params ?? {});
      if (reply.result === undefined) reply.error = { code: -32601, message: 'Method not found' };
    }
  } catch (error) {
    reply.error = error instanceof SyntaxError
      ? { code: -32700, message: 'Parse error' }
      : { code: -32602, message: 'Invalid parameters' };
  }
  process.stdout.write(JSON.stringify(reply) + '\n');
}

if (require.main === module) createInterface({ input: process.stdin }).on('line', serve);
module.exports = { render };
