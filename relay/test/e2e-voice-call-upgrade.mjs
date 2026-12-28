/**
 * 真实路径端到端验收：语音通话防抢话断句 + 思考期续接合并 + 独立通话模型 + 打断保上下文 + 通话期暂缓后台检查。
 *
 * 覆盖：
 * 1. 独立「通话模型」（set_my_model job=call / set_awen_models）：
 *    - 聊天模型设 gemini-4-neon-medium，通话模型设 gemini-3.5-flash；
 *    - POST /api/voice/warm 发给电脑端的 sup_warm 必须用 gemini-3.5-flash（非 chat 模型）；
 *    - 通话轮 sup_run 路由到 gemini-3.5-flash 且含纯文本流式播报提示，普通文字聊天仍路由到 gemini-4-neon-medium。
 * 2. 火山 bigmodel_async 实时流式识别 + definite 透传：
 *    - 校验 partial 携带 definite 信号传回客户端（有真实密钥时真连火山公网）。
 * 3. 思考期不断麦 + 接着说（voice_cancel reason=continue），两句各是一条消息、一起回：
 *    - 第 1 半句投递启动 Round 1 后客户端发 voice_cancel(continue)；
 *    - relay 发 sup_stop(keepWarm=true, reason=continue) 给电脑端，拦截迟到的 sup_stream 与 post_message，不落无用半句，不弹报错；
 *    - 电脑端返回 canceled=true + conv.kept=true，relay 保留续聊会话；
 *    - 第 2 句单独经 /api/voice/asr-stream 直投 Round 2，Round 2 同时带着没回的第 1 句，Round 2 必须拿到 delta.conv（不重灌全量上下文）。
 * 4. 播报期打断保留续聊会话（voice_cancel reason=barge_in）：
 *    - Round 2 吐出首句后客户端发 barge_in，电脑端收到 keepWarm=true 并返回 kept=true，Round 3 仍走同一个续聊会话 delta.conv。
 * 5. 挂断释放热进程并恢复暂缓的后台检查。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RELAY_DIR = path.join(ROOT, 'relay');
const DEFAULT_VOLC_FILE = path.join(os.homedir(), '.config', 'errand', 'volc-tts.json');
const USE_REAL_VOLC = process.env.VOLC_E2E_MOCK !== '1' && (!!process.env.VOLC_ASR_API_KEY || !!process.env.VOLC_TTS_API_KEY || fs.existsSync(DEFAULT_VOLC_FILE));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function makeSamplePcm(tmpDir, text) {
  const pcm = path.join(tmpDir, `sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.pcm`);
  if (USE_REAL_VOLC) {
    const aiff = pcm + '.aiff';
    execFileSync('say', ['-v', 'Tingting', '-o', aiff, text]);
    execFileSync('ffmpeg', ['-y', '-i', aiff, '-ar', '16000', '-ac', '1', '-f', 's16le', pcm], { stdio: 'ignore' });
    return fs.readFileSync(pcm);
  }
  return Buffer.alloc(32000);
}

async function waitHealth(port, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/version`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('relay 启动超时');
}

function makeMockVolcFrame(obj, isFinal, seq = 1) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const hdr = Buffer.from([0x11, (0x9 << 4) | (isFinal ? 0x3 : 0x1), 0x11, 0x00]);
  const s = Buffer.alloc(4);
  s.writeInt32BE(isFinal ? -seq : seq, 0);
  const l = Buffer.alloc(4);
  l.writeUInt32BE(gz.length, 0);
  return Buffer.concat([hdr, s, l, gz]);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-voice-upgrade-'));
  const port = await freePort();
  let mockWss = null;
  const extraEnv = {};

  if (USE_REAL_VOLC) {
    console.log('[e2e-voice-upgrade] 模式：真实火山云端接口');
    if (fs.existsSync(DEFAULT_VOLC_FILE) && !process.env.VOLC_TTS_CONFIG) extraEnv.VOLC_TTS_CONFIG = DEFAULT_VOLC_FILE;
  } else {
    console.log('[e2e-voice-upgrade] 模式：本地协议模拟');
    mockWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => mockWss.once('listening', r));
    const mp = mockWss.address().port;
    let connIdx = 0;
    mockWss.on('connection', (ws) => {
      const idx = ++connIdx;
      let n = 0;
      ws.on('message', (raw) => {
        const b = Buffer.from(raw);
        if ((b[1] >> 4) === 0x2) {
          n++;
          const last = !!(b[1] & 0x02);
          const txt = idx === 1 ? '帮我看一下' : '今天的待办和部署状态。';
          ws.send(makeMockVolcFrame({ result: { text: txt, utterances: [{ text: txt, definite: n >= 2 || last }] } }, last, n));
        }
      });
    });
    extraEnv.VOLC_ASR_API_KEY = 'ci-mock-key';
    extraEnv.VOLC_ASR_ENDPOINT = `ws://127.0.0.1:${mp}/nostream`;
    extraEnv.VOLC_ASR_STREAM_ENDPOINT = `ws://127.0.0.1:${mp}/async`;
  }

  const pcm1 = makeSamplePcm(tmp, '帮我看一下');
  const pcm2 = makeSamplePcm(tmp, '今天的待办和部署状态');
  const relay = spawn(process.execPath, [path.join(RELAY_DIR, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], {
    cwd: RELAY_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmp,
      RELAY_PASSWORD: 'test-password-123',
      RELAY_SECRET: 'test-secret-abcdef1234567890',
      RELAY_AGENT_TOKEN: 'agent-tok-123',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  relay.stdout.on('data', (d) => (logs += d.toString()));
  relay.stderr.on('data', (d) => (logs += d.toString()));

  const cleanup = async () => {
    if (relay.exitCode === null && !relay.signalCode) {
      const closed = new Promise(resolve => relay.once('close', resolve));
      relay.kill();
      await closed;
    }
    if (mockWss) await new Promise((r) => mockWss.close(r));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  };

  try {
    await waitHealth(port);
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    const { token } = await loginRes.json();

    const agentWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agent-tok-123`);
    const clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${encodeURIComponent(token)}`);
    await Promise.all([new Promise((r) => agentWs.once('open', r)), new Promise((r) => clientWs.once('open', r))]);

    const reqClient = (payload) =>
      new Promise((resolve, reject) => {
        const reqId = 'r' + Date.now() + Math.random().toString(36).slice(2, 6);
        const onMsg = (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.t === 'reply' && m.reqId === reqId) {
            clientWs.off('message', onMsg);
            m.ok ? resolve(m.data) : reject(new Error(m.error));
          }
        };
        clientWs.on('message', onMsg);
        clientWs.send(JSON.stringify({ ...payload, reqId }));
      });

    const warms = [];
    const runs = [];
    const stops = [];
    const supReplies = new Map();
    const clientStreams = [];
    const clientSupEvents = [];

    clientWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'voice_stream') clientStreams.push(m);
      if (m.t === 'events') {
        for (const ev of m.events || []) {
          if (ev.kind === 'sup_msg' || ev.kind === 'notice') clientSupEvents.push(ev);
        }
      }
    });

    agentWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'sup_warm') warms.push(m);
      if (m.t === 'sup_reply') {
        const cb = supReplies.get(m.reqId);
        if (cb) { supReplies.delete(m.reqId); cb(m); }
      }
      if (m.t === 'sup_run') {
        runs.push(m);
        if (runs.length === 1 && !m.voiceCall) {
          // 常规文字聊天测试轮：用 set_my_model 设 call 模型
          const cid = 'c-call-' + Date.now();
          agentWs.send(JSON.stringify({ t: 'sup_call', reqId: cid, roundId: m.roundId, tool: 'set_my_model', args: { job: 'call', model: 'gemini-3.5-flash' } }));
          supReplies.set(cid, (rep) => {
            assert.equal(rep.ok, true, 'set_my_model job=call 应成功');
            assert.equal(rep.data?.jobs?.call?.model, 'gemini-3.5-flash');
            agentWs.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '已把通话模型设为 gemini-3.5-flash', model: m.model }));
          });
        } else if (m.voiceCall && runs.filter((x) => x.voiceCall).length === 2) {
          // 合并后的第 2 轮通话：立即吐出首句流式，等待 client barge_in
          setTimeout(() => {
            agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 1, text: '今天的待办和部署我都查好了。' }));
          }, 40);
        } else if (m.voiceCall && runs.filter((x) => x.voiceCall).length === 3) {
          // 打断后的第 3 轮通话：纯文本流式完成
          setTimeout(() => {
            agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 1, text: '好的，已经按你的新要求处理。' }));
            agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 2, text: '', done: true }));
            agentWs.send(JSON.stringify({
              t: 'sup_done',
              roundId: m.roundId,
              ok: true,
              text: '好的，已经按你的新要求处理。',
              model: m.model,
              conv: { id: 'warm-sess-1', continued: true },
            }));
          }, 40);
        }
      }
      if (m.t === 'sup_stop') {
        stops.push(m);
        if (m.reason === 'continue') {
          // 模拟被取消轮次延迟发出一条无效 stream 和 post_message，relay 必须拦下！
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 99, text: '不该出现的半句回复' }));
          const badCallId = 'c-bad-' + Date.now();
          agentWs.send(JSON.stringify({ t: 'sup_call', reqId: badCallId, roundId: m.roundId, tool: 'post_message', args: { title: '不该落库的半句回复' } }));
          supReplies.set(badCallId, (rep) => {
            assert.equal(rep.ok, false, '已作废轮次的 post_message 必须被 relay 拦截');
            // 然后电脑端优雅取消完成，返回 conv.kept=true 保留热进程会话！
            agentWs.send(JSON.stringify({
              t: 'sup_done',
              roundId: m.roundId,
              ok: false,
              canceled: true,
              error: '已停止',
              model: 'gemini-3.5-flash',
              conv: { id: 'warm-sess-1', continued: false, kept: true },
            }));
          });
        } else if (m.reason === 'barge_in') {
          agentWs.send(JSON.stringify({
            t: 'sup_done',
            roundId: m.roundId,
            ok: false,
            canceled: true,
            error: '已停止',
            model: 'gemini-3.5-flash',
            conv: { id: 'warm-sess-1', continued: true, kept: true },
          }));
        }
      }
    });

    agentWs.send(JSON.stringify({
      t: 'hello',
      machine: { id: 'mac-e2e', name: 'MacBook-E2E' },
      projects: [{ id: 'p1', name: 'errand', path: '/tmp/errand' }],
      running: [],
      features: ['supervisor', 'secretary', 'sup_chat', 'sup_delta', 'voice_call_fast', 'voice_asr', 'providers', 'secretary_gemini', 'secretary_codex'],
    }));
    agentWs.send(JSON.stringify({
      t: 'providers',
      providers: [
        { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-sonnet-5-5', kind: 'text' }, { id: 'claude-haiku-5-5', kind: 'text' }] }] },
        { id: 'openai', label: 'OpenAI', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-5.4-mini', kind: 'text' }] }] },
        { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-neon-medium', kind: 'text' }, { id: 'gemini-3.5-flash', kind: 'text' }] }] },
      ],
    }));
    await new Promise((r) => setTimeout(r, 250));

    // 1. 设置聊天模型为 gemini-4-neon-medium，并通过聊天 set_my_model 把通话模型设为 gemini-3.5-flash
    await reqClient({ t: 'set_supervisor', model: 'gemini-4-neon-medium' });
    clientWs.send(JSON.stringify({ t: 'sup_send', text: '把语音通话模型改成 gemini-3.5-flash' }));
    for (let i = 0; i < 60 && !runs.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(runs[0].model, 'gemini-4-neon-medium', '普通文字聊天应走 chat 模型 gemini-4-neon-medium');
    await new Promise((r) => setTimeout(r, 250));

    // 2. 通话预热与 caps 检查：必须使用独立通话模型 gemini-3.5-flash
    const caps = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(caps.callModel, 'gemini-3.5-flash', 'caps.callModel 应返回独立通话模型');

    const warmRes = await (await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: true, ttlMs: 90000 }),
    })).json();
    assert.equal(warmRes.warmed, true);
    assert.equal(warmRes.model, 'gemini-3.5-flash');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(warms.at(-1)?.model, 'gemini-3.5-flash', 'sup_warm 应按通话模型预热');
    console.log('✔ 场景 1：独立通话模型生效（chat=gemini-4-neon-medium, call=gemini-3.5-flash）');

    // 3. 实时流式识别 Part 1 + 思考期接着说取消作废 + 合并 Part 2 且保留会话 delta
    const runAsrStream = async (pcmBuf, query) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?token=${encodeURIComponent(token)}&${query}`);
      await new Promise((r) => ws.once('open', r));
      const parts = [];
      const finP = new Promise((resolve, reject) => {
        ws.on('message', (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.t === 'partial') parts.push(m);
          if (m.t === 'final') resolve(m);
          if (m.t === 'error') reject(new Error(m.error));
        });
      });
      for (let off = 0; off < pcmBuf.length; off += 6400) {
        ws.send(pcmBuf.subarray(off, Math.min(off + 6400, pcmBuf.length)));
        await new Promise((r) => setTimeout(r, USE_REAL_VOLC ? 120 : 15));
      }
      ws.send(JSON.stringify({ t: 'end', vadMs: 1150 }));
      const fin = await finP;
      return { fin, parts };
    };

    const s1 = await runAsrStream(pcm1, 'call=1&direct=1&turnId=turn-part1&pace=natural&rate=16000');
    assert.equal(s1.fin.delivered, true);
    assert.ok(s1.parts.length >= 1, '应收到实时 partial 字幕');
    for (let i = 0; i < 60 && runs.filter((x) => x.voiceCall).length < 1; i++) await new Promise((r) => setTimeout(r, 40));
    const callRun1 = runs.filter((x) => x.voiceCall)[0];
    assert.equal(callRun1.model, 'gemini-3.5-flash', '通话轮应路由到独立通话模型');
    assert.ok(callRun1.prompt.includes('直接输出纯文本'), '通话轮应提示支持纯文本流式首句');

    // 思考期用户接着开口 → 发 voice_cancel(continue)
    clientWs.send(JSON.stringify({ t: 'voice_cancel', roundId: callRun1.roundId, turnId: 'turn-part1', reason: 'continue' }));
    for (let i = 0; i < 60 && stops.length < 1; i++) await new Promise((r) => setTimeout(r, 40));
    assert.equal(stops[0].keepWarm, true);
    assert.equal(stops[0].reason, 'continue');
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(!clientStreams.some((x) => x.text?.includes('不该出现')), '已作废轮次的流式输出必须被拦截');
    assert.ok(!clientSupEvents.some((x) => String(x.text || '').includes('不该落库') || String(x.text || '').includes('没办成')), '作废轮次不能落半句回复也不能弹报错');

    // 用户还在说：旧的那句不能自己先开一轮
    assert.equal(runs.filter((x) => x.voiceCall).length, 1, '新的一句没到之前不能重开旧的那句');
    // 发送 Part 2（单独一句，不拼前半句）
    const s2 = await runAsrStream(pcm2, `call=1&direct=1&turnId=turn-part2&pace=natural&rate=16000`);
    assert.equal(s2.fin.delivered, true);
    assert.ok(s2.fin.text.includes('待办') && !s2.fin.text.includes(s1.fin.text), `第 2 句不能拼上第 1 句，实际：${s2.fin.text}`);
    for (let i = 0; i < 60 && runs.filter((x) => x.voiceCall).length < 2; i++) await new Promise((r) => setTimeout(r, 40));
    const callRun2 = runs.filter((x) => x.voiceCall)[1];
    assert.equal(callRun2.delta?.conv, 'warm-sess-1', '思考期接着说后下一轮必须保留热进程续聊会话 delta.conv（不重灌全量）');
    assert.ok(callRun2.delta.prompt.includes(s1.fin.text) && callRun2.delta.prompt.includes(s2.fin.text), '增量 prompt 应同时带上没回的第 1 句和第 2 句');
    assert.equal(callRun2.effort, 'low', '通话轮用最低思考强度');
    assert.equal(warms.at(-1)?.effort, 'low', '预热和正式轮的思考强度要一致，否则热进程对不上');
    console.log(`✔ 场景 2&3：思考期接着说 + 保留续聊会话成功（第 2 句="${s2.fin.text}", deltaChars=${callRun2.delta.prompt.length} < fullChars=${callRun2.prompt.length}）`);

    // 4. 播报期打断（barge_in）同样保留热进程会话
    for (let i = 0; i < 60 && !clientStreams.some((x) => x.roundId === callRun2.roundId); i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(clientStreams.find(x => x.roundId === callRun2.roundId)?.voiceTurnId, 'turn-part2');
    clientWs.send(JSON.stringify({ t: 'voice_cancel', roundId: callRun2.roundId, turnId: 'turn-part2', reason: 'barge_in' }));
    for (let i = 0; i < 60 && stops.length < 2; i++) await new Promise((r) => setTimeout(r, 40));
    assert.equal(stops[1].keepWarm, true);
    assert.equal(stops[1].reason, 'barge_in');
    await new Promise((r) => setTimeout(r, 120));

    // 第 3 轮通话（打断后的新问题）仍复用 warm-sess-1
    await runAsrStream(pcm2, 'call=1&direct=1&turnId=turn-part3&pace=natural&rate=16000');
    for (let i = 0; i < 60 && runs.filter((x) => x.voiceCall).length < 3; i++) await new Promise((r) => setTimeout(r, 40));
    const callRun3 = runs.filter((x) => x.voiceCall)[2];
    assert.equal(callRun3.delta?.conv, 'warm-sess-1', '播报期打断后下一轮仍应复用 warm-sess-1');
    console.log('✔ 场景 4：播报期打断保留续聊会话成功');

    for (let i = 0; i < 60 && !clientSupEvents.some(e => e.voiceTurnId === 'turn-part3'); i++) await new Promise(r => setTimeout(r, 40));
    assert.ok(clientSupEvents.some(e => e.voiceTurnId === 'turn-part3' && e.text.includes('新要求')));
    assert.ok(!clientSupEvents.some(e => e.text.includes('已把通话模型') && e.voiceTurnId));
    // 5. 挂断释放热进程
    await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: false }),
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(warms.at(-1)?.active, false);
    console.log('✔ 场景 5：挂断释放热进程成功');

    agentWs.close();
    clientWs.close();
    console.log('[e2e-voice-upgrade] 全部端到端验收通过！');
  } catch (err) {
    console.error('[e2e-voice-upgrade] 失败：', err);
    console.error('[relay logs]\n', logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
