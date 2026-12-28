// node relay/test/ui-awen-room.mjs relay — 方案 A 安静事项页端到端 UI 实测（独立临时数据目录 + 模拟电脑，不触碰真机）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-room-'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-room-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
let log = '', ok = 0, bad = 0, relay, chrome, mac;
const check = (c, name, extra) => { if (c === true) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const boot = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(150); } }
  throw new Error('relay 没起来 ' + log.slice(-1500));
};

const msgs = [];
const connect = async () => {
  mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  mac.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (mac.onopen = r));
  mac.send(JSON.stringify({
    t: 'hello',
    machine: { id: 'mac', name: '示例电脑' },
    projects: [{ id: 'voice', name: 'voice-kit', path: '/tmp/voice-kit', isGit: true }],
    running: [],
    features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now', 'ruledoc'],
  }));
  await sleep(250);
};
const waitRun = async () => {
  for (let i = 0; i < 200; i++) {
    const k = msgs.findIndex((m) => m.t === 'run');
    if (k >= 0) return msgs.splice(k, 1)[0];
    await sleep(30);
  }
  throw new Error('等不到 run');
};

try {
  await boot();
  await connect();
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();
  chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let url;
  for (let i = 0; i < 80 && !url; i++) {
    try {
      const dp = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10);
      url = (await (await fetch(`http://127.0.0.1:${dp}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  const cdp = new WebSocket(url);
  await new Promise((r) => (cdp.onopen = r));
  let cid = 0;
  const pend = new Map();
  const pageErrs = [];
  cdp.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params?.exceptionDetails?.text || 'err');
  };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  await cmd('Runtime.enable');
  const js = async (x) => { const r = (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result; return r?.exceptionDetails ? 'ERR ' + r.exceptionDetails.exception?.description : r?.result?.value; };
  const page = (x) => js(`(() => { const q = s => document.querySelector(s), vis = s => [...document.querySelectorAll(s)].filter(e => e.getClientRects().length); return ${x} })()`);
  const until = async (x, name) => {
    for (let i = 0; i < 60; i++) { if (await page(x) === true) return check(true, name); await sleep(100); }
    check(false, name, JSON.stringify(await page("q('#timeline')?.innerText?.slice(-600)")));
  };
  const shot = async (f) => fs.writeFileSync(`out/awen-room-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  const size = (w, h, mobile) => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
  fs.mkdirSync('out', { recursive: true });

  await size(1280, 820, false);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
  await until("!!q('#nt-project')?.value", '新事项页打开');
  await page("(() => { q('#nt-text').value = '修复语音播报首句卡顿'; q('#nt-text').dispatchEvent(new Event('input', { bubbles: true })); q('#nt-send').click(); return true; })()");
  const run = await waitRun();
  const W = run.sessionId;
  const ev = (event) => mac.send(JSON.stringify({ t: 'event', sessionId: W, event }));

  ev({ kind: 'status', state: 'running' });
  ev({ kind: 'init', claudeSessionId: W, model: 'gemini-2.5-pro' });
  ev({ kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/tmp/voice-kit/audio/chunker.ts' } });
  ev({ kind: 'tool_result', id: 't1', ok: true, output: 'const minBytes = 4096;' });
  ev({ kind: 'tool', id: 't2', name: 'Edit', input: { file_path: '/tmp/voice-kit/audio/chunker.ts', old_string: 'const minBytes = 4096;', new_string: 'const minBytes = 1024;' }, stats: { added: 12, removed: 4 } });
  ev({ kind: 'tool_result', id: 't2', ok: true, output: 'ok' });
  ev({ kind: 'tool', id: 't3', name: 'Edit', input: { file_path: '/tmp/voice-kit/player/queue.ts', old_string: 'bufferedFrames < 3', new_string: 'bufferedFrames < 1' }, stats: { added: 6, removed: 1 } });
  ev({ kind: 'tool_result', id: 't3', ok: true, output: 'ok' });
  ev({ kind: 'tool', id: 't4', name: 'Bash', input: { command: 'npx vitest run tests/audio-stream.test.ts', description: '运行流式音频测试' } });
  ev({ kind: 'tool_result', id: 't4', ok: true, output: '14 passed, 0 failed' });
  ev({ kind: 'report', status: 'done', goalDone: false, text: '排查并修好了首句卡顿，把首帧阈值降到 1024B，14 项测试全部通过。' });
  ev({ kind: 'result', ok: true, durationMs: 12000, turns: 3, summary: '已修好首句卡顿' });
  ev({ kind: 'status', state: 'idle' });

  await until("!!q('.run-toggle.ts-bar') && !!q('#timeline > .r-done')", '方案 A 执行摘要条与回复渲染完成');
  check(await page("q('#timeline > .r-done > .sup-who span')?.textContent === 'Awen'"), '事项内回复身份统一为 Awen（无执行 AI 抬头）');
  check(await page("q('.run-toggle.ts-bar .ts-txt')?.textContent?.includes('改了 2 个文件 (+18 -5)') && q('.run-toggle.ts-bar .ts-txt')?.textContent?.includes('测试通过') && q('.run-toggle.ts-bar .ts-txt')?.textContent?.includes('12 秒')"), '摘要条准确展示改动文件数、增删行、测试通过与耗时', await page("q('.run-toggle.ts-bar')?.innerText"));
  check(await page("q('.run-toggle.ts-bar .ts-act')?.textContent === '展开细节' && vis('#timeline .steps').length === 0"), '默认折叠执行细节');
  check(await page("!q('#side .side-fold')"), '电脑端无独立会话时左栏默认收起「电脑和会话」');
  check(await page("!q('#timeline')?.innerText?.includes('Awen 负责到终点')"), '终点提示简化，无“监工”口吻');
  await shot('desktop-collapsed');

  // 点击展开执行细节（单次点击直接露出详细步骤清单，无需二次点开）
  await page("(q('.run-toggle.ts-bar').click(), 1)");
  await sleep(150);
  check(await page("q('.run-toggle.ts-bar .ts-act')?.textContent === '收起' && vis('#timeline .steps').length === 1 && vis('#timeline .tool').length === 4"), '一键就地展开直接露出全部步骤');
  // 展开编辑 diff
  await page("(() => { const d = q('#timeline .tool[data-icon=edit]'); if (d) d.open = true; return true; })()");
  await sleep(150);
  check(await page("vis('#timeline .patch .d-add').length > 0 && document.documentElement.scrollWidth <= document.documentElement.clientWidth"), '展开可见 inline diff 且 1280px 无横向溢出');
  await shot('desktop-expanded');

  // 再点一次收起
  await page("(q('.run-toggle.ts-bar').click(), 1)");
  await sleep(150);
  check(await page("q('.run-toggle.ts-bar .ts-act')?.textContent === '展开细节' && vis('#timeline .steps').length === 0"), '再次点击平滑收起细节');

  // 手机 390px 视图验证（浅色 + 深色）
  await size(390, 844, true);
  await sleep(250);
  check(await page("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), '手机 390px 无横向溢出');
  await shot('phone-collapsed');
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page("(q('.run-toggle.ts-bar').click(), 1)");
  await sleep(200);
  check(await page("vis('#timeline .steps').length === 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth"), '手机 390px 深色展开细节无溢出');
  await shot('phone-dark-expanded');

  check(pageErrs.length === 0, '全程零前端 JS 异常', pageErrs.join('; '));
} catch (err) {
  bad++;
  console.log('✘', err.stack, log.slice(-800));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill();
relay?.kill();
mac?.close();
await sleep(400);
for (const x of [data, prof]) fs.rmSync(x, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
