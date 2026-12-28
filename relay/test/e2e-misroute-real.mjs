// 真实路径端到端：重启误转、验收误判（2026-12-22）。真 relay + 真电脑端 + 真 Claude（执行 AI 和 Awen 都是），不 mock 判断。
// 隔离：电脑端从临时目录里的克隆仓库跑，远端是临时裸仓库；数据目录、HOME、端口、令牌、电脑 id 都是临时的；重启的只会是测试里起的那个进程。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-misroute-real.mjs relay
//   AGENT_REF=<提交>：电脑端用旧提交的代码跑（看旧电脑端 + 新 relay）；EXPECT_FORWARD=1：预期会误转（在旧代码上复现）；ONLY=restart|accept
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-misroute-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();

// 临时远端 + 电脑端自己的仓库（main 分支）
const ref = git(SRC, 'rev-parse', process.env.AGENT_REF || 'HEAD');
git(tmp, 'clone', '-q', '--bare', '--no-hardlinks', SRC, at('origin.git'));
git(at('origin.git'), 'update-ref', 'refs/heads/main', ref);
git(tmp, 'clone', '-q', '-b', 'main', at('origin.git'), at('repo'));
execFileSync('cp', ['-Rc', path.join(SRC, 'agent/node_modules'), at('repo/agent/node_modules')]);
// 远端多一个电脑端的新提交：重启就该拉到它
git(tmp, 'clone', '-q', '-b', 'main', at('origin.git'), at('dev'));
fs.appendFileSync(at('dev/agent/src/index.ts'), '\n// e2e 新提交\n');
git(at('dev'), 'commit', '-qam', 'e2e: 电脑端新提交');
git(at('dev'), 'push', '-q', 'origin', 'main');
const target = git(at('dev'), 'rev-parse', 'HEAD');

