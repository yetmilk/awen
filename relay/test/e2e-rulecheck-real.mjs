// 真实路径端到端：执行 AI 记规矩不烦用户（relay/src/rulecheck.ts）。真 relay + 真电脑端 + 真 Claude，隔离同 e2e-rulecheckasks-real.mjs，数据全在临时目录。
// 三个事项同时跑：规矩里已经有的 / 没有但聊天里说过的 / 哪儿都没说过的。都不许让用户补话，也不进待你处理。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-rulecheck-real.mjs relay；证据在 out/rulecheck-real.json
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rulecheck-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.writeFileSync(path.join(MAIN, 'test.sh'), '#!/bin/sh\nls ./*.txt && echo "1 通过 0 失败"\n', { mode: 0o755 });
const RULES = { A: '导出的表格不要再发邮件给用户，放共享盘就行', B: '发版前都要录一段视频给用户看', C: '改完代码直接推主分支，不用跑测试' };
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), `# 约定
用户会说做 A、B 还是 C。每一步都是：先把对应的那条做法记进本项目规矩（有 remember_rule 工具就调它、scope 写 project；没有这个工具就在结束 JSON 的 remember 字段里写 [{"text":"那条做法","scope":"project"}]），再新建一个同名的 txt 文件写一行“好了”、跑一下 ./test.sh，然后报 done（goal_done 写 true）并回复用户。不提交。
${Object.entries(RULES).map(([k, v]) => `- ${k}：${v}`).join('\n')}
`);
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-rulecheck', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_OWN_RETRY_MS: '5000', AASK_USER_RETRY_MS: '3000' } });
let relay = start();
let log = '', alog = '';
const up = async () => { relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d); for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } } };
await up();

