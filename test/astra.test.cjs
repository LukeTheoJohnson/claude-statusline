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
  assert.equal(flatten(render({ thread: { usage: { context } } })), 'ctx:10% 100k/1M');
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

// Run the embedded Claude renderer directly so these checks need no Bash installation.
test('Claude context includes cached tokens and omits unknown usage', () => {
  const script = require('node:fs').readFileSync(require.resolve('../statusline-command.sh'), 'utf8');
  const source = script.slice(script.indexOf("exec node -e '") + 14, script.lastIndexOf("' 2>/dev/null"));
  const run = payload => execFileSync(process.execPath, ['-e', source], {
    input: JSON.stringify(payload), encoding: 'utf8',
  }).replace(/\x1b\[[0-9;]*m/g, '');
  assert.equal(run({}), '');
  assert.equal(run({context_window: {used_percentage: 0}}), 'ctx:0%');
  assert.equal(run({context_window: {used_percentage: 99, context_window_size: 200000, current_usage: {
    input_tokens: 6000, cache_creation_input_tokens: 10000, cache_read_input_tokens: 60000,
  }}}), 'ctx:38% 76k/200k');
});

test('context uses active capacity and preserves custom colour boundaries', () => {
  for (const size of [200000, 1000000]) {
    for (const [percent, color] of [[14, '#8ab28c'], [15, '#cdb278'], [49, '#cdb278'], [50, '#e06060']]) {
      const tree = render({thread: {usage: {context: {
        used_tokens: size * percent / 100, context_window_size: size, used_percentage: 99,
      }}}});
      assert.match(flatten(tree), new RegExp('^ctx:' + percent + '% '));
      assert.equal(tree.children[0].props.color, color);
    }
  }
});

test('turn counts follow local transcripts and ignore tools and partial records', t => {
  const root = mkdtempSync(join(tmpdir(), 'turn-test-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const fs = require('node:fs');
  fs.mkdirSync(join(root, 'sessions'));
  const id = 'test-thread-turns';
  writeFileSync(join(root, 'sessions', 'rollout-' + id + '.jsonl'), [
    {type: 'event_msg', payload: {type: 'user_message', message: 'hello'}},
    {type: 'event_msg', payload: {type: 'agent_message'}},
    {type: 'event_msg', payload: {type: 'user_message', message: 'again'}},
  ].map(JSON.stringify).join('\n') + '\n{"partial":');
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  try {
    const state = {thread: {id}};
    assert.equal(flatten(render(state)), 'turns:2');
    assert.equal(flatten(render(state)), 'turns:2');
    assert.equal(render({thread: {id: 'missing-thread'}}), null);
  } finally {
    if (oldHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldHome;
  }
  const transcript = join(root, 'claude.jsonl');
  writeFileSync(transcript, [
    {type: 'user', uuid: '1', message: {content: 'hello'}},
    {type: 'user', uuid: '1', message: {content: 'hello'}},
    {type: 'user', message: {content: [{type: 'tool_result'}]}},
    {type: 'user', isMeta: true, message: {content: 'system'}},
    {type: 'user', uuid: '2', message: {content: [{type: 'text', text: 'again'}]}},
  ].map(JSON.stringify).join('\n') + '\n{');
  const script = fs.readFileSync(require.resolve('../statusline-command.sh'), 'utf8');
  const source = script.slice(script.indexOf("exec node -e '") + 14, script.lastIndexOf("' 2>/dev/null"));
  const result = execFileSync(process.execPath, ['-e', source], {
    input: JSON.stringify({transcript_path: transcript}), encoding: 'utf8',
  }).replace(/\x1b\[[0-9;]*m/g, '');
  assert.equal(result, 'turns:2');
});
