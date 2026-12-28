// 真浏览器 + 真 relay 隔离端到端：收件箱改版为方向 B · 方案 B 单栏卡片时间流（来信分拣台账）。
// 覆盖：
// 1. 电脑端（1280×800）& 手机端（390×844）彻底去掉邮箱四栏状态机（.is-st）和桌面双栏（#ib-detail），仅留来源筛选 + 单栏卡片时间流；
// 2. 易懂短标题：纯附件压缩包不再显示冰冷的「1 个文件」，而是「q4-delivery-metrics.zip（压缩包）」；
// 3. 过滤内部查询指令卡（查：请只读查看.../Users/...）与路径噪音；已分拣条目（待办 / 事项 / 聊天确认）不再亮「没办完」；
// 4. 后台执行流水默认折叠：点卡片原地展开原文与附件，「查看处理过程」仍默认收起，再点才展开时间线；
// 5. 极少数「还没看 / 处理异常」轻量提醒：「N 条待关注」胶囊一键筛选 + 卡片内「现在就看」实时触发分拣；
// 6. 聊天收件箱卡片点击定位并自动展开对应卡片（手机与电脑一致）；展开区归档/撤销与底部折叠「已归档」区；「和 Awen 聊」带入聊天。
// 截图：out/inbox-feed-*.png。用法（仓库根目录）：node relay/test/ui-inbox-feed.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-inbox-feed-'));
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
  if (m.reqId && m.t !== 'sup_run') {
    if (m.t === 'save_upload') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { path: path.join(data, 'uploads', m.name || 'file.zip') } }));
    agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  }
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '测试电脑' },
  projects: [{ id: 'p1', name: '官网改版', path: data, isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'inbox_suggest', 'inbox_done', 'sec_handled', 'readonly_query'],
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
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-ib-feed-'));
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
const until = async (expr, what, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); }
  check(false, what, await ev(`document.querySelector('#view')?.textContent?.slice(0, 360)`));
  return false;
};
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);