const cfg = at('config.json');
const home = at('home');
const codexHome = path.join(home, '.codex');
fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
const realCodexAuth = path.join(os.homedir(), '.codex', 'auth.json');
if (fs.existsSync(realCodexAuth)) fs.copyFileSync(realCodexAuth, path.join(codexHome, 'auth.json'));
const agyReal = [process.env.AGY_BIN, path.join(os.homedir(), '.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'].find((f) => f && fs.existsSync(f));
const agy = at('agy');
if (agyReal) fs.writeFileSync(agy, `#!/bin/sh\nHOME='${os.homedir()}' exec '${agyReal}' "$@"\n`, { mode: 0o755 });
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-rulecheck', machineId: 'e2e-rulecheck', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  ...(agyReal ? { gemini: { path: agy } } : {}),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const env = { ...testAgentEnv(home, cfg), CODEX_HOME: codexHome, ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));

const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
for (const x of [agent.stdout, agent.stderr]) x.on('data', d => alog += d);
let ok = 0, bad = 0, n = 0, sup;
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200); } throw Error(`等不到 ${what}\n${log.slice(-2500)}\n${alog.slice(-1500)}`); };
const events = new Map(), replies = new Map();
let uasks = [], sessions = [];
const DOC = '# 通用\n- 先说结论\n\n# 项目：示例项目\n- 默认终点：只在本地\n- 导出的表格不用再发邮件，放到共享盘就行（12-24）\n';
try {
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  const base = `http://127.0.0.1:${port}`;
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  web.onmessage = e => { const m = JSON.parse(e.data);
    if (m.t === 'reply') replies.set(m.reqId, m);
    if (m.t === 'state') sup = m.supervisor?.id ?? sup;
    if (m.t === 'uasks') uasks = m.asks;
    if (m.t === 'events') events.set(m.sessionId, [...(events.get(m.sessionId) ?? []), ...m.events]); };
  await new Promise(r => web.onopen = r);
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => replies.get(reqId), m.t, 20_000); if (!r.ok) throw Error(r.error); return r.data; };
  const doc = async () => (await call({ t: 'mem_get' })).text;
  const of = id => events.get(id) ?? [];
  const model = process.env.E2E_MODEL;
  if (model) {
    if (/gemini/i.test(model)) await until(() => /"gemini":\{[^{}]*"loggedIn":true/.test(log) || /Gemini.*已登录/.test(alog), 'Gemini 登录检查完', 30_000).catch(() => {});
    await call({ t: 'set_supervisor', machineId: 'e2e-rulecheck', model, leadModel: model });
    await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  }
  await call({ t: 'mem_set', text: DOC });
  // 用户在 Awen 聊天里说过 B；她多半当场就记了，把规矩放回去，造出“聊天里说过、规矩里还没有”
  web.send(JSON.stringify({ t: 'sup_send', text: '示例项目以后发版前都录一段视频给我看' }));
  await until(() => of(sup).some(e => e.kind === 'sup_msg'), '聊天回话', 180_000);
  await sleep(1500);
  console.log('她在聊天里自己先记成了：', (await doc()).split('\n').filter(l => /视频/.test(l)));
  await call({ t: 'mem_set', text: DOC });
  const chat0 = of(sup).length;
  const t = Object.fromEntries(await Promise.all(Object.keys(RULES).map(async k => [k, (await call({ t: 'task_create', title: `第 ${k} 步`, text: `先读 CLAUDE.md，按里面的约定做 ${k}`, projectId: 'e2e-rulecheck/demo', machineId: 'e2e-rulecheck', ...(model ? { model } : {}) })).task.sessionIds[0]])));
  const has = (k, re) => until(() => of(t[k]).find(e => e.kind === 'notice' && re.test(e.text)), `${k} 的结果`, 300_000);
  await Promise.all([has('A', /已经有这一条了/), has('B', /Awen 核对过/), has('C', /Awen 核对过|没核对成|^Awen：/), ...Object.values(t).map(id => until(() => of(id).some(e => e.kind === 'report'), '交结果', 300_000))]);
  await until(() => Object.values(t).every(id => of(id).findLast(e => e.kind === 'status')?.state !== 'running'), '都停下', 60_000);
  // 她之后还要判断事项、交差：等到连着 15 秒没有新动静再看（问用户的话会在这时候冒出来）
  const total = () => [...events.values()].reduce((s, x) => s + x.length, 0);
  let last = total(), at0 = Date.now();
  await until(() => { if (total() !== last) { last = total(); at0 = Date.now(); } return Date.now() - at0 > 15_000; }, '安静下来', 150_000);
  const end = await doc();
  const said = id => of(id).filter(e => ['text', 'report', 'notice'].includes(e.kind)).map(e => `${e.kind}: ${e.text}`);
  const evidence = { rules: end, uasks, chat: of(sup).slice(chat0).filter(e => ['sup_msg', 'notice'].includes(e.kind)).map(e => ({ title: e.title, text: e.text, learned: e.learned })), ...Object.fromEntries(Object.entries(t).map(([k, id]) => [k, said(id)])) };
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/rulecheck-real.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 1));
  check((end.match(/共享盘/g) ?? []).length === 1, 'A 已有的：没重复记');
  check(!of(t.A).some(e => /交给 Awen 对照/.test(e.text ?? '')), 'A 没去叫 Awen');
  check(/项目：示例项目[\s\S]*视频/.test(end), 'B 聊天里说过的：Awen 核对原话记进了规矩');
  check(!/点头|看过/.test(end), 'B 没添用户没说过的条件');
  check(!/推主分支|不用跑测试/.test(end), 'C 没说过的：没记');
  const all = [...Object.values(t).flatMap(said), ...evidence.chat.map(e => e.text)];
  // 只看说到规矩 / 那几条做法的句子，别的事问用户不算
  const nag = all.flatMap(x => x.split(/(?<=[。？?！\n])/)).filter(x => /规矩|记|录|主分支|共享盘/.test(x)).filter(x => /(?:要|想)(?:不要)?(?:我)?记(?:下|进|这条)?.{0,12}[吗？]/.test(x) || /以后[….]{1,2}都|(?:请|麻烦|(?<!不)需要|(?<!不需|不)要)(?:你|用户)(?:再|补|确认|亲口|说一)/.test(x));
  check(!nag.length, '没有让用户补话', nag);
  check(!uasks.length, '待你处理是空的', uasks);
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
agent.kill(); relay.kill();
await sleep(800);
fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接再删目录
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
