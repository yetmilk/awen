// 端到端：真 relay + 两台假电脑 / 假网页（不跑模型）。规则删改、项目关联、迁移。
// - 启动时迁移：删掉重复的秘书规则、Remote Claude 和 errand 的项目规则并成一份；重启再跑不改东西
// - 两台电脑（台式机的 Remote Claude、MacBook 的 errand）：工人的 run 带同一份规则；无关项目不受影响
// - 新版电脑端上报 git 远程地址：名字不同、远程一样的自动关联；fork 不并
// - 秘书：用户轮规则带 [r:id]；forget_rule / update_rule 只在用户亲口说的那一轮能用，两边生效
// 用法（在仓库根目录）：node relay/test/e2e-rules.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rules-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

// 线上数据的样子：账号 id 在启动后才知道（admin 登录建的），先放一个占位，登录后改名再重启
const mk = (id, rule, problem) => ({ id: `${id}-0000-4000-8000-000000000000`, rule, ...(problem ? { problem } : {}), createdAt: 1, at: 1, hits: 1, by: 'lead' });
const seed = {
  'project:remote claude': { key: 'project:remote claude', name: 'Remote Claude', rules: [mk('83105fe4', '合并冲突不问用户，让工人合 origin/main'), mk('c949d12a', '工作树里不要用 junction')] },
  'project:errand': { key: 'project:errand', name: 'errand', rules: [mk('fd8a311b', '改安卓原生代码时同时把 versionCode 加 1', 'versionCode 没加'), mk('8f1d6ce8', '被 versionCode 拦住用 --skip-apk', '只能 --skip-apk'), mk('d307e870', '手机端入口要醒目')] },
  'project:other': { key: 'project:other', name: 'Other', rules: [mk('99999999', '无关项目的规则')] },
  secretary: { key: 'secretary', name: 'Awen', rules: [mk('5045d321', '查事要读事项聊天'), { ...mk('cd027696', '求助时写清要什么、给谁、做完怎么回报；Awen 及时把求助分派给能办的事项或开新事项'), by: 'user' }] },
};

let relay, log = '', port;
async function start() {
  port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SUPERVISOR_AWAY_MS: '0', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
  log = '';
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
}
async function stop() { relay.kill(); await new Promise((r) => relay.once('exit', r)); }