try {
  // 准备真实感多来源测试数据
  const tokMain = await wcall({ t: 'inbox', op: 'token_create', name: '主脑收件箱' });
  const tokFs = await wcall({ t: 'inbox', op: 'token_create', name: '飞书通知' });
  const pushExt = async (tok, body) => (await (await fetch(`${base}/api/inbox/hook`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).json()).id;

  // 条目 1：用户本人投的纯压缩包（无 title / 无 text，检验不再显示「1 个文件」，且过滤内部查询指令）
  const blobRes = await (await fetch(`${base}/api/inbox/blob?name=q4-delivery-metrics.zip`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/zip' },
    body: Buffer.from('PK\x03\x04fake-zip-content-metrics'),
  })).json();
  const idZip = (await (await fetch(`${base}/api/inbox`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '', via: 'hotkey', source: '电脑快捷收集', blobs: [blobRes.blob] }),
  })).json()).id;

  // 条目 2：本人投的视觉标注，转成真实事项（验证已分拣不亮「没办完」）
  const idTaskItem = (await (await fetch(`${base}/api/inbox`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: '官网改版首页首屏动效走查与 3 处间距标注', text: '导航栏高度和卡片圆角微调了 3 处，联调直接按这版对齐。', via: 'share', source: '手机分享', blobs: [] }),
  })).json()).id;

  // 立即让 Awen 分拣这两条本人投的
  await wcall({ t: 'inbox', op: 'now' });
  const rSelf = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '本人投的条目分拣轮');
  // 模拟后台触发过一次带本机路径的内部查询（旧版会污染卡片，新版要过滤并收纳到折叠过程）
  await call(rSelf.roundId, 'quick_query', { project: '官网改版', question: `请只读查看收件箱里的压缩包：/Users/test/q4-delivery-metrics.zip`, inbox: [idZip] });
  const td = await call(rSelf.roundId, 'add_todo', { title: '周会同步海外版发版延迟数据' });
  const mkZip = await call(rSelf.roundId, 'mark_inbox', { id: idZip, outcome: 'todo', ref: td.data.todo.id, text: '已解包核对完，海外版审核平均拖延 2.4 天最明显，已记进今天待办。' });
  check(mkZip.ok, '纯压缩包条目分拣为待办成功', JSON.stringify(mkZip));

  const tk = await call(rSelf.roundId, 'create_task', { project: '官网改版', title: '官网改版首页视觉联调', text: '按 3 处标注调整导航栏和圆角', inbox: [idTaskItem] });
  check(tk.ok, '视觉走查条目开事项成功', JSON.stringify(tk));
  const mkTask = await call(rSelf.roundId, 'mark_inbox', { id: idTaskItem, outcome: 'task', ref: tk.data.taskId, text: '已把 3 处视觉标注转进事项继续联调。' });
  check(mkTask.ok, '视觉走查条目记去向成功');
  done(rSelf.roundId);
  await sleep(300);

  // 条目 3：外部来信，发进聊天等用户拍板
  const idChat = await pushExt(tokMain.token, {
    title: '海外版 1.9 商店提审想顺带改隐私协议文案',
    text: '苹果提示 1.9 隐私清单要补一条日志说明，今天下午 4 点前合进发布分支可以吗？',
    from: '林宇（产品）',
  });
  await wcall({ t: 'inbox', op: 'now', id: idChat });
  const rExt = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '外部来信分拣轮');
  await call(rExt.roundId, 'mark_inbox', { id: idChat, outcome: 'hold', text: '涉及对外提审与隐私文案变更，已发进聊天等你拍板。' });
  await call(rExt.roundId, 'post_message', {
    title: '海外版 1.9 隐私协议文案变更等你确认',
    detail: '林宇想在今天 16:00 前合入日志说明条款，已核对未封版。',
    inbox: [idChat],
    options: [
      { label: '同意合入 1.9', text: '同意合入 1.9' },
      { label: '延后下版', text: '延后到下个版本' },
    ],
  });
  done(rExt.roundId);
  await sleep(300);

  // 条目 4：一条刚到还没看（wait），用于测试轻量「待关注」提醒与「现在就看」
  const idWait = await pushExt(tokFs.token, {
    title: '#2048 订单导出偶发超时（华东节点 3 次报错）',
    text: '过去 15 分钟内订单导出接口在华东节点出现 3 次 504 超时。',
    from: '告警同步',
  });

  // 启动桌面端（1280×800）浏览器验证
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(700);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/inbox'; location.reload(); 1`);
  await until(`document.querySelectorAll('.ib-card').length === 4`, '电脑端收件箱加载出 4 张单栏时间流卡片', 8000);

  // 断言 1：彻底砍掉邮箱四栏状态机和桌面双栏，入口无审批数字
  check(await ev(`!document.querySelector('.is-st') && !document.querySelector('[data-ib-tab]') && !document.querySelector('#ib-detail')`), '电脑端已彻底去掉邮箱四栏状态机与双栏布局');
  check(await ev(`!document.body.textContent.includes('要你定') && !document.body.textContent.includes('就这么办') && !document.body.textContent.includes('没办完')`), '电脑端无「要你定 / 就这么办 / 没办完」焦虑文案');
  check(await ev(`document.querySelector('.side-link.ib-side [data-ib-count]').hidden`), '电脑左栏收件箱入口不挂红点或审批数字');

  // 断言 2：纯压缩包易懂短标题，且过滤内部查询指令卡和本机路径（检查用户实际可见的 innerText）
  const zipCardText = await ev(`document.querySelector('[data-ib-card="${idZip}"]')?.innerText ?? ''`);
  check(zipCardText.includes('q4-delivery-metrics.zip（压缩包）') && !zipCardText.includes('1 个文件'), '纯压缩包展示易懂短标题，告别冰冷的「1 个文件」', zipCardText);
  check(!zipCardText.includes('查：请只读查看') && !zipCardText.includes('/Users/test/'), '默认卡片视图不暴露内部查询指令与本机绝对路径', zipCardText);
  check(await ev(`document.querySelector('[data-ib-card="${idZip}"] .ib-dest')?.textContent.includes('打开待办')`), '压缩包卡片直接展示直达待办卡片');

  // 断言 3：转入事项与发进聊天的去向卡片清晰可见
  check(await ev(`document.querySelector('[data-ib-card="${idTaskItem}"] .ib-dest')?.textContent.includes('官网改版首页视觉联调') && document.querySelector('[data-ib-card="${idTaskItem}"] .ib-dest')?.textContent.includes('打开事项')`), '事项条目直接展示直达事项卡片');
  check(await ev(`document.querySelector('[data-ib-card="${idChat}"] .ib-dest')?.textContent.includes('去聊天看')`), '发进聊天的外部来信展示直达 Awen 聊天卡片');

  // 断言 4：横向不溢出 + 拍电脑默认态实测图
  check(await ev(`document.documentElement.scrollWidth <= 1280`), '电脑端 1280 宽不溢出');
  await shot('out/inbox-feed-desk.png');

  // 断言 5：点击卡片原地展开原文与附件，底部「查看处理过程」默认仍折叠，再点才展开
  check(await ev(`!document.querySelector('[data-ib-card="${idZip}"]').classList.contains('open')`), '卡片默认收起原文与过程');
  await click(`[data-ib-card="${idZip}"] .ib-exp-btn`);
  await until(`document.querySelector('[data-ib-card="${idZip}"]').classList.contains('open')`, '点击展开原文与附件');
  check(await ev(`!document.querySelector('[data-ib-card="${idZip}"] .ib-trace-fold')?.classList.contains('open')`), '展开原文后，「查看处理过程」仍默认折叠');
  await click(`[data-ib-card="${idZip}"] [data-ib-trace="${idZip}"]`);
  await until(`document.querySelector('[data-ib-card="${idZip}"] .ib-trace-fold')?.classList.contains('open') && document.querySelector('[data-ib-card="${idZip}"] .tr')?.innerText.includes('待办')`, '点击「查看处理过程」后才展开系统执行流水');
  await ev(`document.querySelector('[data-ib-card="${idZip}"]')?.scrollIntoView({ block: 'center' }); 1`);
  await sleep(150);
  await shot('out/inbox-feed-desk-open.png');

  // 断言 6：来源筛选 & 轻量「1 条待关注」筛选 & 卡片内「现在就看」
  await click('[data-ib-src="x:主脑收件箱"]');
  await until(`document.querySelectorAll('.ib-card').length === 1 && !!document.querySelector('[data-ib-card="${idChat}"]')`, '来源筛选「主脑收件箱」生效');
  await click('[data-ib-src="all"]');
  await until(`document.querySelectorAll('.ib-card').length === 4`, '切回「全部」恢复 4 张卡片');

  await until(`document.querySelector('[data-ib-attn]')?.textContent.includes('1 条待关注')`, '顶栏显示轻量「1 条待关注」胶囊');
  await click('[data-ib-attn]');
  await until(`document.querySelectorAll('.ib-card').length === 1 && !!document.querySelector('[data-ib-card="${idWait}"]')`, '点「待关注」只看还没看条目');
  await click(`[data-ib-now="${idWait}"]`);
  const rNow = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '点「现在就看」触发即时分拣');
  await call(rNow.roundId, 'list_tasks', {});
  const mkWait = await call(rNow.roundId, 'mark_inbox', { id: idWait, outcome: 'done', text: '已核对告警并留痕，华东节点已恢复正常。' });
  check(mkWait.ok, '点「现在就看」后分拣写回成功', JSON.stringify(mkWait));
  done(rNow.roundId);
  await until(`!document.querySelector('[data-ib-attn]') && document.querySelectorAll('.ib-card').length === 4`, '分拣完成后「待关注」提示自动消失并回到完整时间流');

  // 断言 7：归档进入底部折叠「已归档」区 + 撤销恢复
  await click(`[data-ib-card="${idZip}"] [data-ib-arch="${idZip}"]`);
  await until(`!document.querySelector('.ib-feed [data-ib-card="${idZip}"]') && document.querySelector('.ib-arch-toggle')?.textContent.includes('已归档（1 条）')`, '归档后移入底部折叠「已归档」区');
  await click('.toast button');
  await until(`!!document.querySelector('.ib-feed [data-ib-card="${idZip}"]')`, '撤销归档恢复到主时间流');

  // 断言 8：和 Awen 聊 + 聊天收件箱卡片点击直达并自动展开
  await click(`[data-ib-card="${idChat}"] [data-ib-talk="${idChat}"]`);
  await until(`location.hash === '#/' && !!document.querySelector('footer.composer > .ic-bar')`, '点「和 Awen 聊」带着条目进入聊天');
  await click(`.icc-r[data-ib-open="${idChat}"]`);
  await until(`location.hash === '#/inbox/${idChat}' && document.querySelector('[data-ib-card="${idChat}"]')?.classList.contains('open')`, '电脑端点聊天收件箱卡片直达并自动展开该条');

  // 断言 9：手机端（390×844）一致性与零溢出
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/inbox'; location.reload(); 1`);
  await until(`document.querySelectorAll('.ib-card').length === 4 && !document.querySelector('.is-st')`, '手机端同步渲染 4 张单栏卡片且无四栏状态机', 8000);
  check(await ev(`document.querySelector('.ask-seg [data-ib-count]').hidden`), '手机顶栏收件箱入口不挂红点或数字');
  check(await ev(`document.documentElement.scrollWidth <= 390`), '手机端收件箱 390 宽不溢出');
  await shot('out/inbox-feed-phone.png');

  // 手机端：点聊天卡片跳收件箱自动展开
  await click('.ask-seg [data-asktab="chat"]');
  await until(`!!document.querySelector('.icc-r[data-ib-open="${idChat}"]')`, '手机端同级切回聊天无报错');
  await click(`.icc-r[data-ib-open="${idChat}"]`);
  await until(`location.hash === '#/inbox/${idChat}' && document.querySelector('[data-ib-card="${idChat}"]')?.classList.contains('open')`, '手机端点聊天收件箱卡片直接定位展开该条');

  check(!errs.length, '全程零 JS 报错', errs.join('\n'));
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
