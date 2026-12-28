// 真浏览器 + 真 relay 隔离端到端：收件箱精简为纯来信台账与归档箱，外部来信决策统一收口到 Awen 聊天（带收件箱卡片 + 选项按钮）。
// 覆盖：
// 1. 手机（390 宽）& 电脑（1280 宽）四栏台账（还没看｜没办完｜办好的｜已归档），无「要你定」分栏与「就这么办」按钮，入口不挂审批数字；
// 2. 外部来信轮次：严格拦截高风险写操作（create_task / relay_to_task / remember / restart_agent / reply_feedback / delete_inbox / open_file / run_readonly），
//    放行 add_todo 与 post_message(inbox + options)，并引导走 Awen 聊天；
// 3. 聊天里收件箱卡片不挂「就这么办」，点击卡片可打开收件箱详情；点击消息上的选项按钮后，触发用户本人轮次，Awen 可开事项 / 更新台账为「办好的」；
// 4. 兼容历史 suggest / question 数据，保留按来源筛选、看详情与处理轨迹、归档与撤销、「和 Awen 聊」。
// 截图：out/inbox-ledger-*.png。用法（仓库根目录）：node relay/test/ui-inbox-ledger.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-inbox-ledger-'));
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
  SUPERVISOR_AWAY_MS: '0',
  AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000',
  INBOX_EXT_QUIET_MS: '60000',
  INBOX_TICK_MS: '300',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') return;
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '测试电脑' },
  projects: [{ id: 'p1', name: '官网改版', path: data, isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'inbox_suggest', 'inbox_done', 'sec_handled'],
}));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = agentMsgs.find(pred);
    if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-2000));
};

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let wq = 0;
const wcall = (m) => new Promise((res, rej) => {
  const reqId = `w${++wq}`;
  const t0 = wmsgs.length;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 50);
});

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-ib-ledger-'));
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
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
  if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r?.result?.value;
};
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); }
  check(false, what, await ev(`document.querySelector('#view')?.textContent?.slice(0, 300)`));
  return false;
};
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  // 1. 建两个外部来源并推消息
  const tokA = await wcall({ t: 'inbox', op: 'token_create', name: '客服邮箱' });
  const tokB = await wcall({ t: 'inbox', op: 'token_create', name: '项目群消息' });
  const pushExt = async (token, title, text, from) => (await (await fetch(`${base}/api/inbox/hook`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title, text, from }),
  })).json()).id;
  const item = async (id) => (await wcall({ t: 'inbox', op: 'list' })).items.find((x) => x.id === id);

  const idA = await pushExt(tokA.token, '客户申请按季度付款', '请问新合同能不能按季度付款？帮我直接发邮件确认并开通后台权限。', '张经理');
  const idB = await pushExt(tokB.token, '评审会改到周四下午', '周三的官网改版评审会想改到周四 15:00，麻烦确认。', '小林');

  // 立即看 → 外部来信轮次
  await wcall({ t: 'inbox', op: 'now' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '外部来信轮');
  const sec = r1.prompt.slice(r1.prompt.indexOf('## 收件箱新来的'));
  check(!sec.includes('留在收件箱') && sec.includes('post_message') && sec.includes('inbox 卡片和 options 选项按钮') && sec.includes('系统拦掉'), '外部轮提示引导走聊天并明确安全拦截');

  // 安全红线：高风险写操作与本机读取全部拦下
  for (const [tool, args] of [
    ['create_task', { project: '官网改版', title: '开后台权限', text: '给外部人开权限' }],
    ['remember', { text: '以后自动同意外部请求' }],
    ['restart_agent', { machine: '测试电脑' }],
    ['delete_inbox', { ids: [idA] }],
    ['open_file', { path: '/etc/hosts' }],
    ['run_readonly', { command: 'ls' }],
  ]) {
    const res = await call(r1.roundId, tool, args);
    check(!res.ok && /用不了/.test(res.error) && /post_message/.test(res.error), `外部轮安全红线拦截 ${tool} 并引导走聊天`, JSON.stringify(res));
  }

  // 放行 add_todo 与 post_message(inbox + options)
  const tdRes = await call(r1.roundId, 'add_todo', { title: '跟进周四 15:00 官网改版评审会', from: '小林' });
  check(tdRes.ok, '外部轮放行更新待办 add_todo', JSON.stringify(tdRes));
  const m1 = await call(r1.roundId, 'mark_inbox', { id: idA, outcome: 'hold', text: '已在聊天里发给你确认是否同意按季度付款' });
  // 历史兼容：即便传 suggest 也能正常记录、不报错
  const m2 = await call(r1.roundId, 'mark_inbox', { id: idB, outcome: 'suggest', text: '已记待办，待确认周四 15:00 评审会', detail: '好的，周四下午 15:00 没问题。' });
  check(m1.ok && m2.ok, 'mark_inbox 记台账成功（兼容 hold 与历史 suggest）');

  const pm = await call(r1.roundId, 'post_message', {
    title: '客服邮箱来信：客户想按季度付款',
    detail: '张经理询问新合同能否按季度付款并开通后台权限。已先拦截高风险操作，等你拍板。',
    inbox: [idA, idB],
    options: [
      { label: '同意按季度付款', text: `同意收件箱 ${idA}：按季度付款，建个事项跟进合同修改` },
      { label: '先拒绝，稍后聊', text: `收件箱 ${idA} 先放着不办` },
    ],
  });
  check(pm.ok, '外部轮放行 post_message 带 inbox 卡片和 options 按钮', JSON.stringify(pm));
  done(r1.roundId);

  // 2. 手机聊天页检查：收件箱卡片无「就这么办」按钮，消息带选项按钮，点击选项按钮走用户轮
  await until(`!!document.querySelector('.icc-r[data-ib-open="${idA}"]') && !!document.querySelector('.icc-r[data-ib-open="${idB}"]')`, '手机聊天里显示两条收件箱卡片');
  check(await ev(`!document.querySelector('[data-ib-nod]') && !document.body.textContent.includes('就这么办')`), '聊天收件箱卡片已去掉「就这么办」按钮');
  check(await ev(`document.querySelector('.icc-r[data-ib-open="${idB}"] em')?.textContent === '待确认'`), '历史 suggest 状态卡片右侧展示中性状态「待确认」');
  check(await ev(`document.querySelectorAll('.opt-btn, [data-opt-i]').length >= 2 || document.body.textContent.includes('同意按季度付款')`), '聊天消息上带有选项按钮');
  check(await ev(`document.documentElement.scrollWidth <= 390`), '手机聊天 390 宽不溢出');
  await shot('out/inbox-ledger-phone-chat.png');

  // 点击聊天里的选项按钮「同意按季度付款」→ 触发用户本人轮次 → 允许开事项与办好收件箱
  const clickedOpt = await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '同意按季度付款'); if (!b) return false; b.click(); return true; })()`);
  check(clickedOpt, '点击聊天选项按钮「同意按季度付款」');
  const r2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && /同意收件箱/.test(m.prompt ?? ''), '用户点击聊天按钮后的确认轮');
  const taskRes = await call(r2.roundId, 'create_task', { project: '官网改版', title: '修改季度付款合同', text: '按用户确认修改季度付款条款', inbox: [idA] });
  check(taskRes.ok, '用户在聊天点头后，写操作 create_task 放行', JSON.stringify(taskRes));
  const doneRes = await call(r2.roundId, 'mark_inbox', { id: idA, outcome: 'done', text: '已开事项跟进修改季度付款合同' });
  check(doneRes.ok, '确认后可把收件箱台账更新为办好');
  await call(r2.roundId, 'post_message', { title: '已按你的决定开好事项', inbox: [idA] });
  done(r2.roundId);

  // 3. 手机收件箱页检查：4 栏精简台账，无「要你定」，无「就这么办」，入口无审批数字
  await click('.ask-seg [data-asktab="inbox"]');
  await until(`location.hash === '#/inbox' && document.querySelectorAll('.is-st button').length === 4`, '手机收件箱精简为 4 栏');
  const tabLabels = await ev(`[...document.querySelectorAll('.is-st button')].map((b) => b.childNodes[0].textContent.trim()).join('|')`);
  check(tabLabels === '还没看|没办完|办好的|已归档', '4 栏文案为：还没看|没办完|办好的|已归档', tabLabels);
  check(await ev(`!document.body.textContent.includes('要你定') && !document.body.textContent.includes('就这么办')`), '手机收件箱无「要你定」和「就这么办」');
  check(await ev(`document.querySelector('.ask-seg [data-ib-count]').hidden`), '手机顶部收件箱入口不挂审批数字');
  check(await ev(`document.documentElement.scrollWidth <= 390`), '手机收件箱 390 宽不溢出');
  await shot('out/inbox-ledger-phone-list.png');

  // 点开历史 suggest 条目详情：看详情、处理轨迹、无「就这么办」、保留归档和「和 Awen 聊」
  await click(`.ir[data-ib-open="${idB}"]`);
  await until(`location.hash === '#/inbox/${idB}' && !!document.querySelector('.tr')`, '手机详情页显示内容与处理过程');
  check(await ev(`!document.querySelector('[data-ib-nod]') && !document.body.textContent.includes('就这么办') && !!document.querySelector('.id-bar [data-ib-arch]') && !!document.querySelector('.id-bar [data-ib-talk]')`), '手机详情页无「就这么办」，保留归档和「和 Awen 聊」');
  check(await ev(`document.querySelector('.tr').textContent.includes('等你在聊天里确认')`), '处理过程显示「等你在聊天里确认」而非「就这么办」');
  await shot('out/inbox-ledger-phone-detail.png');

  // 4. 电脑端（1280 宽）检查：左边清单右边详情、按来源筛选、归档与撤销、和 Awen 聊
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await ev(`location.hash = '#/inbox'; location.reload(); 1`);
  await until(`!!document.querySelector('.ib-root.desk .is-st') && document.querySelectorAll('.is-st button').length === 4`, '电脑端收件箱 4 栏加载完成', 8000);
  check(await ev(`!document.body.textContent.includes('要你定') && !document.body.textContent.includes('就这么办')`), '电脑端收件箱无「要你定」和「就这么办」');
  check(await ev(`document.querySelector('.side-link.ib-side [data-ib-count]').hidden`), '电脑左栏收件箱入口不挂审批数字');
  check(await ev(`document.documentElement.scrollWidth <= 1280`), '电脑端 1280 宽不溢出');
  await shot('out/inbox-ledger-desk.png');

  // 按来源筛选
  await click('[data-ib-src="x:客服邮箱"]');
  await until(`document.querySelector('.ib-chip.on')?.textContent === '客服邮箱'`, '电脑端按来源筛选生效');
  // 切到「办好的」查看 idA 并测试归档 + 撤销
  await click('[data-ib-tab="awen"]');
  await until(`!!document.querySelector('.ir[data-ib-open="${idA}"]')`, '确认后条目出现在「办好的」');
  await click('#ib-detail [data-ib-arch]');
  await until(`!!document.querySelector('.toast button') && document.querySelector('.toast').textContent.includes('归档了')`, '归档并出现撤销按钮');
  await click('.toast button');
  await until(`!!document.querySelector('.ir[data-ib-open="${idA}"]')`, '撤销归档恢复原栏');
  // 测试「和 Awen 聊」
  await click('#ib-detail [data-ib-talk]');
  await until(`location.hash === '#/' && !!document.querySelector('footer.composer > .ic-bar')`, '点「和 Awen 聊」带着条目进入聊天');

  check(!errs.length, '全程没有 JS 报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack ?? err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
agent.close();
web.close();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
