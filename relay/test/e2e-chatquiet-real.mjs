// 真实路径端到端：聊天降噪（relay/src/chatack.ts，docs/chat-quiet-plan.md）。真 relay + 真电脑端 + 真模型。
// 开事项 / 转话只回一句短话；直接问的、又问又交代的、问进度的，回答一条都不能被收走；交差只有一条、带原话（点按钮的也带）；
// 去查：转圈那行，查完引用当初问的那句，中间插一句别的也不串。
// 隔离同 e2e-chatprocess-real.mjs。用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-chatquiet-real.mjs relay
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chatquiet-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-chatquiet', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-chatquiet', machineId: 'e2e-chatquiet', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

/** 真浏览器看一眼（手机、电脑）：回执下面的卡片在、没有状态行、点了进事项页。截图 out/chatquiet-real-*.png */
async function look(token, cards, ok) {
  const prof = at('chrome');
  const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    let dport;
    for (let i = 0; i < 75 && !dport; i++) { try { dport = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(200); } }
    const page = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find(x => x.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
    let id = 0; const wait = new Map();
    ws.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m.result); };
    const cmd = (method, params = {}) => new Promise(r => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const ev = async x => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true })).result?.value;
    const shot = async f => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/chatquiet-real-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(1000);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(token)}); location.hash = '#/sup'; location.reload(); 1`); await sleep(2500);
    for (const [w, h, mobile, name] of [[390, 844, true, 'phone'], [1280, 800, false, 'desk']]) {
      await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
      for (const [i, c] of cards.entries()) {
        await ev(`location.hash = '#/sup'; 1`); await sleep(1000);
        // 开事项看第一张、转话看最后一张；交差那条不算
        const sel = `[...document.querySelectorAll('#timeline > .sup-msg:not(.sup-result) [data-tcard="${c}"]')].at(${i ? -1 : 0})`;
        const has = await ev(`!!${sel} && !document.querySelector('.ack, .ack-row')`);
        await ev(`${sel}?.scrollIntoView({ block: 'center' }); 1`); await sleep(400);
        await shot(`${name}-${i ? 'relay' : 'new'}`);
        await ev(`${sel}?.click(); 1`); await sleep(1000);
        ok(has && (await ev('location.hash')).startsWith('#/t/' + c), `${name} ${i ? '转话' : '开事项'}：卡片在、没有状态行、点了进事项页`);
      }
    }
    ws.close();
  } finally { chrome.kill(); }
}

let failed = false, web, events = [];
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 240_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-chatquiet', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const page = sid => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'notice').map(e => e.text);
  const said = n0 => chat().filter(e => e.kind === 'sup_msg' && e.seq > n0);
  const after = n0 => chat().filter(e => e.kind !== 'user' && e.seq > n0);
  const live = n0 => chat().filter(e => e.quick?.state === 'running' && e.seq > n0);
  const words = n0 => said(n0).filter(e => !e.quick);
  const brief = n0 => { const l = words(n0).filter(e => !e.result); return l.length <= 1 && l.every(e => [...e.text].length <= 30); };
  const newTask = async (old, name, ms) => until(() => tasks().find(t => !old.includes(t.id)), name, ms);
  const ids = () => tasks().map(t => t.id);
  const show = n0 => console.log('·', JSON.stringify(after(n0).map(e => e.quick?.state === 'running' ? { 在查: e.quick.q } : { say: e.text, quote: e.replyTo?.text, picked: e.replyTo?.picked, result: !!e.result })));
  const tasks = () => msgs.findLast(m => m.t === 'tasks')?.tasks ?? [];
  const ok = (c, name) => { if (c) console.log('✔', name); else { failed = true; console.log('✘', name); } };
  const lastSeq = () => Math.max(0, ...chat().map(e => e.seq));
  const wakes = () => { const d = at('data', 'todowakes'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [...j.wakes, ...j.due]; }) : []; };
  const talk = async text => { const n0 = lastSeq(); web.send(JSON.stringify({ t: 'sup_send', text })); await until(() => after(n0).length && !sup()?.running, '回话：' + text); await sleep(2500); await until(() => !sup()?.running, '说完'); return n0; };
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));

  // 1. 开事项：聊天里最多一行；交差一条，带原话
  const ask = '在示例项目开个事项：写一个 hello.txt，内容是 ok，提交到本地就行';
  const n1 = await talk(ask);
  show(n1);
  const task = await until(() => tasks()[0], '开了事项');
  ok(brief(n1), '开事项：只回一句短话');
  ok(words(n1).some(e => !e.result && e.taskCards?.includes(task.id)), '开事项：短话带事项卡片');
  const fin = await until(() => said(n1).find(e => e.result === task.id), '交差', 420_000);
  await sleep(8000);
  show(n1);
  ok(said(n1).filter(e => e.result === task.id).length === 1 && words(n1).length <= 2, '整件事聊天里：一句短话 + 一条交差');
  ok(ask.includes(fin.replyTo?.text ?? '没有'), '交差带当时的原话');

  // 2. 直接问的：回答必须在聊天里
  const n2 = await talk('git 的 rebase 和 merge 有什么区别？一两句说清就行');
  show(n2);
  ok(said(n2).some(e => /rebase|变基/i.test(e.text)), '直接问的：回答在聊天里');

  // 3. 又问又交代：回答在聊天里
  const old3 = ids();
  const n3 = await talk('.gitignore 是干什么用的？顺便在示例项目开个事项：加一个 .gitignore，里面写 node_modules，提交到本地');
  show(n3);
  const t3 = await newTask(old3, '第二件开了', 60_000).catch(() => undefined);
  ok(!!t3, '又问又交代：事项开了');
  ok(said(n3).some(e => /忽略|不.{0,6}(跟踪|提交|管)|gitignore/.test(e.text)), '又问又交代：回答没被收走');

  // 4. 问进度：回答在聊天里
  const n4 = await talk(`#${t3?.no ?? task.no} 什么进度了？`);
  show(n4);
  ok(said(n4).length > 0, '问进度：回答在聊天里');

  // 5. 转话：没有另发一条
  await until(() => said(n3).some(e => e.result === t3?.id), '第二件交差', 420_000).catch(() => {});
  await until(() => !sup()?.running, '空下来');
  const n5 = await talk(`告诉 #${t3?.no ?? task.no}：.gitignore 里再加一行 dist，也提交到本地`);
  show(n5);
  ok(brief(n5), '转话：只回一句短话');
  ok(words(n5).some(e => !e.result && e.taskCards?.includes((t3 ?? task).id)), '转话：短话带事项卡片');
  await look(login.token, [task.id, (t3 ?? task).id], ok);
  await until(() => said(n5).some(e => e.result), '转的话办完交差', 420_000).catch(() => ok(false, '转的话办完交差'));

  // 6. 去查：转圈那行，中间插一句别的，查完引用当初那句
  await until(() => !sup()?.running, '空下来');
  const q6 = '用快速查询看下示例项目的 README.md 里第一行写了什么，再数一下仓库里一共几次提交，告诉我';
  const n6 = lastSeq();
  web.send(JSON.stringify({ t: 'sup_send', text: q6 }));
  await until(() => live(n6).length, '转圈那行', 180_000).catch(() => {});
  show(n6);
  ok(live(n6).length > 0, '去查：有转圈那行');
  web.send(JSON.stringify({ t: 'sup_send', text: '1 加 1 等于几？' }));
  const mid = await until(() => words(n6).find(e => /2|二|两/.test(e.text) && !/示例项目/.test(e.text)), '插的那句有回答', 180_000);
  const ans = await until(() => words(n6).find(e => /示例项目/.test(e.text) && /次|commit|提交/.test(e.text) && e.replyTo), '查询的答案', 300_000).catch(() => undefined);
  await sleep(3000);
  show(n6);
  ok(ans?.replyTo?.text === q6, '去查：答案引用当初问的那句');
  ok(mid.replyTo?.text !== q6, '插的那句：没挂到查询那句上');

  // 7. 点按钮开的：交差写“当时点的”
  await until(() => !sup()?.running, '空下来');
  const n7 = await talk('示例项目要不要加一个 LICENSE（MIT，写一行就行）？先别动手，给我两个按钮选：加上 / 先不加。点了加上你再开事项去做，提交到本地');
  const opt = said(n7).findLast(e => e.options?.length);
  show(n7);
  ok(!!opt, '要他选的：带按钮的在聊天里');
  if (opt) {
    const n8 = lastSeq(), old7 = ids();
    await call({ t: 'sup_option', seq: opt.seq, index: Math.max(0, opt.options.findIndex(o => /^加/.test(o.label))) });
    const row = await newTask(old7, '点按钮开了事项', 180_000);
    const f = await until(() => said(n8).find(e => e.result === row.id), '按钮那件交差', 420_000);
    show(n8);
    ok(f.replyTo?.picked === true, '点按钮开的：交差带“当时点的”');
  }
  const users = chat().filter(e => e.kind === 'user').length, says = words(0);
  console.log(`· 一共：用户 ${users} 句，Awen 发了 ${says.length} 条、${says.reduce((a, e) => a + e.text.length, 0)} 字`);
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', JSON.stringify(events.slice(-25)).slice(-5000), '\n', log.slice(-2000), '\n', alog.slice(-1500));
} finally {
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
