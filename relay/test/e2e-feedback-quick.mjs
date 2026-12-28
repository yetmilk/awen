// 真实路径端到端 + 真浏览器（手机 390 + 电脑 1280）验收：内置一键反馈与管理员反馈池（方案 A）
// 用法（仓库根目录）：node relay/test/e2e-feedback-quick.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-qf-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50',
  LEAD_BATCH_MS: '50',
  LEAD_BATCH_MAX_MS: '100',
  PUSH_WS_QUERY_TOKEN: '1',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) { ok++; console.log('✔', name); }
  else { bad++; console.log('✘', name, extra ?? ''); }
};
for (let i = 0; i < 150; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}
const base = `http://127.0.0.1:${port}`;
const api = async (tok, p, body) => {
  const r = await fetch(`${base}${p}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// 1. 假电脑端（给管理员连上，带 errand 项目，用于验证「一键转事项」）
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  if (m.reqId) agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '家里Mac' },
  projects: [{ id: 'p1', name: 'errand', path: '/tmp/errand', isGit: true, errand: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'],
}));
await sleep(300);

// 2. 管理员登录 + 邀请一个普通成员账号（验证匿名上报、管理员反馈池权限、非管理员 403、按编号回告普通成员）
const adminLogin = await (await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const adminTok = adminLogin.token;

const inv = await api(adminTok, '/api/admin/invites', {});
const signupRes = await (await fetch(`${base}/api/signup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ invite: inv.data.token, username: 'alice_tester', password: 'pw123456' }),
})).json();
const userTok = signupRes.token;
check(!!adminTok && !!userTok, '管理员与内测成员账号就绪');

// 给普通成员连一台假电脑端并写入 Awen 聊天消息 + 报错，供真浏览器现场点击测试
const uTokRes = await api(userTok, '/api/machines', { machineId: 'umac', machineName: '同事Mac' });
const uAgent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${uTokRes.data.token}`);
uAgent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') {
    uAgent.send(JSON.stringify({ t: 'sup_call', reqId: 'sc1', roundId: m.roundId, tool: 'post_message', args: { text: '请问你想查哪个项目的构建日志？在 同事Mac 上没看到记录。' } }));
    setTimeout(() => uAgent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: false, error: 'TimeoutError: tool query_build timed out at /opt/errand/relay/src/lead.ts:412' })), 120);
    return;
  }
  if (m.reqId) uAgent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (uAgent.onopen = r));
uAgent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'umac', name: '同事Mac' },
  projects: [{ id: 'up1', name: 'SecretProj', path: '/Users/alice_tester/SecretProj', isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'],
}));
await sleep(300);

// 让普通成员发一条消息触发 Awen 回复和失败，产生真实聊天现场
const uWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${userTok}`);
const uMsgs = [];
uWs.onmessage = (e) => uMsgs.push(JSON.parse(e.data));
await new Promise((r) => (uWs.onopen = r));
await sleep(200);
uWs.send(JSON.stringify({ t: 'sup_send', text: '帮我查 SecretProj 上午构建为什么失败' }));
for (let i = 0; i < 60; i++) {
  const evs = uMsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  if (evs.some((x) => x.kind === 'sup_msg' && /哪个项目/.test(x.text || ''))) break;
  await sleep(100);
}
await sleep(400);

// 3. 启动无头 Chrome（真浏览器验收手机 390 + 电脑 1280）
const C = process.env.CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-qf-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json();
    wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl;
  } catch {}
  await sleep(200);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const pageErrors = [];
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });

