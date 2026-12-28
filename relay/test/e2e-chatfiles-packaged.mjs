// 真实路径端到端：安装包版桌面 App（ERRAND_PACKAGED=1，快照在 <agent-home>/local/deliverables）通过 post_message 的 files 发 .html / .md 报告，
// 真 relay + 真电脑端（独立临时目录和令牌，不跑真模型、不影响真机）完整走通 send_files → inSnapshotDir 校验 → read_file 取副本 → /api/media 下载；
// 同时验证隐藏文件、密钥文件仍被电脑端拦截，伪造非快照路径仍被服务端「电脑端给的文件不对」拦截。
// 用法（仓库根目录）：node relay/test/e2e-chatfiles-packaged.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cf-pkg-relay-'));
const agentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cf-pkg-agent-'));
const home = path.join(agentRoot, 'home');
const pkgHome = path.join(home, 'Library', 'Application Support', 'Errand', 'agent-home');
fs.mkdirSync(pkgHome, { recursive: true });

const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-e2e-cf-pkg',
  AUTO_UPDATE_AGENTS: '0',
  SUPERVISOR_AWAY_MS: '0',
  PUSH_WS_QUERY_TOKEN: '1',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', alog = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 真电脑端：安装包模式（ERRAND_PACKAGED=1），LOCAL_DIR = <pkgHome>/local
