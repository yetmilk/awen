// 端到端（真 relay + 假电脑端，不跑模型）：同一句话正式回答过了，先扣着的“在查，马上说”不再补进聊天（12-24 聊天 #8735）。
// 没答的、答的是另一句的、带详情的照常发；正式回答一条不少。用法（仓库根目录）：node relay/test/e2e-lateprogress.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-lateprogress-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.resolve(process.argv[2] ?? 'relay'), stdio: 'ignore',
  env: { ...clean, HOME: data, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on' } });
let bad = 0;
const check = (c, name, extra = '') => { if (!c) bad++; console.log(c ? '✔' : '✘', name, c ? '' : extra); };
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await sleep(50); } throw new Error('等不到 ' + what); };
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(150); } }
  const inbox = [], replies = new Map(), agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m); inbox.push(m); if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: '官网改版', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'], supervisor: true }));
  const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  await new Promise((r) => (web.onopen = r));
  await sleep(300);
  const events = () => { const d = path.join(data, 'events'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap((f) => fs.readFileSync(path.join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))) : []; };
  const said = () => events().filter((e) => e.kind === 'sup_msg').map((e) => e.text);
  const seqOf = (t) => events().find((e) => e.kind === 'user' && e.text === t)?.seq;
  let n = 0;
  const say = async (...texts) => { for (const text of texts) web.send(JSON.stringify({ t: 'sup_send', text })); const m = await until(() => { const i = inbox.findIndex((x) => x.t === 'sup_run' && texts.every((t) => x.prompt?.includes(t))); return i >= 0 && inbox.splice(i, 1)[0]; }, texts.join()); return m.roundId; };
  const post = (roundId, args) => new Promise((r) => { const reqId = 'c' + ++n; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool: 'post_message', args })); });
  const end = async (roundId) => { agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' })); await until(() => events().filter((e) => e.kind === 'sup_round').length > rounds, '这一轮结束'); rounds = events().filter((e) => e.kind === 'sup_round').length; await sleep(300); };
  let rounds = 0;

  let r = await say('你查一下 1844 啥情况？平台卡住了？');
  await post(r, { kind: 'progress', title: '在查停在哪一步，马上说' });
  await post(r, { kind: 'talk', title: '对，队列卡住了', detail: '卡在撤回上。' });
  await end(r);
  check(!said().includes('在查停在哪一步，马上说'), '正式回答过了，扣着的进度话不补', JSON.stringify(said()));
  check(said().includes('对，队列卡住了\n\n卡在撤回上。'), '正式回答照常在');

  r = await say('订单系统啥情况');
  await post(r, { kind: 'progress', title: '在查订单系统' });
  await end(r);
  check(said().includes('在查订单系统'), '还没回答的：进度话照常发');

  r = await say('报表啥情况');
  await post(r, { kind: 'progress', title: '报表导出好了', detail: '昨天的数据补齐了。' });
  await post(r, { kind: 'talk', title: '报表今天能用' });
  await post(r, { kind: 'talk', title: '另外图表颜色也改好了', more: true });
  await end(r);
  check(['报表导出好了\n\n昨天的数据补齐了。', '报表今天能用', '另外图表颜色也改好了'].every((t) => said().includes(t)), '带详情的、接着说的后续都不拦', JSON.stringify(said().slice(-3)));

  r = await say('占住一轮');
  web.send(JSON.stringify({ t: 'sup_send', text: '首页图啥情况' })); await sleep(150); web.send(JSON.stringify({ t: 'sup_send', text: '页脚电话对不对' })); await sleep(200);
  await post(r, { kind: 'talk', title: '好' }); await end(r);
  r = await until(() => { const i = inbox.findIndex((x) => x.t === 'sup_run' && x.prompt?.includes('首页图啥情况') && x.prompt.includes('页脚电话对不对')); return i >= 0 && inbox.splice(i, 1)[0]; }, '两句一起').then((m) => m.roundId);
  await post(r, { kind: 'progress', title: '在查首页图', handled: [seqOf('首页图啥情况')] });
  await post(r, { kind: 'talk', title: '电话是对的', handled: [seqOf('页脚电话对不对')] });
  await end(r);
  check(said().includes('在查首页图') && said().includes('电话是对的'), '答的是另一句：这句的进度照常发', JSON.stringify(said().slice(-3)));
} catch (e) { bad++; console.log('✘', e.message); }
relay.kill(); await sleep(400);
try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(bad ? 1 : 0);