// 1x1 合法 PNG base64
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');

  // ---------- 阶段 A：普通成员 390 手机端就近一键反馈 ----------
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(userTok)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('#timeline .msg .qa-acts [data-qa="feedback"]').length >= 1`), '手机端：消息操作栏出现与复制/回复并排的【反馈】旗标图标');

  // 非管理员调管理员接口应返回 403
  const forbidden = await api(userTok, '/api/feedback/admin');
  check(forbidden.status === 403, '权限隔离：普通成员访问反馈池返回 403', forbidden.status);

  // 点击消息下方【反馈】打开手机半屏抽屉
  await ev(`document.querySelector('#timeline .msg .qa-acts [data-qa="feedback"]').click(); 1`);
  check(await until(`!!document.querySelector('.qf-sheet')`), '手机端：点击旗标弹出底部半屏抽屉');

  // 选择“没听懂”，填一句带敏感项目/路径的说明，展开实时脱敏预览
  await ev(`document.querySelector('[data-qf-kind="misunderstood"]').click(); 1`);
  await ev(`(() => { const ta = document.getElementById('qf-summary'); ta.value = '在 /Users/alice_tester/SecretProj 里刚说过项目名，Awen 没听懂'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await ev(`document.querySelector('[data-qf-toggle-prev]').click(); 1`);
  check(await until(`/已自动替换|<项目>|<路径>/.test(document.querySelector('.qf-redact')?.textContent || '')`, 6000), '服务端实时脱敏预览：自动替换项目名与本机路径', await ev(`document.querySelector('.qf-redact')?.textContent`));
  const prev1 = await ev(`document.querySelector('.qf-redact')?.textContent || ''`);
  check(!/SecretProj|alice_tester|同事Mac|\/Users/.test(prev1) && /分类：没听懂/.test(prev1) && /当前消息/.test(prev1), '脱敏预览无敏感泄露，且带分类和当前消息上下文', prev1);
  await shot('out/qf-mobile-sheet.png');

  // 取消勾选“当前消息”，验证预览实时去掉“当前消息”
  await ev(`document.querySelector('[data-qf-ctx="msg"]').click(); 1`);
  check(await until(`!(document.querySelector('.qf-redact')?.textContent || '').includes('当前消息')`, 6000), '取消勾选上下文芯片后，脱敏预览实时移除对应段落');
  // 重新勾选回来
  await ev(`document.querySelector('[data-qf-ctx="msg"]').click(); 1`);
  await until(`(document.querySelector('.qf-redact')?.textContent || '').includes('当前消息')`, 6000);

  // 点一键发出
  await ev(`document.querySelector('[data-qf-send]').click(); 1`);
  check(await until(`!document.querySelector('.qf-sheet')`, 6000), '手机端：点【一键发出】发送成功并关闭抽屉');

  // 再用 HTTP 接口附截图发一条体验反馈，验证“同天不同体验问题不被过粗去重吞掉”+ 截图存储与权限读取
  const d2 = await api(userTok, '/api/feedback/draft', {
    source: 'quick',
    where: 'secretary',
    kind: 'unsolved',
    summary: '第二次反馈另一个体验问题：回复太长没给结论',
    context: { targetSeq: 99, targetRole: 'awen', targetText: '一段很长的回答' },
    images: [{ name: 'bug.png', dataUrl: TINY_PNG }],
  });
  check(d2.status === 200 && !d2.data.dup && d2.data.images?.length === 1, '同天不同体验反馈不误吞去重，且附截图成功', JSON.stringify(d2.data));
  const s2 = await api(userTok, '/api/feedback/send', { id: d2.data.id });
  check(s2.status === 200 && /^FB-/.test(s2.data.code), '第二条附截图反馈发送成功拿到编号', s2.data?.code);

  // ---------- 阶段 B：管理员 1280 电脑端独立「反馈池」查看、转事项、回告 ----------
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(adminTok)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(`document.body.classList.contains('desk') && !!document.querySelector('#side a[href="#/feedback-pool"]')`, 8000), '电脑端：管理员左栏出现独立「反馈池」入口');

  // 也在电脑端主区验证右键/底栏点击弹出 420px 右侧抽屉（先在管理员聊天发一条消息再点）
  await ev(`window.AwenQuickFeedback.open({ defaultKind: 'unsolved', defaultSummary: '电脑端抽屉测试' }); 1`);
  check(await until(`!!document.querySelector('.qf-drawer') && !!document.querySelector('.qf-redact')`, 6000), '电脑端：弹出右侧 420px 停靠抽屉且默认展开实时脱敏预览');
  await shot('out/qf-desktop-drawer.png');
  await ev(`window.AwenQuickFeedback.close(); 1`);

  // 进入管理员反馈池
  await ev(`document.querySelector('#side a[href="#/feedback-pool"]').click(); 1`);
  check(await until(`document.querySelectorAll('.qf-pcard').length >= 2 && !!document.querySelector('.qf-pool-detail .qf-redact')`, 8000), '电脑端反馈池：展示列表与右侧 420px 脱敏详情栏');
  const poolText = await ev(`document.querySelector('.qf-pool')?.innerText || ''`);
  check(!/alice_tester|SecretProj|同事Mac/.test(poolText) && !/工人|派活/.test(poolText), '反馈池匿名无敏感泄露，且界面无禁用旧称', poolText.slice(0, 200));

  // 验证管理员可正常读取附带截图（HTTP 200 image/png）
  const imgResp = await fetch(`${base}/api/feedback/image?id=${encodeURIComponent(s2.data.id)}&n=0&token=${encodeURIComponent(adminTok)}`);
  check(imgResp.status === 200 && /image\/png/.test(imgResp.headers.get('content-type') || ''), '管理员可读取反馈附带截图', imgResp.status);
  await shot('out/qf-desktop-pool.png');

  // 一键转成事项
  await ev(`document.querySelector('[data-qf-triage]').click(); 1`);
  check(await until(`!!document.querySelector('.qf-dlink a[href^="#/t/"]')`, 8000), '反馈池：点击【一键转成事项】创建真实事项并关联链接');

  // 标记修好并按编号回告用户
  await ev(`(() => { const inp = document.getElementById('qf-res-note'); inp.value = '已修复上下文记忆丢失，刷新网页即可生效'; inp.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await ev(`document.querySelector('[data-qf-resolve]').click(); 1`);
  check(await until(`!!document.querySelector('.qf-resolved-box')`, 8000), '反馈池：点击【标记修好并回告用户】更新为已回告');

  // ---------- 阶段 C：普通成员收到按编号回告 + 设置历史状态同步 ----------
  await sleep(400);
  const userList = await api(userTok, '/api/feedback/list');
  const resolvedItem = (userList.data.items || []).find((x) => x.poolStatus === 'resolved');
  check(!!resolvedItem && /已修复上下文记忆丢失/.test(resolvedItem.replyNote || ''), '用户侧接口：我发过的反馈已同步为已修好且带开发者回告', JSON.stringify(resolvedItem));

  const userSupEvs = uMsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  check(userSupEvs.some((x) => x.kind === 'sup_msg' && /已修好/.test(x.title || '') && /已修复上下文记忆丢失/.test(x.text || '')), '用户侧聊天：实时收到按编号匿名回告通知');

  // 切回普通成员看设置页「我发过的」
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(userTok)}); location.hash = '#/settings/feedback'; location.reload(); 1`);
  check(await until(`/已修好/.test(document.querySelector('#fb-body')?.innerText || '') && /开发者回告：已修复上下文记忆丢失/.test(document.querySelector('#fb-body')?.innerText || '')`, 8000), '用户设置页「我发过的」展示已修好状态与开发者回告');
  check(pageErrors.length === 0, '全流程浏览器零未捕获 JS 报错', pageErrors.join('; '));
} catch (err) {
  bad++;
  console.log('✘', err.stack || err.message);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  try { uWs.close(); } catch {}
  try { uAgent.close(); } catch {}
  try { agent.close(); } catch {}
  try { cdp.close(); } catch {}
  chrome.kill();
  relay.kill();
  await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(bad ? 1 : 0);
}
