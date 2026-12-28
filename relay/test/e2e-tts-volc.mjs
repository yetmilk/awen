import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 火山豆包云端语音朗读端到端真跑验证（真实火山豆包 API + 隔离 relay + 无头 Chrome + Mac 离线可播 + 音色切换 + 缓存隔离 + 回退本机 Kokoro）：
// 用法（仓库根目录，需本机已配置 ~/.config/errand/volc-tts.json 或 VOLC_TTS_CONFIG / VOLC_TTS_API_KEY / VOLC_TTS_APP_ID+VOLC_TTS_ACCESS_TOKEN）：
//   node relay/test/e2e-tts-volc.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const TTS_DIR = process.env.AWEN_TTS_DIR || path.join(os.homedir(), '.awen', 'tts');
const VOLC_CFG = process.env.VOLC_TTS_CONFIG || path.join(os.homedir(), '.config', 'errand', 'volc-tts.json');
const hasVolcCreds =
  Boolean(process.env.VOLC_TTS_API_KEY) ||
  Boolean(process.env.VOLC_TTS_APP_ID && (process.env.VOLC_TTS_ACCESS_TOKEN || process.env.VOLC_TTS_ACCESS_KEY)) ||
  fs.existsSync(VOLC_CFG);

if (!hasVolcCreds) {
  console.error(`缺少真实火山豆包凭证：请设置 VOLC_TTS_API_KEY（或 VOLC_TTS_APP_ID + VOLC_TTS_ACCESS_TOKEN），或写入 ${VOLC_CFG}`);
  process.exit(2);
}

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'volc-tts-e2e-')));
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
  env: {
    ...process.env,
    PORT: String(port),
    DATA_DIR: path.join(tmp, 'relay'),
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
    AUTO_UPDATE_AGENTS: '0',
    ...(fs.existsSync(VOLC_CFG) && !process.env.VOLC_TTS_CONFIG ? { VOLC_TTS_CONFIG: VOLC_CFG } : {}),
  },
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
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-volc-'));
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

