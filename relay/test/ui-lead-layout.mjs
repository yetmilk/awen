// 真浏览器检查（本机 Chrome，无头，390 宽）：事项聊天页排版（方案A）
// - 负责 AI 替你回答工人的长消息：标签、“看工人”、时间在正文上面一行小字，正文通栏（不再被挤成中间窄窄一列）
// - 系统提示是细窄条：要注意的（已催负责 AI…）琥珀色，一般的灰色
// - 在跑的工人卡片：不显示英文原文“最近：…”，显示中文短摘要 + 待办进度条
// 截图写到 out/lead-layout-*.png
// 用法（在仓库根目录）：node relay/test/ui-lead-layout.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, [path.resolve(RELAY, 'node_modules/tsx/dist/cli.mjs'),'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里台式机
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'rc', name: 'Remote Claude', path: '/tmp/rc', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

const LONG = '替你回答了工人「接入模型入口交互稿」：请接着做：把 shared/routing.ts 改完（用原始型号 ID、每台电脑各自的型号列表），并继续实现用户选定的方案B：每台电脑一张卡的接入入口（ChatGPT 订阅设备码登录 / OpenAI API Key，Key 安全保存）、手机上能照着做的步骤说明、选型号处只显示原始型号 ID 且列出各家全部可选型号、并按“按能力分工”表真正派活（如美术任务派给 GPT/Codex 工人并回报）。做完跑测试，在自己分支提交，然后报告（不要合并推送）。真实账号实测等我请用户配合。';

