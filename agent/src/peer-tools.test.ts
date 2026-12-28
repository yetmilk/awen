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
    done = job.peerRun!(root, abort.signal, e => events.push(e.kind), {} as never).then(s => {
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
  // 项目电脑的目录只交给 relay（同意新范围后才转给模型端）
  assert.ok(!JSON.stringify(log.filter(m => m.t !== 'peer_ready')).includes(root));
  assert.equal(host.busy, false);
});

test('Codex 协作轮关闭本机命令、技能发现、插件及网页搜索', () => {
  const args = leadCodexArgs({ cwd: '/tmp', model: 'gpt-5.5', projectPeer:true, mcp:'test',
    bridge: { url:'http://localhost', token:'test' }, tools: peerTools });
  for (const arg of ['--ignore-user-config', '--ephemeral', 'read-only', 'features.shell_tool=false', 'features.unified_exec=false',
    'features.apps=false','features.plugins=false','features.view_image=false','features.skip_host_skill_discovery=true','web_search="disabled"'])
    assert.ok(args.includes(arg), arg);
});

test('模型电脑断开、连回来服务器说这一轮不算数了：取消在途工具，拒绝迟到的结果', async () => {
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
  host.receive({ t:'peer_held', turns:[] });
  host.receive({ t:'peer_reply', turn:'t', call:request.call, text:'late result' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.equal(host.busy, false);
  assert.doesNotMatch(JSON.stringify(log), /late/);
});

test('search_files 异步分片不阻塞事件循环，跳过大体积构建/缓存目录与二进制，并优先覆盖文档和源码', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-search-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'unity-repo');
  fs.mkdirSync(root);
  // 模拟 Unity 大目录：Library / Temp / Logs / Builds 里放大量噪声文件，应该被默认跳过
  for (const skip of ['Library/Artifacts', 'Temp', 'Logs', 'Builds']) {
    fs.mkdirSync(path.join(root, skip), { recursive: true });
    for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(root, skip, `noise-${i}.txt`), 'NEEDLE_IN_CACHE');
  }
  // 大量美术资源和 .meta 文件，以及二进制扩展名文件
  fs.mkdirSync(path.join(root, 'Assets/Textures'), { recursive: true });
  for (let i = 0; i < 120; i++) {
    fs.writeFileSync(path.join(root, 'Assets/Textures', `tex-${i}.png`), 'NEEDLE_IN_PNG');
    fs.writeFileSync(path.join(root, 'Assets/Textures', `tex-${i}.png.meta`), 'NEEDLE_IN_META');
  }
  // 真正的文档与源码目录
  fs.mkdirSync(path.join(root, 'Docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Assets/Scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Docs/design.md'), '核心机制 NEEDLE_TARGET 在这里');
  fs.writeFileSync(path.join(root, 'Assets/Scripts/Player.cs'), 'public class Player { // NEEDLE_TARGET }');

  // 即使文件上限很小，也应先命中 Docs 和 Assets/Scripts，而不是先撞在缓存或 .meta 上
  const tools = new ProjectTools(root, { searchMaxFiles: 40, searchSliceMs: 1 });
  const hit = await tools.call('search_files', { query: 'NEEDLE_TARGET' }, new AbortController().signal);
  assert.match(hit, /Docs\/design\.md:1/);
  assert.match(hit, /Assets\/Scripts\/Player\.cs:1/);

  // 缓存目录和二进制扩展名不会被搜到（只会在截断说明中提示已跳过）
  const cacheHit = await tools.call('search_files', { query: 'NEEDLE_IN_CACHE' }, new AbortController().signal);
  assert.doesNotMatch(cacheHit, /NEEDLE_IN_CACHE|noise-/);
  assert.match(cacheHit, /已跳过.*Library/);
  const pngHit = await tools.call('search_files', { query: 'NEEDLE_IN_PNG' }, new AbortController().signal);
  assert.doesNotMatch(pngHit, /NEEDLE_IN_PNG|\.png:/);

  // 异步分片：搜索过程中定时器应能正常触发（不卡死事件循环）
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(root, 'src', `mod-${i}.ts`), `export const v${i} = ${i};\n`.repeat(20));
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 2);
  try {
    const bigTools = new ProjectTools(root, { searchSliceMs: 1 });
    await bigTools.call('search_files', { query: 'v249' }, new AbortController().signal);
  } finally {
    clearInterval(timer);
  }
  assert.ok(ticks >= 1, `事件循环在 search_files 期间应至少让出一次（ticks=${ticks}）`);

  // 超时时返回明确可读提示，不抛未捕获异常也不静默空回
  const fastTimeout = new ProjectTools(root, { searchTimeoutMs: 0 });
  const timeoutRes = await fastTimeout.call('search_files', { query: 'v249' }, new AbortController().signal);
  assert.match(timeoutRes, /搜索超时/);

  // 取消信号立即中止
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(tools.call('search_files', { query: 'NEEDLE_TARGET' }, ac.signal));
});