let alog = '';
try {
  // 1. 电脑完全离线时，/api/voice/caps 应报告云端可用
  const capsOffline = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json();
  check(capsOffline.tts === true && capsOffline.ttsCloud === true && capsOffline.ttsLocal === false && capsOffline.ttsEngine === 'cloud',
    'Mac 完全离线时 /api/voice/caps 报告豆包云端可用', JSON.stringify(capsOffline));

  // 2. 真实调火山豆包 API 合成首句（默认音色 Vivi 2.0）
  const t0 = Date.now();
  const r1 = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好，我是 Awen，豆包云端语音已经接通了。', rate: 1 }),
  });
  const mp3Buf1 = Buffer.from(await r1.arrayBuffer());
  const firstMs = Date.now() - t0;
  const isMp3 = (b) => b.length > 500 && (b.subarray(0, 3).toString('ascii') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0));
  check(r1.status === 200 && r1.headers.get('content-type') === 'audio/mpeg' && r1.headers.get('x-voice-engine') === 'cloud',
    `真实调用豆包云端 API 成功返回 audio/mpeg（耗时 ${firstMs}ms，${mp3Buf1.length} bytes）`,
    `${r1.status} ${r1.headers.get('content-type')} eng=${r1.headers.get('x-voice-engine')} body=${mp3Buf1.toString('utf8').slice(0, 200)}`);
  check(isMp3(mp3Buf1), '返回音频为合法 MP3 数据流', `head=${mp3Buf1.subarray(0, 8).toString('hex')} len=${mp3Buf1.length}`);

  // 3. 再次请求同句同音色命中缓存
  const tHit = Date.now();
  const r1Hit = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好，我是 Awen，豆包云端语音已经接通了。', rate: 1 }),
  });
  await r1Hit.arrayBuffer();
  check(r1Hit.headers.get('x-voice-cache') === 'hit' && Date.now() - tHit < 300, `二次同句命中缓存（${Date.now() - tHit}ms）`, r1Hit.headers.get('x-voice-cache'));

  // 4. 切换音色（小何 2.0 与魅力苏菲 2.0）：不命中旧缓存，返回不同音频
  const r2 = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好，我是 Awen，豆包云端语音已经接通了。', rate: 1.25, voice: 'zh_female_xiaohe_uranus_bigtts' }),
  });
  const mp3Buf2 = Buffer.from(await r2.arrayBuffer());
  check(r2.status === 200 && r2.headers.get('x-voice-voice') === 'zh_female_xiaohe_uranus_bigtts' && r2.headers.get('x-voice-cache') === 'miss' && isMp3(mp3Buf2),
    `切换音色（小何 2.0 · 1.25x）缓存隔离且真实合成成功（${mp3Buf2.length} bytes）`,
    `${r2.status} voice=${r2.headers.get('x-voice-voice')} cache=${r2.headers.get('x-voice-cache')}`);

  const rSophie = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好，我是 Awen，豆包云端语音已经接通了。', rate: 1, voice: 'zh_female_sophie_uranus_bigtts' }),
  });
  const mp3BufSophie = Buffer.from(await rSophie.arrayBuffer());
  check(rSophie.status === 200 && rSophie.headers.get('x-voice-voice') === 'zh_female_sophie_uranus_bigtts' && rSophie.headers.get('x-voice-cache') === 'miss' && isMp3(mp3BufSophie),
    `切换音色（魅力苏菲 2.0）缓存隔离且真实合成成功（${mp3BufSophie.length} bytes）`,
    `${rSophie.status} voice=${rSophie.headers.get('x-voice-voice')} cache=${rSophie.headers.get('x-voice-cache')}`);

  // 5. 浏览器真实页面：验证云端分段策略、播报设置菜单与真实云端连播（电脑依然离线！）
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`!!window.AwenVoice && typeof S !== 'undefined' && !!S.token`), 'AwenVoice 加载完成', 20000);

  const sampleLong = '好的，这件事我看过了。火山豆包云端语音已经接通，现在哪怕你的 Mac 合上盖子不在身边，手机上也能直接流畅朗读每一条回复。\n\n而且我们给云端大模型专门调了分段策略：第一句依然保持短小快速出声，后面的内容不再切得太碎，而是按 120 到 260 字的自然语义段落交给豆包大模型去发挥真实的语气、重音和停顿。同时缓存也按云端和本机、不同音色严格隔离开，切换声音不会串缓存。\n\n如果你同事没配云端凭证，或者云端偶尔抖动，系统会自动平滑回退到电脑本机的 Kokoro 音色。';
  const cloudChunks = await ev(`window.AwenVoice.sentenceChunks(${JSON.stringify(sampleLong)}, 'cloud')`);
  const localChunks = await ev(`window.AwenVoice.sentenceChunks(${JSON.stringify(sampleLong)}, 'local')`);
  check(cloudChunks.length >= 4 && cloudChunks[0].text.length <= 55 && cloudChunks.every((c) => c.text.length <= 120),
    `云端分段保留段落且收紧块长（云端 ${cloudChunks.length} 段，首段 ${cloudChunks[0]?.text.length} 字，单块 ≤120 字）`,
    JSON.stringify({ cloud: cloudChunks.map((c) => c.text.length), local: localChunks.map((c) => c.text.length) }));

  // 真实浏览器播放豆包云端连播（观测真实请求走 cloud + Web Audio 解码播放完毕）
  const playRes = await ev(`(async () => {
    const engines = [];
    const orig = window.fetch;
    window.fetch = (...a) => orig(...a).then((r) => {
      if (String(a[0]).includes('/api/voice/tts')) engines.push({ status: r.status, engine: r.headers.get('x-voice-engine'), voice: r.headers.get('x-voice-voice') });
      return r;
    });
    const t0 = Date.now();
    await window.AwenVoice.speak('好的，收到了。\\n\\n豆包云端语音测试顺利完成。', { label: '云端连播测试' });
    window.fetch = orig;
    return { elapsed: Date.now() - t0, speaking: window.AwenVoice.speaking(), engines };
  })()`);
  check(!playRes.speaking && playRes.engines.length >= 1 && playRes.engines.every((e) => e.status === 200 && e.engine === 'cloud'),
    `浏览器端 Mac 离线真实豆包云端连播完成（${playRes.elapsed}ms）`, JSON.stringify(playRes));

  // 6. 启动本机 agent 验证双轨共存、播报设置菜单（音色切换 + 管理员配置入口）以及显式 local 通道走真实本机 Kokoro WAV
  if (fs.existsSync(path.join(TTS_DIR, 'venv'))) {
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
    const agent = spawn(path.join(ROOT, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfgFile], {
      cwd: path.join(ROOT, 'agent'),
      env: { ...testAgentEnv(home, cfgFile), AWEN_TTS_DIR: TTS_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    procs.push(agent);
    agent.stdout.on('data', (d) => (alog += d));
    agent.stderr.on('data', (d) => (alog += d));

    const capsBoth = await waitFor(async () => {
      const c = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json();
      return c.ttsLocal ? c : null;
    }, '本机 agent 上线并上报 voice_tts', 60000);
    check(capsBoth.ttsCloud && capsBoth.ttsLocal && capsBoth.ttsEngine === 'cloud', '双轨就绪：云端与本机同时可用且默认优先云端', JSON.stringify(capsBoth));

    // 打开 Awen 聊天页的播报设置菜单，确认豆包云端通道、5 个音色芯片（含魅力苏菲）可切换且无禁用词
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/#/` });
    await waitFor(() => ev(`!!document.querySelector('[data-vc-menu]')`), '顶部播报设置按钮出现', 15000);
    const menuInfo = await ev(`(async () => {
      const tried = [];
      const orig = window.fetch;
      window.fetch = (...a) => orig(...a).then((r) => {
        if (String(a[0]).includes('/api/voice/tts')) tried.push({ status: r.status, engine: r.headers.get('x-voice-engine'), voice: r.headers.get('x-voice-voice') });
        return r;
      });
      document.querySelector('[data-vc-menu]')?.click();
      for (let i = 0; i < 30 && !document.getElementById('vc-menu'); i++) await new Promise((r) => setTimeout(r, 100));
      const m = document.getElementById('vc-menu');
      const txt = m?.innerText || '';
      const voices = [...document.querySelectorAll('[data-vc-voice]')].map((b) => b.dataset.vcVoice);
      document.querySelector('[data-vc-voice="zh_female_sophie_uranus_bigtts"]')?.click();
      const picked = localStorage.getItem('errand.voiceSpeaker');
      document.querySelector('[data-vc-try-voice]')?.click();
      for (let i = 0; i < 40 && !tried.length; i++) await new Promise((r) => setTimeout(r, 150));
      window.AwenVoice.stopSpeak();
      window.fetch = orig;
      document.querySelector('[data-vc-close]')?.click();
      return { open: !!m, txt, voices, picked, tried };
    })()`);
    check(menuInfo.open && menuInfo.txt.includes('豆包云端大模型') && menuInfo.txt.includes('魅力苏菲') && menuInfo.voices.length === 5 && menuInfo.voices.includes('zh_female_vv_uranus_bigtts') && menuInfo.voices.includes('zh_female_sophie_uranus_bigtts') && menuInfo.picked === 'zh_female_sophie_uranus_bigtts' && menuInfo.tried.some((t) => t.status === 200 && t.voice === 'zh_female_sophie_uranus_bigtts') && !/工人|派活/.test(menuInfo.txt),
      `播报设置菜单展示豆包通道与 ${menuInfo.voices.length} 个音色（含魅力苏菲）、可切换并试听成功（无违禁词）`, JSON.stringify(menuInfo));

    const rLocal = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好，我是 Awen，豆包云端语音已经接通了。', rate: 1, engine: 'local' }),
    });
    const wavBuf = Buffer.from(await rLocal.arrayBuffer());
    check(rLocal.status === 200 && rLocal.headers.get('x-voice-engine') === 'local' && wavBuf.subarray(0, 4).toString('ascii') === 'RIFF',
      `显式切本机通道直出 Kokoro WAV（与云端同句不串缓存，${wavBuf.length} bytes）`,
      `${rLocal.status} eng=${rLocal.headers.get('x-voice-engine')}`);
  }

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
