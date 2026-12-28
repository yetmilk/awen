// 真浏览器检查（本机 Chrome，无头，手机 390 + 电脑 1280）：“在等”不再摊给用户（public/quietlist.js）。
// 聊天顶上只写在跑几件；左栏按项目收着“Awen 在盯着 / 已暂停”；全部事项每行带项目名；等用户定的照常列出来、不折叠；关了还挂着复查的写几点再核对、能取消。
// 真 relay（临时数据目录）、模拟电脑，示例数据。截图写到 out/quietlist-*.png
// 用法（仓库根目录）：node relay/test/ui-quietlist.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const free = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await free(), dport = await free();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-quiet-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] ?? 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0', SECRETARY_RELAY_DELAY_MS: '50', TASK_STATE_TICK_MS: '200' } });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let log = '', ok = 0, bad = 0, rq = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); } throw Error(`等不到 ${what}\n${log.slice(-1500)}`); };
try {
  await until(() => fetch(`http://127.0.0.1:${port}/api/version`).catch(() => 0), '启动');
  // ---- 模拟电脑 ----
  const msgs = [], replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const asend = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m); msgs.push(m); if (m.reqId && m.t !== 'sup_run') asend({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
  await new Promise((r) => (ws.onopen = r));
  asend({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, bootAt: 1000, running: [], projects: [{ id: 'web', name: '官网改版', path: '/tmp/web', isGit: true }, { id: 'shop', name: '订单系统', path: '/tmp/shop', isGit: true }],
    features: ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'lead', 'secretary', 'readonly_query', 'quick_back', 'sec_handled'] });
  const take = (pred, what) => until(() => { const i = msgs.findIndex(pred); return i >= 0 && msgs.splice(i, 1)[0]; }, what);
  const call = (round, tool, args) => new Promise((r) => { const reqId = 'c' + ++rq; replies.set(reqId, r); asend({ t: 'sup_call', reqId, roundId: round.roundId, tool, args }); });
  // ---- 网页接口 ----
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const seen = [];
  web.onmessage = (e) => seen.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  const request = async (m) => { const reqId = 'w' + ++rq; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => seen.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r.ok) throw Error(m.t + ' ' + JSON.stringify(r)); return r.data; };
  const turn = (sid, ...events) => { for (const event of events) asend({ t: 'event', sessionId: sid, event }); };
  const RUN = { kind: 'status', state: 'running' }, IDLE = { kind: 'status', state: 'idle' };
  const make = async (title, project) => { const { task } = await request({ t: 'task_create', title, text: title, projectId: 'mac/' + project, machineId: 'mac' }); await take((m) => m.t === 'run' && m.sessionId === task.sessionIds[0], title); return { id: task.id, no: task.no, sid: task.sessionIds[0] }; };
  const banner = await make('首页换新横幅', 'web');
  const slow = await make('订单页打开太慢', 'shop');
  const icp = await make('官网备案更新', 'web');
  const sms = await make('接入短信通知', 'shop');
  const price = await make('价格页换新文案', 'web');
  const points = await make('会员积分页', 'shop');
  const exp = await make('订单导出改成后台生成', 'shop');
  turn(banner.sid, RUN, { kind: 'text', text: '正在切三种尺寸的图' });
  turn(slow.sid, RUN, { kind: 'text', text: '正在查慢在哪一步' });
  turn(icp.sid, RUN, { kind: 'report', status: 'waiting', text: '审核结果', waitingFor: '审核结果' }, IDLE);
  turn(sms.sid, RUN, { kind: 'report', status: 'waiting', text: '小林给短信模板', waitingFor: '小林给短信模板' }, IDLE);
  turn(price.sid, RUN, { kind: 'report', status: 'needs_decision', text: '价格页标题用哪一句？', options: ['按用量付费', '先用起来'] }, IDLE);
  turn(points.sid, RUN, { kind: 'report', status: 'done', text: '先做了一半' }, IDLE);
  turn(exp.sid, RUN, { kind: 'report', status: 'done', text: '改好了，已上线' }, IDLE);
  await sleep(500);
  await request({ t: 'task_pause', taskId: points.id, pause: true });
  await request({ t: 'task_status', taskId: exp.id, status: 'closed' });
  web.send(JSON.stringify({ t: 'sup_send', text: '导出过两小时再核对一次' }));
  const round = await take((m) => m.t === 'sup_run' && m.trigger === 'user', '用户轮');
  const at = new Date(Date.now() + 2 * 3600_000 + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const wk = await call(round, 'set_wake', { at, kind: 'watch', taskId: exp.id, note: '上线后看超时次数' });
  if (!wk.ok) throw Error('挂复查 ' + wk.error);
  await call(round, 'post_message', { title: '好，到点再看' });
  asend({ t: 'sup_done', roundId: round.roundId, ok: true, text: '' });
  await sleep(500);

  // ---- 浏览器 ----
  const url = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch { return 0; } }, 'Chrome');
  const cdp = new WebSocket(url);
  await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map(), errs = [];
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? ''); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map((x) => x.value ?? x.description).join(' ')); };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const js = async (x) => { const r = (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result; if (r.exceptionDetails) throw Error(x.slice(0, 80) + ' ' + r.exceptionDetails.exception?.description); return r.result.value; };
  const text = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`);
  const click = async (sel, ms = 400) => { await js(`document.querySelector(${JSON.stringify(sel)}).click(); 1`); await sleep(ms); };
  const shot = async (n) => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/quietlist-${n}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
  const go = async (h, ms = 900) => { await js(`location.hash = ${JSON.stringify(h)}; 1`); await sleep(ms); };
  await cmd('Page.enable'); await cmd('Runtime.enable');
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(700);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  let first = true;
  for (const [dev, width, height, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    const pic = mobile ? 'phone' : 'desk';
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
    await js(`location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    await js(`document.querySelector('.rn-close, #ob-go')?.click(); 1`);
    // 聊天顶上
    check((await text('#board .calm-bar'))[0] === '2 件在跑', `${dev}：聊天顶上只写在跑几件`, JSON.stringify(await text('#board')));
    await click('#board .calm-bar');
    const b = await text('#board .calm-body .brow');
    check(b.length === 2 && b.every((x) => /横幅|太慢/.test(x)) && !/在等|在 Awen|跟你说/.test((await text('#board'))[0]), `${dev}：点开只有在跑的两件`, JSON.stringify(b));
    await shot(pic + '-chat');
    await click('#board .calm-bar');
    // 左栏
    if (mobile) await click('.dr-btn', 600);
    let side = await text('#side .side-tasks > *');
    check(JSON.stringify(await text('#side .side-tasks .side-pg-name')) .match(/在跑 1/g)?.length === 2, `${dev}：左栏两个项目各写“在跑 1”`, JSON.stringify(side));
    check((await text("#side .side-t")).length === 3 && JSON.stringify((await text('#side .qt-side')).sort()) === '["Awen 在盯着 1","Awen 在盯着 1","已暂停 1"]', `${dev}：左栏在盯着的、已暂停的收在自己项目下面，默认收着`, JSON.stringify(side));
    check((await text('#side .side-t')).filter((x) => /价格页换新文案 ?等你$/.test(x)).length === 1 && /官网改版 ?在跑 1 · 等你 1/.test(JSON.stringify(await text('#side .side-pg-name'))), `${dev}：等你定的直接列在自己项目下面，灰字标“等你”，项目后面的数对得上`, JSON.stringify(side));
    check(!(await js(`!!document.querySelector('#side .side-tasks .st-wait')`)), `${dev}：左栏等你定的不标红`);
    await js(`[...document.querySelectorAll('#side .qt-side')].forEach((_, i) => document.querySelectorAll('#side .qt-side')[i].click()); 1`); await sleep(500);
    const under = await js(`(() => { let p = ''; const o = {}; for (const e of document.querySelectorAll('#side .side-pg, #side .qt-kids .side-t')) { if (e.matches('.side-pg')) p = e.querySelector('.side-pg-t').innerText; else (o[p] ??= []).push(e.innerText.replace(/\\s+/g, ' ').replace(/#\\d+ ?/, '').trim()); } return o; })()`);
    check(JSON.stringify(under['官网改版']) === '["官网备案更新"]' && under['订单系统']?.length === 2, `${dev}：展开后还在自己的项目下面`, JSON.stringify(under));
    const once = await js(`(() => { const want = S.tasks.filter((t) => t.status !== 'closed').map((t) => '#/t/' + t.id).sort(); const got = [...document.querySelectorAll('#side .side-tasks .side-t')].map((a) => a.getAttribute('href')).sort(); return { want, got }; })()`);
    check(once.want.length === 6 && JSON.stringify(once.want) === JSON.stringify(once.got), `${dev}：没关闭的 6 件在左栏各出现一次`, JSON.stringify(once));
    if (mobile) check(await js(`[...document.querySelectorAll('#side .qt-side, #side .side-t-row')].every((e) => e.getBoundingClientRect().height >= 44)`), '手机：左栏每行至少 44 高');
    await js(`[...document.querySelectorAll('#side .side-t')].find((a) => a.innerText.includes('价格页'))?.scrollIntoView({ block: 'center' }); 1`); await sleep(200);
    await shot(pic + '-side');
    await js(`document.querySelectorAll('#side .qt-side').forEach((_, i) => document.querySelectorAll('#side .qt-side')[i].click()); 1`); await sleep(300);
    if (mobile) await click('.dr-close', 500);
    // 全部事项
    await go('#/tasks');
    check(JSON.stringify(await text('.task-home .qt-fold')) === '["Awen 在盯着 2","已暂停 1","已完成 1"]' && JSON.stringify(await text('.task-home .tgroup-h')) === '["在跑","等你定"]' && (await text('.task-home .tline')).length === 3, `${dev}：全部事项摊开在跑的和等你定的，其余三行收着`, JSON.stringify(await text('.task-home > *')));
    await js(`for (let i = 0; i < 3; i++) document.querySelectorAll('.task-home .qt-fold')[i].click(); 1`); await sleep(500);
    const rows = await text('.task-home .tline');
    const row = (x) => rows.find((r) => r.includes(x)) ?? '';
    check(/官网改版 · 等审核结果/.test(row('官网备案')) && /订单系统 · 等小林给短信模板/.test(row('短信')), `${dev}：每行写着项目和在等什么`, JSON.stringify(rows));
    check(/订单系统 · 刚刚暂停的|订单系统 · \d+ 分钟前暂停的/.test(row('会员积分')), `${dev}：已暂停写着什么时候暂停的`, row('会员积分'));
    check(/订单系统 · 已完成 · (今天|明天) \d\d:\d\d 再核对一次/.test(row('后台生成')) === first, `${dev}：做完的${first ? '写着几点再核对一次' : '取消核对后不再写'}`, row('后台生成'));
    check(rows.length === 7 && /官网改版 · 等你.*价格页标题用哪一句/.test(row('价格页')), `${dev}：等你定的在事项列表里，写着在问什么`, JSON.stringify(rows));
    check(!(await js(`!!document.querySelector('.task-home small.warn')`)), `${dev}：收起来的不标红`);
    check(!(await js('document.documentElement.scrollWidth > innerWidth')), `${dev}：没有横向滚动`);
    await shot(pic + '-tasks');
    await js(`for (let i = 0; i < 2; i++) document.querySelectorAll('.task-home .qt-fold')[i].click(); 1`);
    // 待你处理
    await go('#/needs');
    const nd = (await text('.needs-page'))[0];
    check(/价格页换新文案 ?官网改版/.test(nd), `${dev}：待你处理里有它，带着项目名`, nd.slice(0, 200));
    await shot(pic + '-needs');
    // 事项页
    await go('#/t/' + sms.id, 1500);
    check((await text('#s-pill'))[0] === 'Awen 在盯着', `${dev}：在等的事项页写“Awen 在盯着”`, JSON.stringify(await text('#s-pill')));
    if (!mobile) check((await text('#side .qt-kids .side-t-row.sel')).length === 1, '电脑：正看着的事项，左栏那一组自动展开', JSON.stringify(await text('#side .side-tasks')));
    await go('#/t/' + exp.id, 1500);
    check((await text('#s-pill'))[0] === '已完成', `${dev}：做完的事项页写“已完成”`, JSON.stringify(await text('#s-pill')));
    if (first) {
      check(/(今天|明天) \d\d:\d\d 再核对一次 不用核对了/.test((await text('#timeline .qt-line'))[0] ?? ''), `${dev}：事项页一行“几点再核对一次”`, JSON.stringify(await text('#timeline')));
      await shot(pic + '-done');
      await click('[data-action=quiet-norecheck]', 900);
      check(!(await request({ t: 'wakes', op: 'list' })).wakes.some((w) => w.taskId === exp.id), `${dev}：点“不用核对了”，复查真的取消了`);
    }
    check((await text('#timeline .qt-line')).length === 0, `${dev}：取消后这行没了`);
    first = false;
    // 项目页
    await js(`location.hash = '#/pg/' + encodeURIComponent(AwenProj.groupOfTask(S.tasks.find((t) => t.id === ${JSON.stringify(sms.id)}), S.sessions, S.projects).key); 1`); await sleep(900);
    check(JSON.stringify(await text('.page .qt-fold')) === '["Awen 在盯着 1","已暂停 1","已完成 1"]', `${dev}：项目页同样收着`, JSON.stringify(await text('.page')));
  }
  // 都不跑了：顶上整条不出现
  turn(banner.sid, { kind: 'report', status: 'waiting', text: '等图', waitingFor: '等图' }, IDLE);
  turn(slow.sid, { kind: 'report', status: 'waiting', text: '等日志', waitingFor: '等日志' }, IDLE);
  await go('#/', 1500);
  check(await js(`document.querySelector('#board').hidden`), '没有在跑的：聊天顶上整条不出现', JSON.stringify(await text('#board')));
  // Awen 给在等的事项挂了卡：算等你定，不再写“Awen 在盯着”
  web.send(JSON.stringify({ t: 'sup_send', text: '短信那件怎么样了' }));
  const r2 = await take((m) => m.t === 'sup_run' && m.trigger === 'user', '用户轮 2');
  const card = await call(r2, 'ask_user', { taskId: sms.id, title: '短信模板先用旧的吗？', why: '小林还没回，要你定', text: '小林的新模板还没给，旧模板能先用。', options: ['先用旧的', '再等等'], effects: ['今天就能上线', '等小林给了再上'], recommend: '先用旧的' });
  asend({ t: 'sup_done', roundId: r2.roundId, ok: true, text: '' });
  await go('#/tasks', 1200);
  check(card.ok && JSON.stringify((await text('.task-home .qt-fold')).slice(0, 2)) === '["Awen 在盯着 3","已暂停 1"]' && (await text('.task-home .tline')).some((x) => /接入短信.*等你处理：短信模板先用旧的吗/.test(x)), 'Awen 挂了卡的那件，从“在盯着”（4 → 3）挪到“等你定”，写着卡片标题', JSON.stringify([card, await text('.task-home .qt-fold')]));
  await go('#/t/' + sms.id, 1500);
  check(!/在盯着/.test((await text('#s-pill'))[0]), '它的事项页不写“Awen 在盯着”', JSON.stringify(await text('#s-pill')));
  check(!errs.length, '全程没有 JS 报错', errs.slice(0, 3).join('\n'));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
