const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { render } = require('../astra-statusline.cjs');

const flatten = node => typeof node === 'string' ? node : node.children.map(flatten).join('');
const now = 1700000000;
const thread = {
  model: { display_name: 'Astra', reasoning_level: 'high' },
  usage: { context: { used_percentage: 38 }, cost: { total_cost_usd: 0.416 } },
};
const limits = {
  limit_id: 'codex',
  primary_limit: { used_percent: 61, window_minutes: 300, resets_at: now + 8040 },
  secondary_limit: { used_percent: 41, window_minutes: 10080, resets_at: now + 71 * 3600 },
};
const snapshot = { thread, account: { rate_limits: [limits] } };

test('uses Codex quotas, pacing and reset times instead of estimated cost', () => {
  const tree = render(snapshot, now);
  assert.equal(flatten(tree), 'Astra|E:high|ctx:38%|5h:61%████│░░░→2h14m|7d:41%███░│░░░→2d23h');
  assert.ok(JSON.stringify(tree).includes('#e06060')); // 61% used at ~55% of the window
  assert.ok(JSON.stringify(tree).includes('#8ab28c')); // weekly usage below pace
  assert.equal(flatten(render({ thread })), 'Astra|E:high|$0.42|ctx:38%');
});

test('missing data, zero usage, unusual windows and overage', () => {
  assert.equal(render({}), null);
  const context = { used_tokens: 100000, context_window_size: 1000000 };
  assert.equal(flatten(render({ thread: { usage: { context } } })), 'ctx:10%');
  const quota = { limit_id: 'codex', secondary_limit: { used_percent: 113, window_minutes: 1440 } };
  assert.equal(flatten(render({ account: { rate_limits: [quota] } })), '1d:113%████████');
  quota.secondary_limit = { used_percent: 0, window_minutes: null, resets_at: now - 1 };
  assert.equal(flatten(render({ account: { rate_limits: [quota] } }, now)), 'S:0%░░░░░░░░');
});

test('tracks the displayed workspace, including linked worktrees and tracked edits', t => {
  const root = mkdtempSync(join(tmpdir(), 'astra-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=disabled', ...args],
    { cwd: root, stdio: 'pipe' });
  git('init', '-b', 'main');
  writeFileSync(join(root, 'example'), 'one\n');
  git('add', 'example');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '-m', 'test');
  const linked = join(root, 'other tree');
  git('worktree', 'add', '-b', 'feature', linked);
  writeFileSync(join(linked, 'example'), 'two\nthree\n');
  const view = cwd => render({ thread: { ...thread, workspace: { cwd } } });
  assert.equal(view(root).children[0].props.color, '#e06060');
  assert.equal(flatten(view(linked)), 'feature|wt:other tree|Astra|E:high|+2/-1|$0.42|ctx:38%');
  assert.equal(flatten(view(root)), 'main|Astra|E:high|$0.42|ctx:38%');
});

test('MCP discovery and reads across threads on one stdio connection', () => {
  const uri = 'ui://astra-statusline/footer';
  const read = state => ({ method: 'resources/read',
    params: { uri, _meta: { 'com.openai/codex-statusline-state': state } } });
  const requests = [
    { method: 'initialize' }, { method: 'notifications/initialized' }, { method: 'tools/list' },
    read(snapshot), { method: 'resources/read', params: { uri: 'ui://other' } },
    read({ thread: { model: { display_name: 'Other' } } }),
  ];
  const input = requests.map((request, id) => JSON.stringify({
    jsonrpc: '2.0', id: id === 1 ? undefined : id, ...request,
  })).join('\n') + '\n';
  const output = execFileSync(process.execPath, [require.resolve('../astra-statusline.cjs')],
    { input, encoding: 'utf8' });
  const replies = output.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.id), [0, 2, 3, 4, 5]);
  assert.deepEqual(replies[1].result.tools[0]._meta['openai/ui'].entrypoints,
    [{ type: 'statusline', resourceUri: uri }]);
  const footer = r => flatten(JSON.parse(r.result.contents[0].text));
  assert.match(footer(replies[2]), /^Astra\|E:high\|ctx:38%\|5h:61%/);
  assert.equal(replies[3].error.code, -32602);
  assert.equal(footer(replies[4]), 'Other');
});
