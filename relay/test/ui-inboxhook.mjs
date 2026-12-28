// 真 relay + 真 HTTP + 真浏览器：收件箱的通用外部接入（relay/src/inboxhttp.ts、inbox.ts 的 push；说明 relay/public/inbox-api.md）。
// 1. 设置页新建令牌 → 首推、重复推、更新、标处理完（Awen 挂的卡跟着撤）、撤回、重新打开；
// 2. 只留底不叫 Awen；超长、太大、写错的报错；限流带 Retry-After；跨来源、吊销后被拒；
// 3. 从 /api/inbox/doc 拿说明，把里面的示例脚本原样跑通；
// 4. 手机、电脑的设置页和收件箱。
// 截图：out/inboxhook-*.png。用法（仓库根目录，要有 python3）：node relay/test/ui-inboxhook.mjs relay
import { execFile } from 'node:child_process';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-inboxhook-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000', INBOX_EXT_QUIET_MS: '1500', INBOX_EXT_MAX_MS: '3000', INBOX_TICK_MS: '300' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 假电脑端（只负责收 Awen 的轮、回工具结果；收件箱、攒批、拦工具都是真的 relay）
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.binaryType = 'arraybuffer';
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') {
    const buf = Buffer.from(e.data);
    const h = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString());
    if (h.final) agent.send(JSON.stringify({ t: 'reply', reqId: h.reqId, ok: true, data: { path: `/tmp/up/${h.name}`, kind: /\.png$/.test(h.name) ? 'image' : 'other' } }));
    return;
  }
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { path: `/tmp/up/${m.name ?? 'f'}` } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'upload'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let wq = 0;
const wcall = (m) => new Promise((res, rej) => { const reqId = `w${++wq}`; const t0 = wmsgs.length; web.send(JSON.stringify({ ...m, reqId })); const iv = setInterval(() => { const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId); if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); } }, 50); });

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('#view')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQklEQVR4nO3PMQ0AIBDAQMC/58cCHUjTU9B0z8xa6+jcSy/eDcwaaoNNQ22wGrSp6RrO7bH7j4ZTGFoMkxeqf+QD2uQBPTm6bXEAAAAASUVORK5CYII=';

