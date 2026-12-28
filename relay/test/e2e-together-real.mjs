// 真实路径端到端：老账号补第一次一起过规矩（relay/src/together.ts）。真 relay + 真电脑端 + 真 Claude，判断不 mock。
// 1. 静下来以后她先看一遍（合并建议、旧决定归类），再开场；2. 全程不点按钮、打字答，中间岔开一次；3. 过完：规矩真的改了、定时挂上了；
// 4. 真的执行 AI 来问同一类的事 → Awen 判成同一类；放了的她直接定、没放的挂卡。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-together-real.mjs relay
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-together-')));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();
const MAIN = at('proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'index.html'), '<h1>春季活动</h1>\n<img src="photo.png">\n');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 官网改版\n首页大图有两张备选：photo.png（实拍图）、draw.png（插画）。\n');
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), '换图片前先看 README 里的备选，用 report_status 的 needs_decision 问用哪张（选项：实拍图、插画，推荐实拍图），得到答复再改文件。图片文件由设计另外放，不用管在不在。\n');
git(MAIN, 'add', '.'); git(MAIN, 'commit', '-qm', 'init');

const DOC = '# 通用\n- 汇报先说结论\n- 汇报别太长，300 字以内\n- 12 月 1 日之前先别动支付页\n- 做完核对过就收尾，不用我亲自验收\n\n# 项目：官网改版\n- 默认终点：只在本地\n- 截图发手机版的\n- 截图都发手机版的给我看\n';
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_|TOGETHER_)/.test(k)));
let log = '', alog = '', relay;
const boot = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-together', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', TOGETHER_IDLE_MS: '15000', TOGETHER_REASK_MS: '15000', TOGETHER_TICK_MS: '1000' } });
  relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
};
fs.mkdirSync(at('data'));
await boot();
const acc = JSON.parse(fs.readFileSync(at('data', 'accounts.json'), 'utf8')).accounts[0].id;
relay.kill(); await sleep(1500);
// 旧的决定（没归过类）：换图连着 3 次照推荐
const H = 3600_000, row = (id, h, x) => JSON.stringify({ id, at: Date.now() - h * H, who: 'user', kind: 'decision', via: 'pending', project: '官网改版', result: 'picked', doneAt: Date.now() - h * H + 1000, ...x });
fs.mkdirSync(at('data', 'decisions'), { recursive: true });
fs.writeFileSync(at('data', 'decisions', acc + '.jsonl'), [
  row('d1', 90, { question: '首页大图用实拍图还是插画？', options: ['实拍图', '插画'], recommend: '实拍图', choice: '实拍图' }),
  row('d2', 60, { question: '关于我们页的配图用团队照还是图标？', options: ['团队照', '图标'], recommend: '团队照', choice: '团队照' }),
  row('d3', 30, { question: '活动页头图用实拍图还是渐变底？', options: ['实拍图', '渐变底'], recommend: '实拍图', choice: '实拍图' }),
].join('\n') + '\n');
await boot();

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-together', machineId: 'mac', machineName: 'E2E 电脑', dataDir: at('agent-data'), projects: [{ id: 'site', name: '官网改版', path: MAIN }] }));
const home = at('home');
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
let agent, web, failed = false;
const msgs = [];
try {
  const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 300_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'mem_set', text: DOC });
  agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env: { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
  agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await call({ t: 'set_supervisor', machineId: 'mac', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  await until(sup, 'Awen 会话', 20_000);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup().id }));
  setInterval(() => web.readyState === 1 && web.send(JSON.stringify({ t: 'heartbeat', visible: true })), 5000).unref();
  const evFile = () => at('data', 'events', sup().id + '.jsonl');
  const chat = () => fs.existsSync(evFile()) ? fs.readFileSync(evFile(), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => ['user', 'sup_msg', 'sup_choice'].includes(e.kind)) : [];
  const doc = async () => (await call({ t: 'mem_get' })).text;
  const state = () => JSON.parse(fs.readFileSync(at('data', 'together.json'), 'utf8'))[acc];
  let shown = 0;
  const print = () => { const c = chat(); for (const e of c.slice(shown)) console.log(e.kind === 'user' ? '用户：' : e.kind === 'sup_choice' ? '  〔记〕' : 'Awen：', e.text ?? e.said, e.options ? `\n   按钮：${e.options.map(o => o.label).join(' | ')}` : ''); shown = c.length; };
  const ask = () => { const c = chat().filter(e => e.together).at(-1); return c && !chat().some(e => e.kind === 'sup_choice' && e.of === c.seq) ? c : undefined; };
  const say = async text => { web.send(JSON.stringify({ t: 'sup_send', text })); const n0 = chat().length; await until(() => chat().length > n0, '话发出去', 20_000); };

  const open = await until(() => chat().find(e => e.together && !e.together.n), '开场', 120_000);
  print();
  assert.match(open.text, /第一次一起过/);
  const steps = state().run.steps;
  console.log('· 步骤', JSON.stringify(steps), '\n· 攒着的', JSON.stringify(state().pending, null, 1));
  assert.ok(steps.some(s => s.k === 'edit'), '她提了要改的');
  assert.ok(steps.some(s => s.k === 'give'), '旧决定归成一类、够次数了要问放不放');
  const key = steps.find(s => s.k === 'give').key;

  await say('行，来吧');
  await until(() => ask()?.together.n, '第 1 条'); print();
  await say('等下，首页现在用的是哪张图来着？');
  const before = chat().length;
  await until(() => chat().slice(before).some(e => e.together?.n === 1 && !e.together.end), '岔开以后重新放到最下面'); print();
  assert.ok(state().run, '岔开不停');
  for (let k = 0; k < 14 && state().run; k++) {
    const cur = await until(() => !state().run || ask(), '下一条'); if (cur === true) break;
    print();
    // 每条开头标着是哪一节的（12-23 用户：不标的话有些规矩没有上下文）
    assert.match(cur.text, /^\*\*(通用|关于你|项目：官网改版)(、项目：官网改版)?\*\*\n/);
    const s = state().run.steps[state().run.i];
    const seq = cur.seq;
    await say(s.k === 'give' ? '可以，这种你直接定吧' : s.k === 'every' ? '每周五晚上八点半吧' : s.k === 'edit' ? ['嗯听你的，改吧', '这条也行，照你写的'][k % 2] : '都留着');
    await until(() => chat().some(e => e.kind === 'sup_choice' && e.of === seq), '答上：' + cur.text.slice(0, 30));
    await until(() => !state().run || ask(), '下一条发出来');
  }
  await until(() => chat().some(e => e.together?.end), '收尾'); print();
  assert.ok(chat().some(e => e.together && e.text.startsWith('**项目：官网改版**') && /改成（还在项目：官网改版）/.test(e.text)), '项目里的那条标着项目');
  const after = await doc();
  console.log('· 规矩\n' + after);
  assert.match(after, /每周五 20:30 一起过/);
  assert.match(after, /Awen 直接定/);
  assert.ok(!(/- 汇报先说结论\n/.test(after) && /- 汇报别太长/.test(after)) || !/12 月 1 日/.test(after), '点头的改动落进规矩了');
  const wk = fs.readdirSync(at('data', 'todowakes')).flatMap(f => JSON.parse(fs.readFileSync(at('data', 'todowakes', f), 'utf8')).wakes).find(w => w.id === 'sys-review');
  assert.equal(wk?.cron, '30 20 * * 5');
  console.log('✔ 全程打字过完，规矩和定时都对');

  // 真的执行 AI 来问同一类的
  const decisions = () => { const m = new Map(); for (const l of fs.readFileSync(at('data', 'decisions', acc + '.jsonl'), 'utf8').trim().split('\n')) { const r = JSON.parse(l); m.set(r.id, r); } return [...m.values()].filter(r => !/^d\d$/.test(r.id)); };
  const open1 = async (title, text) => (await call({ t: 'task_create', title, text, projectId: 'mac/site', machineId: 'mac' })).task;
  const t1 = await open1('首页换大图', '首页的大图换一张');
  const d1 = await until(() => decisions().find(r => r.taskId === t1.id && r.cls), '放了的这类有决定', 300_000);
  console.log('· 放了的：', JSON.stringify({ who: d1.who, cls: d1.cls, chosen: d1.chosen, plain: d1.plain }));
  assert.deepEqual([d1.who, d1.cls], ['awen', key], '同一类，她直接定');
  console.log('✔ 放给她的类，执行 AI 来问时她直接定，没打扰用户');
  await call({ t: 'class_op', key, give: false });
  assert.ok(!/Awen 直接定/.test(await doc()), '收回来了');
  const t2 = await open1('活动页换头图', '活动页的头图换一张，新建 activity.html');
  const d2 = await until(() => decisions().find(r => r.taskId === t2.id && r.cls), '收回以后有决定', 300_000);
  console.log('· 收回后：', JSON.stringify({ who: d2.who, cls: d2.cls, q: d2.question }));
  assert.deepEqual([d2.who, d2.cls], ['user', key], '收回以后先问用户');
  console.log('✔ 收回以后同一类先问用户');
} catch (err) {
  failed = true;
  if (acc && web) try { console.log(fs.readFileSync(at('data', 'events', msgs.findLast(m => m.t === 'supervisor').supervisor.id + '.jsonl'), 'utf8').trim().split('\n').slice(-6).map(l => l.slice(0, 500)).join('\n')); } catch {}
  console.error('✘', err.stack, '\n', fs.existsSync(at('data', 'together.json')) ? JSON.stringify(JSON.parse(fs.readFileSync(at('data', 'together.json'), 'utf8'))[acc].run) : '', '\n', log.slice(-2500), '\n', alog.slice(-1500));
} finally {
  web?.close(); agent?.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