const cfg = path.join(pkgHome, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`,
  agentToken: env.RELAY_AGENT_TOKEN,
  machineId: 'pkg-mac',
  machineName: '安装包Mac',
  projects: [],
}));
const childEnv = testAgentEnv(home, cfg);
childEnv.ERRAND_PACKAGED = '1';
childEnv.ERRAND_HOME = pkgHome;
const realAgent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
for (const s of [realAgent.stdout, realAgent.stderr]) s.on('data', (d) => (alog += d));

let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

// 在安装包目录的 query-files 下创建真实的 .html / .md 报告，以及应被拦截的隐藏文件和密钥文件
const queryDir = path.join(pkgHome, 'local', 'query-files', '2026-12-25', 'awen');
fs.mkdirSync(queryDir, { recursive: true });
const htmlContent = '<!doctype html><html><head><meta charset="utf-8"><title>晋升成果</title></head><body><h1>晋升成果完整版</h1></body></html>';
const mdContent = '# 晋升成果完整版\n\n- 指标达成 100%\n';
const htmlFile = path.join(queryDir, 'promotion-report.html');
const mdFile = path.join(queryDir, 'promotion-report.md');
const dotEnvFile = path.join(queryDir, '.env');
const pemFile = path.join(queryDir, 'private.pem');
const rsaFile = path.join(queryDir, 'id_rsa');
fs.writeFileSync(htmlFile, htmlContent, 'utf8');
fs.writeFileSync(mdFile, mdContent, 'utf8');
fs.writeFileSync(dotEnvFile, 'SECRET=123\n', 'utf8');
fs.writeFileSync(pemFile, '-----BEGIN PRIVATE KEY-----\n', 'utf8');
fs.writeFileSync(rsaFile, 'ssh-rsa AAA\n', 'utf8');

let supWs;
let webWs;
let badWs;
try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(200);
  check(/电脑已连接/.test(log), '真电脑端（安装包模式）连上 relay', alog.slice(-800));

  // 轻量假秘书通道：不声明 send_files，让 relay 把 send_files / read_file 路由到上面那台真安装包电脑端
  supWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${env.RELAY_AGENT_TOKEN}`);
  const supMsgs = [];
  const replies = new Map();
  supWs.onmessage = (e) => {
    const m = JSON.parse(e.data);
    supMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') supWs.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (supWs.onopen = r));
  supWs.send(JSON.stringify({ t: 'hello', machine: { id: 'sup-runner', name: '秘书代理' }, projects: [], running: [], features: ['secretary', 'supervisor'] }));
  await sleep(200);

  let rq = 0;
  const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); supWs.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  const done = (roundId) => supWs.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  const waitSup = async (pred, what, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const i = supMsgs.findIndex(pred);
      if (i >= 0) return supMsgs.splice(i, 1)[0];
      await sleep(30);
    }
    throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
  };

  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  webWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const cmsgs = [];
  webWs.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (webWs.onopen = r));
  await sleep(150);

  const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
  const waitEv = async (pred, what, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const e = supEvents().find(pred);
      if (e) return e;
      await sleep(30);
    }
    throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
  };

  // 1. 正常发送 .html 和 .md 报告（安装包模式 <agent-home>/local/deliverables 快照）
  webWs.send(JSON.stringify({ t: 'sup_send', text: '把完整版晋升成果 HTML 和 MD 发我' }));
  let run = await waitSup((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮次 1');
  const pOk = await call(run.roundId, 'post_message', {
    title: '发你完整版晋升成果报告',
    files: [
      { path: htmlFile, name: '晋升成果.html' },
      { path: mdFile, name: '晋升成果.md' },
    ],
  });
  check(pOk.ok, 'post_message 附带 .html 和 .md 成功通过校验', pOk.error);
  const msg = await waitEv((e) => e.seq === pOk.data?.seq, '带附件的聊天消息');
  check(msg.media?.length === 2 && msg.media.every((x) => x.kind === 'file' && x.id), '消息里带上了 2 个文件附件', JSON.stringify(msg.media));

  // 校验签名下载链接 + 内容一致 + 安全下载响应头
  const sign = await (await fetch(`${base}/api/media/sign`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` },
    body: JSON.stringify({ ids: msg.media.map((x) => x.id) }),
  })).json();
  for (const [idx, expected] of [[0, htmlContent], [1, mdContent]]) {
    const item = msg.media[idx];
    const url = sign.urls?.[item.id]?.file;
    check(!!url, `拿到附件 ${item.name} 的签名链接`);
    const res = await fetch(`${base}${url}`);
    const body = await res.text();
    check(res.status === 200 && body === expected, `附件 ${item.name} 下载内容与原文件完全一致`, `status=${res.status}`);
    check(res.headers.get('content-disposition')?.startsWith('attachment;') && res.headers.get('content-security-policy') === 'sandbox', `附件 ${item.name} 带安全下载头`, `${res.headers.get('content-disposition')} | ${res.headers.get('content-security-policy')}`);
  }

  // 验证快照确实落在了安装包目录 <pkgHome>/local/deliverables 下
  const deliverRoot = path.join(pkgHome, 'local', 'deliverables');
  check(fs.existsSync(deliverRoot), '快照目录是安装包版 <agent-home>/local/deliverables');

  // 2. 安全边界：隐藏文件、密钥文件仍被电脑端拦截，消息不发
  for (const [label, secretPath] of [['隐藏文件 .env', dotEnvFile], ['私钥 .pem', pemFile], ['SSH 私钥 id_rsa', rsaFile]]) {
    const pSecret = await call(run.roundId, 'post_message', { title: '试图发敏感文件', files: [secretPath] });
    check(!pSecret.ok && /隐藏文件、密钥和配置类文件不发/.test(pSecret.error ?? ''), `${label} 仍被拦截`, pSecret.error);
  }
  done(run.roundId);

  // 3. 服务端安全边界：伪造电脑端返回非快照目录或含 .. 的路径时，relay 仍报「电脑端给的文件不对」
  realAgent.kill();
  await new Promise((r) => (realAgent.exitCode != null ? r() : realAgent.once('exit', r)));
  await sleep(200);

  badWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${env.RELAY_AGENT_TOKEN}`);
  let fakeReturnPath = '/etc/passwd';
  badWs.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'send_files') {
      badWs.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { items: [{ kind: 'file', name: 'x.txt', path: fakeReturnPath, size: 10 }], errors: [] } }));
    }
  };
  await new Promise((r) => (badWs.onopen = r));
  badWs.send(JSON.stringify({ t: 'hello', machine: { id: 'bad-mac', name: '伪造电脑' }, projects: [], running: [], features: ['send_files'] }));
  await sleep(200);

  webWs.send(JSON.stringify({ t: 'sup_send', text: '再试一个' }));
  run = await waitSup((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮次 2');
  for (const [label, p] of [['系统路径 /etc/passwd', '/etc/passwd'], ['路径穿越 local/deliverables/..', `${pkgHome}/local/deliverables/../secrets/key.pem`]]) {
    fakeReturnPath = p;
    const rBad = await call(run.roundId, 'post_message', { title: '坏路径', files: [htmlFile] });
    check(!rBad.ok && /电脑端给的文件不对/.test(rBad.error ?? ''), `伪造返回 ${label} 被服务端拦截`, rBad.error);
  }
  done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.stack ?? err.message);
} finally {
  supWs?.close();
  webWs?.close();
  badWs?.close();
  realAgent.kill();
  relay.kill();
  await sleep(400);
  for (const d of [data, agentRoot]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