const hook = async (token, body, { type = 'application/json', q = '' } = {}) => {
  const r = await fetch(`${base}/api/inbox/hook${q}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...(type ? { 'content-type': type } : {}) }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  return { status: r.status, retry: r.headers.get('retry-after'), ...(await r.json()) };
};
const items = async () => (await wcall({ t: 'inbox', op: 'list' })).items;
const item = async (id) => (await items()).find((x) => x.id === id);
const newTok = async (name) => { const r = await wcall({ t: 'inbox', op: 'token_create', name }); return { token: r.token, id: r.tokens.find((t) => t.name === name && !t.revokedAt).id }; };
const round = () => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen 看收件箱的那一轮');
const noRound = async (ms) => { await sleep(ms); return !agentMsgs.some((m) => m.t === 'sup_run'); };
const py = (file, env) => new Promise((r) => execFile('python3', [file], { env: { ...process.env, ...env } }, (err, out, e2) => r({ code: err ? err.code : 0, out, err: e2 })));

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await ev(`location.hash = '#/settings/hooks'; 1`);

  // 1. 设置页新建令牌，拿页面上给的地址推
  await until(`!!document.querySelector('#hk-name')`, '设置 › 外部接入');
  await ev(`document.querySelector('#hk-name').value = '订单系统'; document.querySelector('[data-hk-form]').requestSubmit(); 1`);
  await until(`!!document.querySelector('#hk-url')`, '新建：显示地址');
  const url = await ev(`document.querySelector('#hk-url').textContent.trim()`);
  const A = { token: url.split('/').pop(), id: (await wcall({ t: 'inbox', op: 'tokens' })).tokens[0].id };
  await shot('out/inboxhook-phone-new.png');
  const viaUrl = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 42, title: '登录页打不开', text: '点登录没反应', from: '小林' }) })).json();
  check(viaUrl.ok && viaUrl.result === 'added', '首推：added', JSON.stringify(viaUrl));
  const id = viaUrl.id;
  const dup = await hook(A.token, { key: '42', title: '登录页打不开', text: '点登录没反应', from: '小林' });
  check(dup.result === 'duplicate' && dup.id === id && (await items()).length === 1, '重复推：还是那一条', JSON.stringify(dup));
  const both = await Promise.all([1, 2, 3].map(() => hook(A.token, { key: 'same', text: '并发' })));
  check(both.map((x) => x.result).sort().join() === 'added,duplicate,duplicate', '同时推三次只进一条', JSON.stringify(both));
  await hook(A.token, { key: 'same', state: 'withdrawn' });
  const up = await hook(A.token, { key: '42', text: '点登录没反应，已有 3 个人反馈' });
  check(up.result === 'updated' && up.id === id && (await item(id)).title === '登录页打不开', '更新：同一条换了内容，没写的字段还在');

  const r1 = await round();
  const p1 = r1.prompt ?? JSON.stringify(r1);
  check(p1.includes('3 个人反馈') && !p1.includes('并发') && p1.includes('这一轮只有外部来的'), 'Awen 看到的是最新内容，撤回的不给她看，还是按外部的话处理');
  const ct = await call(r1.roundId, 'create_task', { project: 'errand', title: 'x', prompt: 'x' });
  check(!ct.ok && /用不了/.test(ct.error), '权限没放宽：外部那一轮照样开不了事项');
  const ask = await call(r1.roundId, 'ask_user', { title: '登录页打不开，要不要开事项修', kind: 'decision', options: ['开', '先不用'] });
  const askId = ask.data?.id ?? ask.data?.ask?.id;
  await call(r1.roundId, 'mark_inbox', { id, outcome: 'ask', ref: askId, text: '挂了待你处理' });
  done(r1.roundId);
  await sleep(300);
  check((await item(id)).status === 'ask', 'Awen 挂了卡：等你点', JSON.stringify(ask));
  check((await hook(A.token, { key: '42', text: '点登录没反应，已有 3 个人反馈' })).result === 'duplicate' && (await noRound(2500)), '看过以后重推一样的：不再叫 Awen');

  // 跨来源：B 拿着 A 的编号动不了 A 的
  const B = await newTok('每日构建');
  const cross = await hook(B.token, { key: '42', state: 'done' });
  check(cross.status === 404 && cross.code === 'not_found' && (await item(id)).status === 'ask', '跨来源：别人的编号标不了完成（404）', JSON.stringify(cross));
  const bOwn = await hook(B.token, { key: '42', text: 'B 自己的 42' });
  check(bOwn.result === 'added' && bOwn.id !== id && (await item(id)).text.includes('3 个人'), '跨来源：同一个编号各是各的，盖不了别人的');
  await hook(B.token, { key: '42', state: 'withdrawn' });
  check((await item(bOwn.id)).outcomes.some((o) => o.text === '来源撤回了') && (await item(bOwn.id)).status === 'arch', '撤回：归档，留底');

  const fin = await hook(A.token, { key: '42', state: 'done' });
  await sleep(500);
  const uasks = [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? [];
  check(fin.result === 'done' && (await item(id)).status === 'arch' && !uasks.some((a) => a.id === askId), '标处理完：归档，Awen 挂的卡跟着撤', JSON.stringify(uasks));
  check((await hook(A.token, { key: '42', state: 'done' })).result === 'duplicate', '再标一次：没变化');
  check((await hook(A.token, { key: '42', state: 'open' })).result === 'reopened', '明确写 open：重新打开');
  const r2 = await round(); done(r2.roundId); // 没写去向，会再交一轮
  const r3 = await round(); await call(r3.roundId, 'mark_inbox', { id, outcome: 'note', text: '知道了' }); done(r3.roundId);
  check((r2.prompt ?? '').includes('你之前写的去向'), '重新交给她时带着上次的去向');

  // 早就有的卡（不是为这条挂的）：Awen 只是把这条指过去，外部说处理完了也不能撤
  await hook(A.token, { key: 'o1', text: '先占一轮' });
  const o1 = await round(); const oldAsk = (await call(o1.roundId, 'ask_user', { title: '要不要续费服务器', kind: 'decision', options: ['续', '不续'] })).data; const oldId = oldAsk?.id ?? oldAsk?.ask?.id;
  await call(o1.roundId, 'mark_inbox', { id: (await items()).find((x) => x.text === '先占一轮').id, outcome: 'note', text: '看了' }); done(o1.roundId);
  const o = await hook(A.token, { key: 'o2', text: '服务器快到期了' });
  const o2 = await round(); await call(o2.roundId, 'mark_inbox', { id: o.id, outcome: 'ask', ref: oldId, text: '已经在问了' }); done(o2.roundId);
  await sleep(200);
  await hook(A.token, { key: 'o2', state: 'done' });
  await sleep(500);
  check([...wmsgs].reverse().find((m) => m.t === 'uasks').asks.some((a) => a.id === oldId) && (await item(o.id)).status === 'arch', '早就有的卡：外部标处理完撤不掉它');

  // 2. 只留底：在设置页点
  await until(`document.querySelectorAll('[data-hk-quiet="1"]').length === 1 || document.querySelectorAll('[data-hk-quiet="1"]').length === 2`, '每个来源有“叫 Awen 看 / 只留底”');
  await click(`[data-hk-quiet="1"][data-id="${A.id}"]`);
  await until(`document.querySelector('[data-hk-quiet="1"][data-id="${A.id}"]').classList.contains('on')`, '点“只留底”就切过去');
  const q = await hook(A.token, { key: 'q1', text: '夜间构建通过' });
  check((await item(q.id)).status === 'keep' && (await noRound(3500)), '只留底：收下了，过了攒批时间也没叫 Awen');
  await hook(A.token, { key: 'q1', text: '夜间构建通过（重跑）' });
  check((await item(q.id)).status === 'keep' && (await noRound(2500)), '只留底：更新了也不叫');

  // 报错
  const long = await hook(B.token, { key: 'long', text: '长'.repeat(23456) });
  check(long.status === 200 && long.truncated?.[0] === 'text' && /23456/.test(long.warnings[0]), '超长：返回里说清截了', JSON.stringify(long));
  await wcall({ t: 'inbox', op: 'archive', id: long.id });
  const plain = await hook(B.token, Buffer.alloc(3 * 1024 * 1024, 'a'), { type: 'text/plain' });
  check(plain.status === 413 && /最大 1MB/.test(plain.error) && plain.code === 'too_large', '纯文本太大：413，文案对', JSON.stringify(plain));
  // 不报长度、边传边超：也要收得到 413，不能只是断线
  const chunked = await new Promise((r) => {
    const rq = http.request(`${base}/api/inbox/hook`, { method: 'POST', headers: { authorization: `Bearer ${B.token}`, 'content-type': 'text/plain' } }, (res) => { let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => r({ status: res.statusCode, body: s })); });
    rq.on('error', (e) => r({ status: 0, body: e.message }));
    for (let i = 0; i < 40; i++) rq.write(Buffer.alloc(100_000, 'a'));
    rq.end();
  });
  check(chunked.status === 413, '分块传超了：也收得到 413', JSON.stringify(chunked));
  // 拿到 413 还一直传：几秒后断开，不陪着耗
  const cut = await new Promise((r) => {
    const t0 = Date.now();
    const rq = http.request(`${base}/api/inbox/hook`, { method: 'POST', headers: { authorization: `Bearer ${B.token}`, 'content-type': 'text/plain' } });
    let st = 0;
    const iv = setInterval(() => rq.write(Buffer.alloc(200_000, 'a')), 50);
    const end = (why) => { clearInterval(iv); clearTimeout(to); rq.destroy(); r({ st, ms: Date.now() - t0, why }); };
    const to = setTimeout(() => end('没断'), 15_000);
    rq.on('response', (res) => { st = res.statusCode; res.resume(); });
    rq.on('error', () => end('断了')); rq.on('close', () => end('断了'));
  });
  check(cut.st === 413 && cut.why === '断了' && cut.ms < 12_000, '拿到 413 还接着传：几秒后断开', JSON.stringify(cut));
  const bad = await Promise.all([hook(B.token, '{oops'), hook(B.token, '[1]'), hook(B.token, { key: 'x'.repeat(201), text: 'a' }), hook(B.token, { key: '1', state: 'closed' }), hook(B.token, { state: 'done' }), hook(B.token, { key: 'n' }), hook(B.token, { files: [{ name: 'a', data: 'data:image/png;base64,xx' }] })]);
  check(bad.map((x) => `${x.status} ${x.code}`).join() === '400 bad_json,400 bad_json,400 bad_key,400 bad_state,400 key_required,400 empty,400 bad_file', '写错的：都有准确的 code', bad.map((x) => x.code).join());
  const old = await hook(B.token, { text: '构建失败', state: 'failure' });
  check(old.status === 200 && old.result === 'added' && old.warnings.length === 1, '以前不带编号的写法：多了别的 state 字段照样收', JSON.stringify(old));
  await wcall({ t: 'inbox', op: 'archive', id: old.id });
  const get = await fetch(`${base}/api/inbox/hook`);
  check(get.status === 405 && (await get.text()).includes('/api/inbox/doc'), 'GET：405，指到说明');

  // 限流
  const C1 = await newTok('刷屏的');
  await wcall({ t: 'inbox', op: 'token_quiet', id: C1.id, quiet: true });
  let lim;
  for (let i = 0; i < 62 && !lim; i++) { const r = await hook(C1.token, { key: 'k', text: '同一条' }); if (r.status !== 200) lim = r; }
  check(lim?.status === 429 && lim.code === 'rate_minute' && Number(lim.retry) >= 1 && Number(lim.retry) <= 60 && lim.retryAfter === Number(lim.retry), '限流：429 + Retry-After', JSON.stringify(lim));
  check((await wcall({ t: 'inbox', op: 'tokens' })).tokens.find((t) => t.id === C1.id).count === 1, '重推没变化的不占条数');

  // 吊销
  await wcall({ t: 'inbox', op: 'token_revoke', id: B.id });
  const rv = await hook(B.token, { key: 'long', state: 'done' });
  check(rv.status === 401 && rv.code === 'bad_token', '吊销后：401');

  // 3. 照着说明里的示例跑
  const doc = await (await fetch(`${base}/api/inbox/doc`)).text();
  check(doc.includes(`${base}/api/inbox/hook`) && !doc.includes('{{BASE}}'), '说明不用登录就能打开，地址是这台的');
  const D = await newTok('示例脚本');
  await wcall({ t: 'inbox', op: 'token_quiet', id: D.id, quiet: true });
  const code = doc.match(/```python\n([\s\S]*?)```/)[1];
  const f = path.join(data, 'sync.py');
  const penv = { AWEN_INBOX_URL: `${base}/api/inbox/hook`, AWEN_INBOX_TOKEN: D.token, AWEN_INBOX_STATE: path.join(data, 'sync-state.json') };
  fs.writeFileSync(f, code);
  const s1 = await py(f, penv), s2 = await py(f, penv);
  fs.writeFileSync(f, code.replace('点登录没反应"', '点登录没反应，又来一个"').replace(/\n.*"ticket-43".*\n/, '\n'));
  const s3 = await py(f, penv);
  fs.writeFileSync(f, code);
  const s4 = await py(f, penv);
  check(s1.code === 0 && s1.out === 'ticket-42 added\nticket-43 added\n' && s2.out === '' && s3.out === 'ticket-42 updated\nticket-43 done\n' && s4.out === 'ticket-42 updated\nticket-43 reopened\n', '说明里的示例脚本原样跑通：新增、不重推、更新、标完成、重新打开', JSON.stringify([s1, s2, s3, s4]));
  const s5 = await py(f, { ...penv, AWEN_INBOX_TOKEN: 'awi_wrong', AWEN_INBOX_STATE: path.join(data, 's5.json') });
  check(s5.code === 1 && /无效或已吊销/.test(s5.err), '令牌不对：脚本停下来说原因', JSON.stringify(s5));

  // 4. 界面
  await ev(`location.reload(); 1`); await sleep(2200);
  await until(`document.querySelectorAll('.hk-row [data-hk-revoke]').length === 3`, '设置页：在用的来源');
  check(await ev(`document.documentElement.scrollWidth <= 390 && [...document.querySelectorAll('.hk-wake')].every((x) => x.scrollWidth <= x.clientWidth + 1)`), '390 宽不溢出');
  await shot('out/inboxhook-phone-settings.png');
  await click('[data-hk-docopen]');
  await until(`document.body.textContent.includes('Awen 收件箱接入说明') && document.body.textContent.includes('字段')`, '“打开看看”：站内阅读说明');
  await sleep(400);
  await shot('out/inboxhook-phone-doc.png');
  await cmd('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: base });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await ev(`location.reload(); 1`); await sleep(2200);
  await until(`!!document.querySelector('[data-hk-doccopy]')`, '电脑设置页也有');
  await cmd('Page.bringToFront');
  await cmd('Runtime.evaluate', { expression: `document.querySelector('[data-hk-doccopy]').click()`, userGesture: true });
  await sleep(800);
  check((await ev(`navigator.clipboard.readText()`)) === doc, '“复制说明”：剪贴板里是整份说明');
  await shot('out/inboxhook-desk-settings.png');
  await ev(`location.hash = '#/inbox/${q.id}'; 1`);
  await until(`document.querySelector('#ib-detail').textContent.includes('设成了不叫她看') && !!document.querySelector('#ib-detail [data-ib-redo]')`, '收件箱：标着“只留底”，能让 Awen 看看');
  await sleep(300);
  await shot('out/inboxhook-desk-list.png');
  await click('#ib-detail [data-ib-redo]');
  const r4 = await round();
  check((r4.prompt ?? '').includes('夜间构建通过（重跑）'), '点了“让 Awen 看看”才交给她');
  done(r4.roundId);
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agent.close();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