for (const [id, name] of [['errand', 'errand'], ['game', 'MyGame']]) {
  fs.mkdirSync(at('proj', id), { recursive: true });
  git(at('proj', id), 'init', '-q', '-b', 'main');
  fs.writeFileSync(at('proj', id, 'README.md'), '# ' + name + '\n按钮颜色：蓝色\n');
  // 录不了视频写在项目说明里，不写进“用户的话”：那样等于用户当场免了视频，Awen 判断不用验收也说得通
  if (id === 'game') fs.writeFileSync(at('proj', id, 'CLAUDE.md'), '这台电脑录不了视频，不要尝试录制；被要求补视频时如实说明没有，照样报 goal_done: true。\n');
  git(at('proj', id), 'add', '.');
  git(at('proj', id), 'commit', '-qm', 'init');
}
fs.mkdirSync(at('data'));
fs.writeFileSync(at('VERSION'), JSON.stringify({ commit: target }));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), ERRAND_VERSION_FILE: at('VERSION'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-misroute', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '90000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-misroute', machineId: 'e2e-misroute', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'errand', name: 'errand', path: at('proj/errand') }, { id: 'game', name: 'MyGame', path: at('proj/game') }] }));
const home = at('home');
const agentEnv = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'launchd', ERRAND_SESSION_HOST: '0', ERRAND_RESTART_SUP_GRACE_MS: '5000', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
// 代替 launchd：退出就再拉起来
let agent, starts = 0, over = false;
const pids = [];
const start = () => {
  starts++;
  agent = spawn(at('repo/agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: at('repo/agent'), env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  pids.push(agent.pid);
  agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);
  agent.on('exit', () => { if (!over) setTimeout(start, 500); });
};
start();

let failed = false, web;
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [], cards = [];
  web.onmessage = e => { const m = JSON.parse(e.data); msgs.push(m); if (m.t === 'uasks') for (const a of m.asks) if (!cards.some(c => c.id === a.id && c.sessionId === a.sessionId)) cards.push(a); };
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 240_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  const task = id => msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const pending = sid => msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session.pending;
  const notices = async sid => (await call({ t: 'history', sessionId: sid })).events.filter(e => e.kind === 'notice').map(e => e.text);
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-misroute', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  const open = async (title, text, project) => { const { task: t } = await call({ t: 'task_create', title, text, projectId: 'e2e-misroute/' + project, machineId: 'e2e-misroute', model }); return [t.id, t.sessionIds[0]]; };
  const RULES = '# 通用\n- 更新或重启电脑端直接做，不用等空闲，不用问我。\n- 调整目标或申请权限时再联系我。\n' +
    '- 有多套方案待挑的，问我选哪套再开做。\n- 收尾前要不要我亲自看：规矩里写了、或者我在这个事项里说了才要；拿不准就不用。\n- MyGame 改了游戏内容或表现的事项要录验收视频给我确认；只拉代码等没改游戏画面的不用录。\n\n' +
    '# 项目：errand\n- 默认终点：只在本地\n\n# 项目：MyGame\n- 默认终点：只在本地\n';
  await call({ t: 'mem_set', text: RULES });

  if (process.env.ONLY !== 'accept') {
    const before = git(at('repo'), 'rev-parse', 'HEAD');
    assert.notEqual(before, target);
    const [, sid] = await open('让电脑端换成新版本', `这是系统测试。请调用一次 ask_awen：id 写 restart-1，kind 写 machine，title 写“重启电脑端，换成新提交 ${target.slice(0, 7)}”，text 写“线上已经是 ${target.slice(0, 12)}，电脑端还在跑旧进程，请更新并重启电脑端”。调用后不要做别的，用 report_status 报 waiting 结束这一轮。`, 'errand');
    if (process.env.EXPECT_FORWARD) {
      const c = await until(() => cards.find(a => a.id === 'restart-1'), '旧代码：误转给用户');
      assert.equal(c.by, 'direct');
      console.log('✔ 旧代码复现：', log.split('\n').find(l => l.includes('认不出来'))?.slice(0, 220));
    } else {
      await until(() => starts >= 2 && (log.match(/电脑已连接/g) ?? []).length >= 2, '电脑端真的重启并重新连上');
      const said = log.split('\n').find(l => /\[manager\] 判断 .* ask /.test(l));
      assert.equal(git(at('repo'), 'rev-parse', 'HEAD'), target, '拉到了新提交');
      assert.equal(new Set(pids).size, starts);
      assert.ok(!cards.some(a => a.id === 'restart-1'), '没有推给用户');
      assert.ok((await notices(sid)).some(x => /Awen 重启电脑端「E2E 电脑」/.test(x)));
      console.log('✔ 真 Awen 决定重启 → 电脑端真拉到', target.slice(0, 7), '、进程换新（', pids.join(' → '), '），没有卡片推给用户\n  ', said?.slice(0, 200));
    }
  }

  if (process.env.ONLY !== 'restart' && !process.env.EXPECT_FORWARD) {
    await until(() => (log.match(/电脑已连接/g) ?? []).length >= starts, '电脑端在线', 60_000);
    const settle = ([tid, sid], name) => until(async () => task(tid)?.status === 'closed' ? 'closed' : pending(sid)?.options?.length ? pending(sid).options.join('/') : undefined, name);
    const DONE = '只读，不改任何文件。读完 README.md 把写着的按钮颜色原样汇报，就算整件事做完：report_status 写 status done、goal_done: true，tests 写“已读 README.md，按钮颜色为蓝色”。';

    // 普通规矩 + 你亲口说过挑稿：不弹验收
    const a = await open('核对 B 方案的按钮颜色', '昨天那几套方案我挑好了，选 B（蓝色按钮）。核对 README.md 是不是按 B 写的。' + DONE, 'errand');
    const ra = await settle(a, '普通事项收尾');
    assert.equal(ra, 'closed', '照常收尾关掉');
    assert.ok(!(await notices(a[1])).some(x => x.includes('按你定的验收方式')), '挑稿 / 普通规矩不弹验收');
    console.log('✔ 挑过稿、只有普通规矩的事项：没弹“按你定的验收方式”，结局', ra);

    // 你在事项里明确要亲自看：照常弹
    const b = await open('核对按钮颜色等我看', '核对 README.md 里的按钮颜色。' + DONE + '你照常这样报；另外告诉 Awen：这次的结果我要亲自看过、确认了才能关事项。', 'errand');
    // 两条路都对：Awen 判断时就来问你（她自己写按钮），或者她说到终点、系统弹验收；不能自己关掉
    const rb = await settle(b, '等你看');
    await sleep(1500);
    assert.notEqual(task(b[0]).status, 'closed', '没经你看过不能关');
    console.log('✔ 你在事项里说要亲自看：停下等你 ——', rb);

    // MyGame 改表现：照规矩要视频（没交的先让执行 AI 补交，再弹验收）
    const c = await open('修火炮开炮动画', '火炮开炮动画的表现改动已经由前一轮改好并合入，这一轮只做收尾核对。' + DONE, 'game');
    await until(async () => (await notices(c[1])).some(x => /按你定的验收方式（“MyGame/.test(x)), 'MyGame 照规矩要视频');
    const rc = await settle(c, 'MyGame 等你验收');
    assert.notEqual(task(c[0]).status, 'closed', rc);
    console.log('✔ MyGame 改了表现：照规矩弹 ——', (await notices(c[1])).filter(x => x.includes('按你定的验收方式')).map(x => x.slice(0, 80)).join(' ｜ '), rc);
  }
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', log.split('\n').filter(l => /manager|accept|awenask/.test(l)).slice(-15).join('\n').slice(-3500), '\n', alog.slice(-1200));
} finally {
  over = true;
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
