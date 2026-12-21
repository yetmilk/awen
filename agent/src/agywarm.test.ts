// agy 热备进程（agywarm.ts）+ 话说完就收工（roundend.ts），真 agy + 假的 Gemini 接口（和 leadgemini.test.ts 一样的 API Key 模式）：
// - 备用进程起好后拿来跑一轮，跑完后台再起一个；同一个进程不跑第二轮。
// - post_message 的结果带 end: true：同一批里后面的调用照常跑完，然后马上收工（第二次模型调用不等、输出不用）。
// - 没说 end：照旧跑到 agy 自己结束。
// - 备用进程备着的时候死了：现起一个照样跑。
// 要设 AGY_TEST_BIN（agy 的路径）才跑。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { AgyPool } from './agywarm';
import { leadGeminiSpec, runLeadGemini } from './leadgemini';
import { BatchEnd, saysEnd } from './roundend';

const BIN = process.env.AGY_TEST_BIN;
const tools = [
  { name: 'post_message', desc: '在聊天里跟用户说话', schema: { title: z.string() } },
  { name: 'create_task', desc: '开一个事项', schema: { title: z.string() } },
];

async function fakeApi(script: (n: number) => any[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      bodies.push(JSON.parse(raw || '{}'));
      const parts = script(bodies.length);
      const chunk = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-home-'));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const env = { HOME: home, GEMINI_API_KEY: 'test-key', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  return { bodies, env, close: () => (server.close(), fs.rmSync(home, { recursive: true, force: true })) };
}

const fc = (name: string, args: Record<string, unknown>) => ({ functionCall: { name: `mcp_errand_${name}`, args: { ...args, toolSummary: name } } });

test('热备进程跑一轮 + post_message 说 end：同一批的 create_task 照跑，然后收工，不再调模型', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 120_000 }, async () => {
  const api = await fakeApi((n) => (n === 1 ? [fc('post_message', { title: '好的' }), fc('create_task', { title: '测一下' })] : [{ text: '这段收尾不该有' }]));
  const pool = new AgyPool();
  const cmd = { cmd: BIN!, pre: [] };
  try {
    const { spec, key } = leadGeminiSpec({ model: 'gemini-4-neon-high', tools, env: api.env }, cmd);
    pool.warm(spec, key);
    await pool.settled();
    assert.equal(pool.spareCount, 1, '备用进程起好了');
    await new Promise((r) => setTimeout(r, 1500));
    const calls: string[] = [];
    const end = new BatchEnd(300);
    const t0 = Date.now();
    const r = await runLeadGemini({
      cfg: {} as never,
      model: 'gemini-4-neon-high',
      system: '你是 Awen',
      prompt: '帮我开个事项',
      tools,
      call: async (name) => {
        calls.push(name);
        const data = name === 'post_message' ? { ok: true, end: true } : { ok: true };
        if (saysEnd(data)) end.request();
        return { text: JSON.stringify(data) };
      },
      signal: AbortSignal.timeout(100_000),
      pool,
      end,
      cmd,
      env: api.env,
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.warm, true, '用的是备用进程');
    assert.equal(r.cut, true, '话说完收工');
    assert.deepEqual(calls, ['post_message', 'create_task'], '同一批的调用都跑了');
    // 假接口是瞬间回的：第二个请求可能已经发出去了（真接口要几秒，进程结束时它被中途掐掉），但它的输出不会被用上，也不会再调工具
    assert.ok(api.bodies.length <= 2, `模型请求 ${api.bodies.length} 次`);
    assert.equal(r.text, '');
    console.log(`  一轮 ${Date.now() - t0}ms`);
    await pool.settled();
    assert.equal(pool.spareCount, 1, '后台又起好了下一个');
  } finally {
    await pool.close();
    api.close();
  }
});

test('没说 end：照旧跑到 agy 自己结束，最后的文字交回；备用进程死了就现起', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 120_000 }, async () => {
  const api = await fakeApi((n) => (n === 1 ? [fc('post_message', { title: '好的' })] : [{ text: '说完了。' }]));
  const pool = new AgyPool();
  const cmd = { cmd: BIN!, pre: [] };
  try {
    const { spec, key } = leadGeminiSpec({ model: 'gemini-4-neon-high', tools, env: api.env }, cmd);
    pool.warm(spec, key);
    await pool.settled();
    // 把备用进程弄死：pool 扔掉它，这一轮现起
    (pool as any).spares.get(key).kill();
    await new Promise((r) => setTimeout(r, 500));
    const r = await runLeadGemini({
      cfg: {} as never,
      model: 'gemini-4-neon-high',
      system: '你是 Awen',
      prompt: '你好',
      tools,
      call: async () => ({ text: JSON.stringify({ ok: true }) }),
      signal: AbortSignal.timeout(100_000),
      pool,
      end: new BatchEnd(300),
      cmd,
      env: api.env,
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.warm, false);
    assert.equal(r.cut, undefined);
    assert.equal(r.text, '说完了。');
    assert.equal(api.bodies.length, 2);
  } finally {
    await pool.close();
    api.close();
  }
});

test('续聊：第二轮接着同一个会话（模型看得到第一轮），只交增量、不再带系统提示；会话不存在就报 resumeFailed', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 180_000 }, async () => {
  const api = await fakeApi(() => [{ text: '收到。' }]);
  const pool = new AgyPool();
  const cmd = { cmd: BIN!, pre: [] };
  const go = (prompt: string, resume?: string) =>
    runLeadGemini({ cfg: {} as never, model: 'gemini-4-neon-high', system: 'AWEN-SYSTEM-MARK', prompt, tools, call: async () => ({ text: '{}' }), signal: AbortSignal.timeout(100_000), pool, cmd, env: api.env, ...(resume ? { resume } : {}) });
  try {
    const r1 = await go('第一轮：暗号是青蛙');
    assert.equal(r1.ok, true, r1.error);
    assert.ok(r1.session, '报了会话 id');
    // 提前起好接着这个会话的进程
    const { spec, key } = leadGeminiSpec({ model: 'gemini-4-neon-high', tools, env: api.env, resume: r1.session }, cmd);
    pool.warm(spec, key);
    await pool.settled();
    const r2 = await go('第二轮：只有新增', r1.session);
    assert.equal(r2.ok, true, r2.error);
    assert.equal(r2.warm, true, '用的是提前起好的续聊进程');
    assert.equal(r2.session, r1.session, '同一个会话');
    const last = JSON.stringify(api.bodies.at(-1).contents);
    assert.match(last, /第一轮：暗号是青蛙/, '模型看得到第一轮');
    assert.match(last, /第二轮：只有新增/);
    assert.equal((last.match(/AWEN-SYSTEM-MARK/g) ?? []).length, 1, '系统提示只在第一轮给过一次');
    assert.ok((r2.inputChars ?? 0) < 20, '第二轮只交了增量');
    pool.drop(key);
    const r3 = await go('接一个不存在的会话', '00000000-0000-0000-0000-000000000000');
    console.log('  不存在的会话：', JSON.stringify({ ok: r3.ok, resumeFailed: r3.resumeFailed, error: r3.error?.slice(0, 120) }));
    assert.equal(r3.resumeFailed, true, '接不上要报出来，supervisor 改用全量开新会话');
  } finally {
    await pool.close();
    api.close();
  }
});

test('续聊的会话正在跑：拿走后不马上补（补的进程读到的会话会缺这一轮），定时补也不补；warm 之后才起', async () => {
  const pool = new AgyPool({ maxAgeMs: 10 });
  // 假的 agy：起来后一直等着（读 stdin）
  const spec = { cmd: { cmd: process.execPath, pre: ['-e', 'process.stdin.resume()'] }, model: 'm', tools, env: { ...process.env }, resume: 'conv-1' };
  try {
    assert.equal(pool.take(spec, 'k-conv'), undefined);
    pool.sweep();
    assert.equal((pool as any).starting.size, 0, '这一轮还在跑，不起续聊进程');
    pool.warm(spec, 'k-conv');
    assert.equal((pool as any).starting.size, 1, '上一轮结束后才起');
    await pool.settled();
    assert.equal(pool.spareCount, 1);
  } finally {
    await pool.close();
  }
});
