import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 本机 Kokoro TTS 端到端真跑验证（隔离 relay + 真 agent + 真 ~/.awen/tts Kokoro v1.1 常驻预热 + 无头 Chrome）：
// 验证：1) 启动预热常驻无冷启动；2) 直出原生 24kHz WAV 无 ffmpeg 开销；3) 切句与段落停顿；4) 前端并发预取 3 句 + Web Audio 无缝连播 + 随时打断。
// 用法（仓库根目录）：node relay/test/e2e-tts-kokoro.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const TTS_DIR = process.env.AWEN_TTS_DIR || path.join(os.homedir(), '.awen', 'tts');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tts-e2e-')));
const home = path.join(tmp, 'home');
const proj = path.join(tmp, 'proj');
for (const d of [home, proj]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: proj, stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(proj, 'a.txt'), 'hi\n');
git('add', '.');
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
const fakeClaude = path.join(tmp, 'claude');
fs.writeFileSync(fakeClaude, '#!/bin/sh\nexit 1\n');
fs.chmodSync(fakeClaude, 0o755);

const procs = [];
const port = await freePort();
const relay = spawn(path.join(ROOT, 'relay/node_modules/.bin/tsx'), ['src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
procs.push(relay);
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}

const cfgFile = path.join(tmp, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`,
  agentToken: 'agtok-123456',
  machineId: 'm1',
  machineName: '测试电脑',
  claudePath: fakeClaude,
  claudeAccounts: [],
  dataDir: path.join(tmp, 'data'),
  projects: [{ id: 'proj', name: 'Proj', path: proj }],
}, null, 2));

let alog = '';
const agent = spawn(path.join(ROOT, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfgFile], {
  cwd: path.join(ROOT, 'agent'),
  env: { ...testAgentEnv(home, cfgFile), AWEN_TTS_DIR: TTS_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
procs.push(agent);
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const auth = { authorization: `Bearer ${login.token}` };
const waitFor = async (fn, what, ms = 60000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error('等不到 ' + what);
};

let ok = 0, bad = 0;
const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-tts-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`,
  '--no-first-run', '--lang=zh-CN', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
procs.push(chrome);

let wsUrl;
for (let i = 0; i < 150 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {}
  await sleep(150);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

try {
  // 1. 等电脑上线且本机音色预热常驻完成
  const caps = await waitFor(async () => {
    const c = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json();
    return c.tts ? c : null;
  }, '电脑上线且上报 voice_tts', 60000);
  check(caps.tts === true, '电脑端上线并上报 voice_tts 能力');

  const warmed = await waitFor(() => alog.includes('[tts] 本机音色已预热常驻'), '启动预热常驻日志', 30000).catch(() => false);
  check(!!warmed && /kokoro.*sid=3/.test(alog), '启动后自动后台预热 Kokoro sid=3 常驻进程', alog.slice(-400));

  // 2. 预热后的真实首句延迟（应无冷启动、直出 audio/wav）
  const t0 = Date.now();
  const r1 = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '好的，这件事我看过了。', rate: 1 }),
  });
  const wavBuf = Buffer.from(await r1.arrayBuffer());
  const firstMs = Date.now() - t0;
  check(r1.status === 200 && r1.headers.get('content-type') === 'audio/wav', '接口直出原生 audio/wav（无 ffmpeg 转码）', `${r1.status} ${r1.headers.get('content-type')}`);
  check(wavBuf.subarray(0, 4).toString('ascii') === 'RIFF' && wavBuf.readUInt32LE(24) === 24000, 'WAV 头合法且保持原生 24kHz 高音质', `sr=${wavBuf.readUInt32LE(24)} bytes=${wavBuf.length}`);
  check(firstMs < 2500, `预热常驻后首句出声耗时快速（实测 ${firstMs}ms）`, `${firstMs}ms`);

  // 3. 打开真实网页验证切句、段落停顿、提前预取 3 句和无缝播放 / 打断
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`!!window.AwenVoice && typeof S !== 'undefined' && !!S.token`), 'AwenVoice 加载完成', 20000);

  const chunks = await ev(`window.AwenVoice.sentenceChunks(${JSON.stringify(
    '好的，这件事我看过了。推送收口那个事项已经上线，单测 62 个全部通过，晚上 9 点 20 合进了 main。\n\n还剩一件要你拍板：iOS 的 App 要不要这周先提 TestFlight？我建议先提，改动不大，风险也可控。\n\n你方便的时候回我一句就行。',
  )})`);
  check(Array.isArray(chunks) && chunks.length >= 3 && chunks.length <= 5, '多段长回复切分合理（首块快出声、后续自然成块不过碎）', JSON.stringify(chunks));
  check(chunks[0].text.length <= 45, `首块短小快出声（${chunks[0]?.text.length} 字）`, chunks[0]?.text);
  check(chunks.some((c) => c.gapMs === 380) && chunks[chunks.length - 1].gapMs === 0, '保留段落间 380ms 自然停顿，末块停顿为 0', JSON.stringify(chunks));

  // 拦截 fetch 观测并发预取行为与真实播放
  const playRes = await ev(`(async () => {
    const reqs = [];
    const orig = window.fetch;
    window.fetch = (...a) => {
      if (String(a[0]).includes('/api/voice/tts')) {
        const idx = reqs.length;
        const body = JSON.parse(a[1]?.body || '{}');
        reqs.push({ idx, startAt: Date.now(), text: body.text });
        return orig(...a).then((r) => { reqs[idx].endAt = Date.now(); reqs[idx].status = r.status; reqs[idx].mime = r.headers.get('content-type'); return r; });
      }
      return orig(...a);
    };
    const text = '好的，这件事我看过了。\\n\\n推送收口那个事项已经上线，单测 62 个全部通过。\\n\\n还剩一件要你拍板：iOS 的 App 要不要提 TestFlight？\\n\\n你方便的时候回我一句就行。';
    const p = window.AwenVoice.speak(text, { label: '测试朗读' });
    await new Promise((r) => setTimeout(r, 1500));
    const startedReqs = reqs.length;
    const isSpeaking = window.AwenVoice.speaking();
    const hasBar = !!document.getElementById('vc-player');
    // 确认已经提前并发发出了至少 3 句预取请求后，测试立刻打断
    window.AwenVoice.stopSpeak();
    await p;
    window.fetch = orig;
    return { startedReqs, isSpeaking, hasBar, afterSpeaking: window.AwenVoice.speaking(), afterBar: !!document.getElementById('vc-player'), reqs };
  })()`);
  check(playRes.startedReqs >= 3, `前端提前并发预取 3 句生效（1.5s 内已发起 ${playRes.startedReqs} 句请求）`, JSON.stringify(playRes));
  check(playRes.isSpeaking && playRes.hasBar && !playRes.afterSpeaking && !playRes.afterBar, '朗读开始 / 显示迷你播放条 / 中途随时打断正常', JSON.stringify(playRes));

  // 完整播完 2 段短句验证无缝连播自然结束
  const fullRes = await ev(`(async () => {
    const t0 = Date.now();
    await window.AwenVoice.speak('好的，收到了。\\n\\n马上帮你处理。', { label: '短句连播' });
    return { elapsed: Date.now() - t0, speaking: window.AwenVoice.speaking() };
  })()`);
  check(!fullRes.speaking && fullRes.elapsed > 1000 && fullRes.elapsed < 15000, `两段连续朗读完整播完并自动结束（总耗时 ${fullRes.elapsed}ms）`, JSON.stringify(fullRes));
  check(!errs.length, '页面零脚本报错', JSON.stringify(errs));
} catch (e) {
  bad++;
  fails.push(String(e));
  console.log('✘ 异常:', e.message, '\n--- rlog ---\n', rlog.slice(-1000), '\n--- alog ---\n', alog.slice(-1000));
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  for (const p of procs) { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } }
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(prof, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
}