function agentConn(machine, projects, features) {
  const msgs = [];
  const replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'git' && m.op === 'info') return ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '完成' } }));
  };
  let rq = 0;
  return {
    msgs,
    open: new Promise((r) => (ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', machine, projects, running: [], features })); r(); })),
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `${machine.id}c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); }),
    done: (roundId) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' })),
    send: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
    waitFor: async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); },
  };
}

const FEAT = ['lead', 'secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'lessons', 'prefs'];
let client, cmsgs = [], rq = 0;
async function web() {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  cmsgs = [];
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  await sleep(150);
}
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const scopes = async () => (await creply({ t: 'lessons_get' })).data.scopes;

try {
  // ---------- 先起一次拿到账号 id，放进线上样子的数据，重启 ----------
  await start();
  await web();
  const accDir = path.join(data, 'lessons');
  // 账号 id：登录建的 admin 账号（accounts 文件里找）
  const accs = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8'));
  const acc = (Array.isArray(accs) ? accs : accs.accounts ?? Object.values(accs))[0].id;
  check(!!acc, '拿到账号 id', acc);
  client.close();
  await stop();
  fs.mkdirSync(accDir, { recursive: true });
  fs.writeFileSync(path.join(accDir, `${acc}.json`), JSON.stringify(seed));
  await start();
  check(!/迁移：.*删掉 Awen 规则/.test(log) && /迁移：.*「Remote Claude」并进「errand」/.test(log) && /迁移：.*2 条并成一条/.test(log), '启动时跑了迁移（并、合；不再删用户记下的 Awen 规则）', log.slice(0, 1500));
  const after1 = fs.readFileSync(path.join(accDir, `${acc}.json`), 'utf8');
  await stop();
  await start();
  check(!/迁移：/.test(log), '重启再跑迁移：什么都不做', log.slice(0, 800));
  check(fs.readFileSync(path.join(accDir, `${acc}.json`), 'utf8') === after1, '重启后数据没变');
  await web();
  let ls = await scopes();
  const e = ls.find((s) => s.key === 'project:errand');
  check(e && e.rules.length === 4 && e.aliases.includes('Remote Claude'), '网页 lessons_get：一份 errand（4 条），标着别名 Remote Claude', JSON.stringify(ls));
  check(!ls.some((s) => s.key === 'project:remote claude'), '没有单独的 Remote Claude 那份');
  check(ls.find((s) => s.key === 'secretary').rules.some((r) => r.rule.startsWith('求助时写清')), '用户记下的 Awen 规则没被迁移删掉');

  // ---------- 两台电脑：老版台式机（不报远程）+ 新版 MacBook ----------
  const pc = agentConn({ id: 'pc', name: '家里台式机' }, [{ id: 'rc', name: 'Remote Claude', path: 'D:\\work\\app', isGit: true }, { id: 'o', name: 'Other', path: 'D:\\o', isGit: true }], FEAT);
  const mac = agentConn({ id: 'mac', name: 'MacBook Pro' }, [{ id: 'er', name: 'errand', path: '/Users/x/errand', isGit: true, remote: 'github.com/yetmilk/awen' }], [...FEAT, 'rule_edit']);
  await pc.open;
  await mac.open;
  await sleep(200);
  client.send(JSON.stringify({ t: 'sup_presence', present: true }));
  const runOn = async (ag, projectId) => {
    const c = await creply({ t: 'create_session', projectId, text: '干活' });
    const sid = c.data?.sessionId ?? c.data?.session?.id ?? c.sessionId;
    return ag.waitFor((m) => m.t === 'run' && (!sid || m.sessionId === sid), `${projectId} 的工人开始`);
  };
  const r1 = await runOn(pc, 'pc/rc');
  const r2 = await runOn(mac, 'mac/er');
  check(r1.rules && r1.rules === r2.rules, '台式机的 Remote Claude 和 MacBook 的 errand：工人带同一份规则', `${r1.rules}\n---\n${r2.rules}`);
  check(r1.rules.includes('junction') && r1.rules.includes('versionCode') && r1.rules.includes('醒目') && !r1.rules.includes('无关'), '合并后的规则齐全，没混进无关项目', r1.rules);
  const r3 = await runOn(pc, 'pc/o');
  check(r3.rules === '- 无关项目的规则', '无关项目只带自己的', r3.rules);

  // ---------- 新版电脑端上报远程地址：自动关联；fork 不并 ----------
  ls = await scopes();
  const before = ls.length;
  pc.send({ t: 'projects', projects: [{ id: 'rc', name: 'Remote Claude', path: 'D:\\work\\app', isGit: true, remote: 'github.com/yetmilk/awen' }, { id: 'o', name: 'Other', path: 'D:\\o', isGit: true, remote: 'github.com/someone/errand' }, { id: 'n', name: 'Newname', path: 'D:\\n', isGit: true, remote: 'github.com/yetmilk/awen' }] });
  await sleep(300);
  ls = await scopes();
  check(ls.length === before && ls.find((s) => s.key === 'project:errand').aliases.includes('Newname'), '同一远程的新名字自动关联到同一份', JSON.stringify(ls.map((s) => [s.key, s.aliases])));
  check(ls.find((s) => s.key === 'project:other')?.rules.length === 1 && !ls.find((s) => s.key === 'project:errand').aliases.includes('Other'), 'fork（远程不同）不并');

  // ---------- 秘书删改 ----------
  client.send(JSON.stringify({ t: 'sup_send', text: '把“手机端入口要醒目”那条项目规则删掉，junction 那条改成：工作树里禁止 junction / 符号链接' }));
  const sec = mac.msgs.some((m) => m.t === 'sup_run') ? mac : pc;
  let sr = await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 5000) { for (const a of [mac, pc]) { const m = a.msgs.find((x) => x.t === 'sup_run' && x.role === 'secretary' && x.trigger === 'user'); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return [a, m]; } } await sleep(30); } throw new Error('等不到 Awen 一轮\n' + log.slice(-1500)); })();
  void sec;
  const [sa, run] = sr;
  const ids = [...run.prompt.matchAll(/\[r:([0-9a-f-]{8})\] ([^\n（]+)/g)].map((m) => ({ id: m[1], rule: m[2] }));
  const canEdit = sa === mac;
  check(!canEdit || (ids.length >= 4 && run.prompt.includes('forget_rule')), '有 rule_edit 的电脑跑 Awen：规则带 [r:id] 和用法', run.prompt.slice(0, 200));
  const idOf = (t) => (ids.find((x) => x.rule.includes(t)) ?? {}).id ?? (ls.flatMap((s) => s.rules).find((r) => r.rule.includes(t))?.id ?? '').slice(0, 8);
  let r = await sa.call(run.roundId, 'forget_rule', { id: idOf('醒目') });
  check(r.ok && /已删掉/.test(r.data.note), 'forget_rule 删掉一条', r.error ?? JSON.stringify(r.data));
  r = await sa.call(run.roundId, 'update_rule', { id: idOf('junction'), rule: '工作树里禁止 junction / 符号链接' });
  check(r.ok && /另一台电脑上叫/.test(r.data.note), 'update_rule 改写（提示两边共用）', r.error ?? JSON.stringify(r.data));
  r = await sa.call(run.roundId, 'list_rules', { project: 'Remote Claude' });
  check(r.ok && r.data.scopes.length === 1 && r.data.scopes[0].rules.some((x) => x.rule.includes('禁止 junction')), 'list_rules 按别名也能查到那份', r.error ?? JSON.stringify(r.data));
  sa.done(run.roundId);
  await sleep(150);
  const r4 = await runOn(pc, 'pc/rc');
  check(r4.rules.includes('禁止 junction') && !r4.rules.includes('醒目'), '删改一次，台式机那边的工人也生效', r4.rules);

  // 没有用户打字的轮次（按钮 / 后台）不能删改：伪造一个后台协调轮的调用也被拒
  r = await sa.call(run.roundId, 'forget_rule', { id: idOf('versionCode') });
  check(!r.ok, '这一轮结束后不能再删', r.error);
  check((await scopes()).find((s) => s.key === 'project:errand').rules.some((x) => x.rule.includes('versionCode')), 'versionCode 那条还在');
} catch (err) {
  bad++;
  console.log('✘ 出错', err);
} finally {
  try { client?.close(); } catch {}
  try { await stop(); } catch {}
  fs.rmSync(data, { recursive: true, force: true });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
