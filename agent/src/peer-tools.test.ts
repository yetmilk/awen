import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PeerAgentMessage } from '../../shared/collaboration';
import { PeerAgent } from './collaboration';
import { ProjectTools, peerTools } from './peer-tools';
import { leadCodexArgs } from './leadcodex';

function project(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  fs.mkdirSync(root);
  const file = (p: string) => path.join(root, p);
  fs.writeFileSync(file('main.js'), 'one two two');
  const tools = new ProjectTools(root);
  const call = (tool: string, args: Record<string,unknown>) => tools.call(tool, args, new AbortController().signal);
  return { root, file, call };
}

test('仅操作所选目录的普通文件，拒绝链接、敏感文件、越界、二进制和任意命令', async t => {
  const { call, file } = project(t);
  for (const name of ['.env','auth.json','secret.key','../outside']) fs.writeFileSync(file(name), 'private');
  fs.linkSync(file('../outside'), file('hardlink'));
  if (process.platform !== 'win32') fs.symlinkSync(file('../outside'), file('link'));
  fs.writeFileSync(file('bin'), '\u0000');
  for (const path of ['.env','auth.json','secret.key','../outside','foo/../main.js','link','hardlink','bin',file('main.js'),'C:\\main.js'])
    await assert.rejects(call('read_file', { path }));
  assert.doesNotMatch(await call('list_files', { path: '.' }), /\.env|auth.json|secret.key/);
  assert.equal(await call('search_files', { query: 'private' }), '');
  assert.match(await call('search_files', { query: 'one' }), /main.js:1/);
  await assert.rejects(call('run_test', { command: 'echo hi' }));
  await assert.rejects(call('exec', {}));
  await assert.rejects(call('apply_patch', { path: '../new', before: '', after:'test' }));
});

test('逐次读取后才能更改，拒绝陈旧、模糊和覆盖式写入', async t => {
  const { call, file } = project(t);
  const path = 'main.js', patch = { path, before: 'one', after: '$&' };
  await assert.rejects(call('apply_patch', patch), /未读/);
  await call('read_file', { path });
  await assert.rejects(call('apply_patch', { ...patch, before:'two' }), /唯一/);
  fs.appendFileSync(file(path), '!');
  await assert.rejects(call('apply_patch', patch), /变动/);
  await call('read_file', { path });
  await call('apply_patch', patch);
  assert.equal(fs.readFileSync(file(path),'utf8'), '$& two two!');
  await assert.rejects(call('apply_patch', { ...patch, before:'' }));
  await call('apply_patch', { path:'new', before:'', after:'text' });
  assert.equal(fs.readFileSync(file('new'),'utf8'), 'text');
});

test('npm test 只执行测试脚本，不执行 pretest，不继承 Awen 环境变量', async t => {
  const { call, file } = project(t);
  process.env.AWEN_TEST_SECRET = 'from-parent';
  t.after(() => { delete process.env.AWEN_TEST_SECRET; });
  fs.writeFileSync(file('package.json'), JSON.stringify({ scripts: { pretest: 'exit 42', test: 'node test.js' } }));
  fs.writeFileSync(file('test.js'), "console.log(process.env.AWEN_TEST_SECRET || 'clean-test')");
  const result = await call('run_test', {});
  assert.match(result, /退出码 0/);
  assert.match(result, /clean-test/);
  assert.doesNotMatch(result, /from-parent/);
});

test('两个独立电脑端经工具桥读取项目，模型端没有项目目录和 Runner 任务', async t => {
  const { root } = project(t);
  const log: PeerAgentMessage[] = [];
  const abort = new AbortController();
  let done: Promise<void> | undefined;
  const events: string[] = [];
  const host: PeerAgent = new PeerAgent({ enqueue() { assert.fail(); }, stop() { assert.fail(); } }, m => {
    log.push(m);
    if (m.t === 'peer_call' || m.t === 'peer_end') guest.receive(m);
  }, async (model, prompt, _a, call) => {
    assert.equal(model, 'sonnet');
    assert.equal(prompt, 'read');
    return (await call('read_file',{ path: 'main.js' })).text;
  });
  const guest: PeerAgent = new PeerAgent({ enqueue(job) {
    done = job.peerRun!(root, abort.signal, e => events.push(e.kind)).then(s => {
      assert.equal(s, 'idle');
      job.peerCleanup!();
    });
  }, stop() { abort.abort(); } }, m => {
    log.push(m);
    if (m.t === 'peer_ready') host.receive({ t:'peer_model', turn: m.turn, model:'sonnet', prompt:'read' });
    if (m.t === 'peer_reply') host.receive(m);
  }, async () => assert.fail());
  guest.receive({ t:'peer_prepare', turn:'t', sessionId:'s', projectId:'p' });
  await done;
  assert.deepEqual(events, ['tool','tool_result','text','report']);
  assert.deepEqual(log.at(-1), { t:'peer_end', turn:'t', text:'one two two' });
  assert.ok(!JSON.stringify(log).includes(root));
  assert.equal(host.busy, false);
});

test('Codex 协作轮关闭本机命令、技能发现、插件及网页搜索', () => {
  const args = leadCodexArgs({ cwd: '/tmp', model: 'gpt-5.5', projectPeer:true, mcp:'test',
    bridge: { url:'http://localhost', token:'test' }, tools: peerTools });
  for (const arg of ['--ignore-user-config', '--ephemeral', 'read-only', 'features.shell_tool=false', 'features.unified_exec=false',
    'features.apps=false','features.plugins=false','features.view_image=false','features.skip_host_skill_discovery=true','web_search="disabled"'])
    assert.ok(args.includes(arg), arg);
});

test('模型电脑断开时取消在途工具，拒绝迟到的结果', async () => {
  const log: PeerAgentMessage[] = [];
  let cancelled = false;
  const host = new PeerAgent({ enqueue() { assert.fail(); }, stop() { assert.fail(); } }, m => log.push(m),
    async (_m, _p, abort, call) => {
      const result = await call('read_file', { path:'foo' });
      cancelled = abort.signal.aborted && !!result.isError;
      return 'late reply';
    });
  host.receive({ t:'peer_model', turn:'t', model:'sonnet', prompt:'test' });
  const request = log[0];
  if (request.t !== 'peer_call') return assert.fail();
  host.disconnected();
  host.receive({ t:'peer_reply', turn:'t', call:request.call, text:'late result' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.equal(host.busy, false);
  assert.doesNotMatch(JSON.stringify(log), /late/);
});