try {
  await cmd('Runtime.enable');
  const c = await creply({ t: 'task_create', title: '打通接入新模型（账号入口+按分工派活）', lead: true, text: '打通接入新模型' });
  const A = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI 第一轮');
  a.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  const W = (await creply({ t: 'create_session', projectId: 'pc/rc', text: '接入模型入口交互稿', taskId: A })).data.session.id;
  await sleep(300);
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'text', text: 'Now the provider/view/research parts are done, writing routing.ts' });
  ev(W, { kind: 'tool', id: 't1', name: 'TodoWrite', input: { todos: [
    { content: '入口卡片', status: 'completed' }, { content: '登录方式', status: 'completed' },
    { content: '型号列表', activeForm: '在做型号列表：按电脑列出可选型号', status: 'in_progress' },
    { content: '步骤说明', status: 'pending' }, { content: '按分工派活', status: 'pending' },
  ] } });
  ev(W, { kind: 'tool', id: 't2', name: 'Edit', input: { file_path: '/tmp/rc/shared/routing.ts', old_string: 'a', new_string: 'b' } });
  await sleep(400);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  await sleep(2000);

  // 负责 AI 的消息、系统提示：放进页面里的事件（和服务器推来的格式一样），重画
  const now = Date.now();
  const fake = [
    { kind: 'lead_msg', text: LONG, answered: W, ts: now - 23 * 60000 },
    { kind: 'notice', text: '工人都停了，负责 AI 已经 5 分钟 没有接着做（没派活、没问你、也没标做完）；有工人在等回答：「接入模型入口交互稿」。已催负责 AI 处理（第 1 次）', ts: now - 16 * 60000 },
    { kind: 'lead_msg', text: '替你回答了工人「接入模型入口交互稿」：你 17:52 在“Now writing routing.ts”后停住了。不要停下来等，直接写文件、一直做完全部（routing.ts、入口、步骤说明、按分工派活），跑测试、提交到自己分支，再报告。', answered: W, ts: now - 15 * 60000 },
    { kind: 'lead_msg', system: true, text: '工人「接入模型入口交互稿」这一轮没说清楚就停了', ts: now - 60000 },
  ];
  await js(`(() => { const t = S.tasks.find((x) => x.id === ${JSON.stringify(A)}); const evs = S.events.get(t.leadId) ?? []; let seq = evs.at(-1)?.seq ?? 0;
    S.events.set(t.leadId, [...evs, ...${JSON.stringify(fake)}.map((e) => ({ ...e, seq: ++seq }))]); renderTask(t.id, true); return 1; })()`);
  await sleep(400);

  const ans = JSON.parse(await js(`(() => { const m = document.querySelector('.lead-ans'); if (!m) return '{}'; const h = m.querySelector('.sup-who').getBoundingClientRect(), b = m.querySelector('.lead-ans-body').getBoundingClientRect(), p = m.parentElement.getBoundingClientRect();
    return JSON.stringify({ n: document.querySelectorAll('.lead-ans').length, headAbove: h.bottom <= b.top + 1, bodyW: b.width, feedW: p.width, link: !!m.querySelector('.sup-who .to-worker[href^="#/s/"]'), tag: !!m.querySelector('.sup-who .role-tag'), time: !!m.querySelector('.sup-who time'), lines: Math.round(b.height / parseFloat(getComputedStyle(m.querySelector('.lead-ans-body')).lineHeight)) }); })()`));
  check(ans.n === 2, '负责 AI 替你回答的两条都显示成通栏消息', JSON.stringify(ans));
  check(ans.headAbove && ans.tag && ans.link && ans.time, '标签、“看工人”、时间在正文上面一行', JSON.stringify(ans));
  check(ans.bodyW >= ans.feedW * 0.85, '正文通栏：宽度占满聊天区（≥85%）', JSON.stringify(ans));
  check(ans.lines <= 10, `长消息在手机上不再折成十几行（现在 ${ans.lines} 行）`, JSON.stringify(ans));

  const sys = JSON.parse(await js(`JSON.stringify([...document.querySelectorAll('.lead-sys')].map((d) => ({ warn: d.classList.contains('tone-warn'), text: d.textContent.trim().slice(0, 12), h: d.getBoundingClientRect().height, bg: getComputedStyle(d).backgroundColor })))`));
  check(sys.length === 2 && sys[0].warn && !sys[1].warn, '系统提示：已催负责 AI 的标琥珀色，一般的是灰色', JSON.stringify(sys));
  check(sys[1].h < 40, '一般的系统提示是一行细窄条', JSON.stringify(sys[1]));

  // 工人卡片：展开工人列表
  await js(`document.querySelector('.bar .tw-sum').click(); 1`);
  await sleep(300);
  const tw = JSON.parse(await js(`(() => { const a = document.querySelector('#task-workers a.tw'); return JSON.stringify({ act: a.querySelector('.tw-act').textContent.replace(/\\s+/g, ' ').trim(), segs: a.querySelectorAll('.tw-prog i').length, done: a.querySelectorAll('.tw-prog i.d').length, label: a.querySelector('.tw-prog b')?.textContent }); })()`));
  check(!tw.act.includes('最近') && !/Now the/.test(tw.act) && tw.act.startsWith('在做型号列表'), '工人卡片：不显示英文原文“最近：”，显示中文短摘要', JSON.stringify(tw));
  check(tw.segs === 5 && tw.done === 2 && tw.label === '2/5', '工人卡片：待办进度条 2/5', JSON.stringify(tw));
  await shot('out/lead-layout-mobile.png');

  // 没写待办、只有工具调用：显示工具调用的中文短句，没有进度条
  ev(W, { kind: 'user', text: '接着做' });
  ev(W, { kind: 'tool', id: 't3', name: 'Bash', input: { command: 'npx tsx --test src/routing.test.ts' } });
  ev(W, { kind: 'tool', id: 't4', name: 'TodoWrite', input: { todos: [] } });
  await sleep(500);
  const tw2 = JSON.parse(await js(`(() => { const a = document.querySelector('#task-workers a.tw'); return JSON.stringify({ act: a.querySelector('.tw-act').textContent.replace(/\\s+/g, ' ').trim(), segs: a.querySelectorAll('.tw-prog i').length }); })()`));
  check(tw2.act.startsWith('在跑测试') && tw2.segs === 0, '没有待办时：显示“在跑测试”这样的中文短句，没有进度条', JSON.stringify(tw2));
  await js(`document.querySelector('.bar .tw-sum').click(); 1`);
  await sleep(200);
  await js(`document.querySelector('.page').scrollTop = 0; 1`);
  await shot('out/lead-layout-mobile-feed.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
} finally {
  cdp.close(); chrome.kill(); relay.kill(); a.close(); client.close();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
