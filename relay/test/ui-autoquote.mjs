// 端到端 + 真浏览器：Awen 的话自动引用用户原话（relay/src/autoquote.ts）。真 relay、临时数据目录、假电脑端（代 Awen 调工具）。
// 1 紧挨着的不引；2 事项中途结果引当初交代的那句，之后的回答隔了一条、引用问的那句；3 回答前用户又说了别的，各引各的；
// 4 一条回两句；5 Awen 自己起的事项不引；6 开事项时几句对不上的不引；7 转进事项的话有了结果，引转的那句。
// 截图 out/autoquote-*.png。用法（仓库根目录）：node relay/test/ui-autoquote.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-autoquote-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AWEN_DIRECT_TASKS: 'on', SECRETARY_RELAY_DELAY_MS: '50', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0', AWEN_VOICE: 'off' } });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0, chrome;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (f, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`等不到 ${what}\n${log.slice(-2500)}`); await sleep(40); } };

try {
  await until(() => fetch(`http://127.0.0.1:${port}/api/version`).catch(() => false), 'relay 启动', 30000);
  const msgs = [], replies = new Map();
  const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    // 她的判断轮、改写轮：不动 / 照模板
    if (m.t === 'sup_run' && m.trigger !== 'user') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify({ action: 'none' }) }));
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: '订单系统', path: '/tmp/proj', isGit: true }], running: [],
    features: ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_chat', 'lead', 'secretary', 'mem', 'sec_handled', 'sec_results', 'manager', 'quick_back'] }));
  let rq = 0;
  const call = async (roundId, tool, args) => { const r = await new Promise((res) => { const reqId = `c${++rq}`; replies.set(reqId, res); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); }); if (!r.ok) throw new Error(`${tool}: ${r.error}`); return r.data; };
  const done = (roundId, text = '') => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
  const take = (pred, what) => until(() => { const i = msgs.findIndex(pred); return i >= 0 && msgs.splice(i, 1)[0]; }, what);
  const round = (what) => take((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', what);

  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const seen = [];
  web.onmessage = (e) => seen.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  const events = () => seen.filter((m) => m.t === 'events').flatMap((m) => m.events);
  const say = async (text) => { web.send(JSON.stringify({ t: 'sup_send', text })); return (await until(() => events().find((e) => e.kind === 'user' && e.text === text), text)).seq; };
  const said = (re) => until(() => events().find((e) => e.kind === 'sup_msg' && re.test(e.text)), String(re));
  const finish = (sid, text) => { for (const event of [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'done', text, goalDone: false }, { kind: 'status', state: 'idle' }]) agent.send(JSON.stringify({ t: 'event', sessionId: sid, event })); };
  const open = async (r, args) => { const t = await call(r.roundId, 'create_task', { project: '订单系统', back_to_awen: true, ...args }); return { id: t.taskId, sid: (await take((m) => m.t === 'run', '执行会话')).sessionId }; };
  await sleep(300);

  // 1. 紧挨着
  const s1 = await say('工单详情页打开太慢了，帮我优化一下');
  let r = await round('第一轮');
  const T = await open(r, { by: 'user', title: '工单详情页提速', text: '优化工单详情页' });
  await call(r.roundId, 'post_message', { title: '开了事项去优化工单详情页', handled: [s1] });
  done(r.roundId);
  check(!(await said(/开了事项去优化/)).replyTo, '紧挨着的回答：不引用');

  // 2. 和 12-24 那次一样：问了一句，同一轮里先发事项的中途结果，再回答
  await sleep(300);
  finish(T.sid, '查到慢在图片没压缩，先压了一版');
  const early = await round('事项做完一轮叫她');
  await call(early.roundId, 'post_message', { title: '工单详情页查到原因了：图片没压缩', tasks: [T.id] });
  done(early.roundId);
  let m = await said(/查到原因了/);
  check(m.replyTo?.seq === s1 && m.replyTo.role === 'user' && /打开太慢/.test(m.replyTo.text), '事项中途结果（后台轮）：引用当初交代的那句', JSON.stringify(m.replyTo));
  await sleep(300);
  // 她正忙着别的一轮时，结果和问话一起攒着，下一轮一起交给她
  await say('在吗');
  const busy = await round('占着的一轮');
  finish(T.sid, '图片换成 WebP，打开从 3 秒降到 1 秒');
  await sleep(300);
  await call(busy.roundId, 'post_message', { title: '在的' });
  const s2 = await say('聊天里有没有必要加一个点赞？');
  done(busy.roundId);
  r = await round('问话 + 事项结果的一轮');
  check(r.prompt.includes('WebP') && r.prompt.includes('加一个点赞'), '同一轮既有问话又有事项结果');
  await call(r.roundId, 'post_message', { title: '工单详情页快多了：3 秒降到 1 秒', detail: '图片换成了 WebP，还在压首屏接口。', tasks: [T.id], more: true });
  await call(r.roundId, 'post_message', { title: '点赞可以加，成本很低', detail: '你点一下我就知道这条说到点上了，不用再回一句。', handled: [s2] });
  done(r.roundId);
  m = await said(/快多了/);
  check(m.replyTo?.seq === s1, '同一轮里的事项中途结果：引当初那句，不引刚问的那句', JSON.stringify(m.replyTo));
  m = await said(/点赞可以加/);
  check(m.replyTo?.seq === s2 && m.replyTo.text === '聊天里有没有必要加一个点赞？', '中间隔了一条的回答：引用问的那句', JSON.stringify(m.replyTo));

  // 3. 她回之前你又说了一句；没用工具、直接写出来的回答也一样
  await sleep(300);
  const s3 = await say('首页的字号是不是偏小');
  r = await round('第三轮');
  const s4 = await say('对了，周报几点发');
  await call(r.roundId, 'post_message', { title: '是偏小，正文建议 15 号', handled: [s3] });
  done(r.roundId);
  check((await said(/正文建议 15/)).replyTo?.seq === s3, '回之前你又说了别的：引用先问的那句');
  r = await round('第四轮');
  done(r.roundId, '周报每周五 18:00 发');
  check((await said(/每周五/)).replyTo?.seq === s4, '后一句隔着上一条回答：也引用（直接写出来的回答）');

  // 4. 一条回两句
  await sleep(300);
  await say('先占一下');
  const hold = await round('占着');
  const a = await say('订单导出支持 CSV 吗'), b = await say('能带上备注列吗');
  await call(hold.roundId, 'post_message', { title: '好，占着' });
  done(hold.roundId);
  r = await round('两句一起');
  await call(r.roundId, 'post_message', { title: '支持 CSV，备注列也能带', handled: [a, b] });
  done(r.roundId);
  check((await said(/备注列也能带/)).replyTo?.seq === b, '一条回两句、中间隔了别的：引最后一句');

  // 5. Awen 自己起的事项：中途结果不引用户的话
  await sleep(300);
  const s5 = await say('今天服务器怎么样');
  r = await round('第五轮');
  const own = await open(r, { by: 'self', why: '顺手看到磁盘快满了', title: '清理测试机磁盘', text: '清理磁盘' });
  await call(r.roundId, 'post_message', { title: '服务器正常', handled: [s5] });
  done(r.roundId);
  await sleep(300);
  finish(own.sid, '清出 20G');
  r = await round('自己起的事项做完一轮');
  await call(r.roundId, 'post_message', { title: '测试机磁盘清出 20G', tasks: [own.id] });
  done(r.roundId);
  check(!(await said(/清出 20G/)).replyTo, 'Awen 自己起的事项：不冒充用户原话');

  // 6. 几句话里开的事项、对不上是哪句：不引
  await sleep(300);
  await say('先等等');
  const h2 = await round('占着');
  const v1 = await say('支付页也看看'), v2 = await say('还有登录页');
  done(h2.roundId, '好');
  r = await round('两句开一个事项');
  const vague = await open(r, { by: 'user', title: '支付页和登录页', text: '两页都看看' });
  await call(r.roundId, 'post_message', { title: '开了事项', handled: [v1, v2] });
  done(r.roundId);
  await sleep(300);
  finish(vague.sid, '两页都看了');
  r = await round('做完一轮');
  await call(r.roundId, 'post_message', { title: '两页都看过了，没大问题', tasks: [vague.id] });
  done(r.roundId);
  check(!(await said(/两页都看过了/)).replyTo, '事项对不上是哪句交代的：不引');

  // 6b. 同一轮又有问话又有事项结果，她开事项没写是哪句：不拿刚问的那句顶
  await sleep(300);
  await say('稍等');
  const h3 = await round('占着');
  finish(T.sid, '接口还有优化空间');
  await sleep(300);
  const s6 = await say('明天天气怎么样');
  done(h3.roundId, '好');
  r = await round('混着的一轮');
  const next = await open(r, { by: 'user', title: '压首屏接口', text: '接着压接口' });
  await call(r.roundId, 'post_message', { title: '明天晴，接口那块另开了事项', handled: [s6], results: [T.id] });
  done(r.roundId);
  await sleep(300);
  finish(next.sid, '接口压到 200ms');
  r = await round('做完一轮');
  await call(r.roundId, 'post_message', { title: '首屏接口压到 200ms', tasks: [next.id] });
  done(r.roundId);
  check(!(await said(/压到 200ms/)).replyTo, '混着的一轮里开的事项、没写是哪句：不引');

  // 7. 你在聊天里转进普通事项的话，这一轮有了结果：引转的那句
  await sleep(300);
  await say('登录页加个记住我');
  r = await round('开普通事项');
  const plain = await open(r, { by: 'user', title: '登录页记住我', text: '加记住我', back_to_awen: false });
  done(r.roundId, '开了');
  await sleep(300);
  finish(plain.sid, '先看了代码');
  await sleep(500);
  const s7 = await say('记住我默认别勾上');
  r = await round('转话');
  await call(r.roundId, 'relay_to_task', { taskId: plain.id, text: '默认不勾选', intent: '记住我默认别勾上', relation: 'continue' });
  done(r.roundId, '转过去了');
  await sleep(300);
  finish(plain.sid, '默认不勾选了');
  check((await said(/回你[\s\S]*默认不勾选了/)).replyTo?.seq === s7, '转进事项的话有了结果：引转的那句');

  // 8. 真浏览器：手机、电脑两种宽度都画出引用块，点了跳回原话
  const dport = await freePort();
  chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const url = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} }, '浏览器', 20000);
  const cdp = new WebSocket(url); await new Promise((res) => (cdp.onopen = res));
  let cid = 0; const pend = new Map(), errs = [];
  cdp.onmessage = (e) => { const x = JSON.parse(e.data); pend.get(x.id)?.(x); if (x.method === 'Runtime.exceptionThrown') errs.push(x.params.exceptionDetails?.exception?.description); };
  const cmd = (method, params = {}) => new Promise((res) => { const id = ++cid; pend.set(id, res); cdp.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await cmd('Runtime.enable');
  fs.mkdirSync('out', { recursive: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(1000);
  await run(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  const answer = (await said(/点赞可以加/)).seq, mid = (await said(/快多了/)).seq;
  for (const [name, width, height, mobile] of [['phone', 390, 844, true], ['desk', 1280, 800, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
    await run(`location.hash = '#/sup'; location.reload(); 1`);
    await sleep(1500);
    const el = (seq) => `document.querySelector('.sup-msg[data-seq="${seq}"]')`;
    await until(() => run(`!!${el(answer)}`), name + ' 聊天');
    await sleep(800);
    check(await run(`/加一个点赞/.test(${el(answer)}.querySelector('.qref')?.textContent) && /打开太慢/.test(${el(mid)}.querySelector('.qref')?.textContent)`), name + '：回答和事项中途结果顶上都有引用块');
    check(await run(`(() => { const b = ${el(answer)}.querySelector('.qref').getBoundingClientRect(); return b.width > 100 && b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`), name + '：引用块没有撑破');
    await run(`${el(mid)}.scrollIntoView({ block: 'center' }); 1`);
    await sleep(500);
    const png = await cmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`out/autoquote-${name}.png`, Buffer.from(png.result.data, 'base64'));
    await run(`${el(answer)}.querySelector('.qref').click(); 1`);
    check(await until(() => run(`!!document.querySelector('.msg.user[data-seq="${s2}"].q-flash')`), '跳转').catch(() => false), name + '：点引用跳到原话');
  }
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  check(false, '跑完全程', err.stack);
} finally {
  chrome?.kill();
  relay.kill();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
