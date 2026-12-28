import { testRoot, launchDesktop } from './isolated.mjs';
// 端到端：真的 Awen 桌面 App（Electron）+ 真 relay（临时数据目录、随机端口），在“干净环境”里走一遍：
//   独立的 HOME（没有 ~/.claude、~/.errand）、PATH 里没有 node（App 用自带的 Electron 跑接活程序）。
// 1. 首次打开出向导 → 点“用来接活” → 出 6 位配对码 → 假手机登录确认 → App 拿到专属令牌，接活程序连上 relay
// 2. 环境检查（运行环境内置）；加项目、加 API Key 账号（走本地通道），relay 上看得到项目
// 3. 接活程序自动更新：服务器发布 1.0.1 → relay 自动发更新 → 下载、校验、换版本 → 以 1.0.1 连上（全程不碰 git、不改 .app）
// 4. 坏版本：发布 1.0.2（一启动就崩）→ 更新后连续崩溃 → 自动退回 1.0.1，relay 收到“更新失败已退回”，之后不再更新到 1.0.2
// 用法（在仓库根目录，先 cd desktop-app && npm run agent）：node desktop-app/test/e2e-app.mjs
// 环境变量：ERRAND_APP=<打包好的 Awen 可执行文件>  用打包好的 App 代替开发版（electron .）
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESK = path.join(ROOT, 'desktop-app');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const waitFor = async (fn, what, ms = 20_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(250); } throw new Error('等不到：' + what); };

// 接活程序的本地通道是数据目录里的 socket 文件，路径不能超过 104 字符：Mac 默认的临时目录太长
if (process.platform !== 'win32') process.env.TMPDIR = '/tmp';
const tmp = testRoot();
const HOME = path.join(tmp, 'home');
const data = path.join(tmp, 'relay-data');
const rel = path.join(tmp, 'desktop');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(path.join(rel, 'agent'), { recursive: true });
const port = await freePort();
const B = `http://127.0.0.1:${port}`;

// ---------- relay ----------
const IS_WIN = process.platform === 'win32';
// Windows 上 spawn 不了 npx（是 .cmd）：直接用 node 跑 relay 自己装的 tsx
// 连续验证三个更新包，测试账号选“空闲时更新”，避免立即重启的 30 分钟间隔。
execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./src/accounts.ts')"], {
  cwd: path.join(ROOT, 'relay'), env: { ...process.env, DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' },
});
const { legacy } = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8'));
fs.writeFileSync(path.join(data, 'auto-update-when.json'), JSON.stringify({ [legacy.accountId]: 'idle' }));
const relay = spawn(IS_WIN ? process.execPath : 'npx', IS_WIN ? [path.join(ROOT, 'relay', 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/server.ts'] : ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: data, DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', AUTO_UPDATE_TICK_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WIN,
});
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
await waitFor(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动');
const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).token;
async function stateOf() {
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${admin}`);
  const msgs = [];
  c.onmessage = (e) => msgs.push(JSON.parse(e.data));
  // 建连失败、被关闭也要能退出等待，由外层 waitFor 限时重试。
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    c.onopen = c.onerror = c.onclose = () => { clearTimeout(timer); resolve(); };
  });
  for (let i = 0; i < 40 && !msgs.some((m) => m.t === 'state'); i++) await sleep(50);
  c.close();
  return msgs.find((m) => m.t === 'state') ?? {};
}
const machines = async () => (await stateOf()).machines ?? [];

// ---------- 发布用的接活程序包 ----------
function publish(version, breakIt = false) {
  const out = path.join(tmp, `pkg-${version}`);
  execFileSync(process.execPath, [path.join(ROOT, 'agent', 'scripts', 'build-package.mjs'), out, `${process.platform}-${process.arch}`], { env: { ...process.env, ERRAND_AGENT_VERSION: version }, stdio: 'ignore' });
  if (breakIt) {
    // 坏版本：一启动就崩（重新打 tgz、改清单里的校验值）
    const dir = path.join(out, `${process.platform}-${process.arch}`);
    fs.writeFileSync(path.join(dir, 'agent.mjs'), 'console.error("boom"); process.exit(3);\n');
    const tgz = `awen-agent-${version}-${process.platform}-${process.arch}.tgz`;
    execFileSync('tar', ['-czf', path.join(out, tgz), '-C', dir, '.']);
    const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
    const crypto = awaitCrypto();
    latest.files[`${process.platform}-${process.arch}`].sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(out, tgz))).digest('hex');
    latest.files[`${process.platform}-${process.arch}`].size = fs.statSync(path.join(out, tgz)).size;
    fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify(latest));
  }
  for (const f of fs.readdirSync(out)) if (f.endsWith('.tgz')) fs.copyFileSync(path.join(out, f), path.join(rel, 'agent', f));
  fs.copyFileSync(path.join(out, 'latest.json'), path.join(rel, 'agent', 'latest.json'));
}
let cryptoMod;
function awaitCrypto() { return cryptoMod; }
cryptoMod = await import('node:crypto');

// ---------- App ----------
const dport = await freePort();
// 直接跑 Electron 二进制（node_modules/.bin/electron 是 node 脚本，干净 PATH 里没有 node）
const exe = process.env.ERRAND_APP || path.join(DESK, 'node_modules', 'electron', 'dist', fs.readFileSync(path.join(DESK, 'node_modules', 'electron', 'path.txt'), 'utf8').trim());
const args = process.env.ERRAND_APP ? [`--remote-debugging-port=${dport}`] : [DESK, `--remote-debugging-port=${dport}`];
const cleanPath = IS_WIN ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), process.env.SystemRoot || 'C:\\Windows', path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0')].join(';') : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'); // 没有 node
// Mac 上 Electron 的数据目录不跟 HOME 走：必须用 ERRAND_USER_DATA 指到临时目录，开机启动项也只记在数据目录里（不碰真实设置）
const USER_DATA = path.join(tmp, 'userdata');
const appEnv = { ERRAND_USER_DATA: USER_DATA, ERRAND_FAKE_LOGIN_ITEM: '1', HOME, PATH: cleanPath, ERRAND_URL: `${B}/`, ERRAND_NO_APP_UPDATE: '1', ERRAND_VERSION_FETCH_MS: '3000', LANG: 'zh_CN.UTF-8', TMPDIR: os.tmpdir(),
  // Windows：系统必需的变量照给，用户目录换成临时的（没有 .claude、.errand）
  ...(IS_WIN ? { SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec, TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: HOME, APPDATA: path.join(HOME, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(HOME, 'AppData', 'Local'), ERRAND_IGNORE_GIT_AGENT: '1' } : {}) };
const appProc = launchDesktop(tmp, exe, args, { env: appEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
appProc.stdout.on('data', (d) => (alog += d));
appProc.stderr.on('data', (d) => (alog += d));
// App 的数据目录：打包版是 Awen，开发版（electron .）按 package.json 的 name
const appData = () => USER_DATA;
// 真实的 Awen 设置目录：测试前后不能多出东西
const REAL = IS_WIN ? path.join(process.env.APPDATA || '', 'Errand') : path.join(os.homedir(), 'Library', 'Application Support', 'Errand');
const realSnap = () => ['local.json', 'agent-home', 'updates'].filter((f) => fs.existsSync(path.join(REAL, f))).join(',');
const realBefore = realSnap();
const agentLog = () => { try { return fs.readFileSync(path.join(appData(), 'agent-home', 'logs', 'agent.log'), 'utf8'); } catch { return ''; } };

let cdp, seq = 0;
const pending = new Map();
async function attach() {
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${dport}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('local.html')), '本机窗口');
  cdp = new WebSocket(target.webSocketDebuggerUrl);
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
  await new Promise((r) => (cdp.onopen = r));
}
async function ev(expr) {
  const id = ++seq;
  cdp.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((r) => pending.set(id, r));
  if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || 'evaluate 失败');
  return m.result?.result?.value;
}
// 看实际是否显示（计算样式 + 有没有占位），不只看 hidden 属性：样式里的 display 会盖掉 hidden
const visible = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; for (let x = e; x; x = x.parentElement) if (getComputedStyle(x).display === 'none' || getComputedStyle(x).visibility === 'hidden') return false; return e.getClientRects().length > 0; })()`);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);

/** 第一次打开是网页的登录页：从那儿点“用 6 位数接这台电脑”（等于 errandDesktop.openSettings('pair')）打开本机页 */
async function openPairPage() {
  const t = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${dport}/json`)).json()).find((x) => x.type === 'page' && x.url.startsWith(B)), '网页', 40_000);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  await waitFor(() => new Promise((r) => {
    ws.onmessage = (e) => r(JSON.parse(e.data).result?.result?.value === true);
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(() => { const b = document.querySelector('.code-entry button'); b?.click(); return !!b; })()`, returnByValue: true } }));
  }), '“用 6 位数接这台电脑”', 40_000);
  ws.close();
}

try {
  await openPairPage();
  await attach();
  check(await waitFor(() => visible('#p-pairing'), '配对页', 40000), '登录页点“用 6 位数接这台电脑”：进配对页');
  const code = (await waitFor(async () => { const t = (await text('#code')).replace(/\s/g, ''); return /^\d{6}$/.test(t) && t; }, '配对码')).replace(/\s/g, '');
  check(/^\d{6}$/.test(code) && (await ev(`document.querySelector('#qr').src.startsWith('data:image')`)), '出 6 位配对码和二维码', code);
  // 假手机：看信息、确认
  const info = await (await fetch(`${B}/api/pair/info?code=${code}`, { headers: { authorization: `Bearer ${admin}` } })).json();
  check(!!info.hostname, '手机看得到是哪台电脑', JSON.stringify(info));
  await post('/api/pair/confirm', { code, machineName: '测试电脑' }, admin);
  check(await waitFor(() => visible('#p-models'), '配对后进入接入模型'), '手机确认后 App 自动进入下一步（接入模型）');
  const m1 = await waitFor(async () => (await machines()).find((m) => m.name === '测试电脑' && m.online), '电脑上线', 30_000);
  check(m1.managed === 'app' && m1.version?.pkg === '1.0.0', '接活程序（App 自带 1.0.0）连上 relay', JSON.stringify({ managed: m1.managed, v: m1.version }));
  const cfg = JSON.parse(fs.readFileSync(path.join(appData(), 'agent-home', 'config.json'), 'utf8'));
  check(cfg.agentToken.startsWith('et_'), '本机配置里是专属令牌');
  check(await visible('#mg-openai') && /ChatGPT · Codex/.test(await text('#mg-openai')), '接入模型页：三家平级（App 自带的电脑端报了 Codex / Gemini 状态）', await text('#mg-openai'));
  check(await visible('#steps'), '向导里显示步骤条');
  await ev(`go('env')`);
  check(await waitFor(async () => /内置/.test(await text('#e-runtime')), '运行环境'), '运行环境显示内置（PATH 里没有 node）');
  // 这台测试机在 /opt/homebrew/bin 装了 Claude Code（系统级，隔离不掉）：找到就显示版本，没找到就要有“安装”按钮
  const ct = await waitFor(async () => { const t = await text('#e-claude'); return t !== '检查中' && t; }, 'Claude 检查');
  check(/没找到/.test(ct) ? await visible('#e-claude-b') : /\d/.test(ct) && !(await visible('#e-claude-b')), 'Claude Code 检查：没装给“安装”按钮，装了显示版本', ct);
  const gt = await waitFor(async () => { const t = await text('#e-git'); return t !== '检查中' && t; }, 'Git 检查');
  check(/没/.test(gt) ? await visible('#e-git-b') : !(await visible('#e-git-b')), 'Git 检查：装了就不显示“安装”按钮（看实际是否显示）', gt);

  // 项目、API Key（走本地通道；选文件夹的系统对话框没法自动点）
  const proj = path.join(HOME, 'code', 'demo');
  fs.mkdirSync(proj, { recursive: true });
  await ev(`errandLocal.agent({ t: 'add_project', path: ${JSON.stringify(proj)} })`);
  const m2 = await waitFor(async () => JSON.stringify((await stateOf()).projects ?? []).includes(JSON.stringify(proj).slice(1, -1)), 'relay 看到项目');
  check(!!m2, '加项目：relay 上看得到');
  await ev(`errandLocal.agent({ t: 'claude', action: { action: 'add_api_key', label: '测试 Key', apiKey: 'sk-ant-api03-${'a'.repeat(40)}' } })`);
  const acct = await waitFor(async () => { const s = await ev('errandLocal.get()'); return s.status?.claude?.profiles?.find((p) => p.label === '测试 Key'); }, 'API Key 账号');
  check(acct.auth === 'signed_in' && /…aaaa$/.test(acct.identity), 'API Key 账号：不用登录，只显示末 4 位', JSON.stringify(acct));
  const saved = JSON.parse(fs.readFileSync(path.join(appData(), 'agent-home', 'config.json'), 'utf8'));
  check(saved.claudeAccounts?.[0]?.apiKey?.startsWith('sk-ant-') && (IS_WIN || (fs.statSync(path.join(appData(), 'agent-home', 'config.json')).mode & 0o077) === 0), '密钥只存在本机配置（权限 600；Windows 没有这种权限位，只看在不在本机配置里）');

  // 主页
  await ev(`wizard=true;go('models')`);
  await click('#mNext');
  check(!(await ev(`document.querySelector('#autostart').checked`)), '配对后不悄悄打开开机自启');
  check(await visible('#wizAutoRow') && (await ev(`document.querySelector('#wizAutostart').checked`)), '向导最后一步：开机自启勾选框可见、默认勾上');
  await click('[data-act="finish"]');
  // 测试机可能没装 Claude Code / Git（隔离的 PATH）：缺了要先列出来，点“稍后再说”才完成
  if (await waitFor(async () => (await visible('#finishWarn')) || (await visible('#p-home')), '完成或提示缺东西')) {
    if (await visible('#finishWarn')) {
      check(/先这样也行/.test(await text('#finishWarn')) && !/会失败/.test(await text('#finishWarn')), '缺东西时温和提示“先这样也行”', await text('#finishWarn'));
      await click('[data-act="finishAnyway"]');
    }
  }
  check(await waitFor(async () => /在线/.test(await text('#hSummary')), '主页在线'), '完成向导：本机页显示在线');
  check(await ev(`document.querySelector('#autostart').checked`), '向导里勾着开机自启：完成后打开');
  check(!(await visible('#steps')) && !(await visible('#back')), '本机主页：不显示向导的步骤条');
  await ev(`go('update')`); // 托盘“检查更新”进的就是这一页
  check(await visible('#p-update') && !(await visible('#applyBtn')), '更新页：App 没有新版时不显示“安装新版本”按钮', await text('#uShell'));
  await ev(`go('home')`);

  // ---------- 自动更新 ----------
  publish('1.0.1');
  const m3 = await waitFor(async () => (await machines()).find((m) => m.name === '测试电脑' && m.online && m.version?.pkg === '1.0.1'), '更新到 1.0.1', 90_000);
  check(!!m3, '服务器发布 1.0.1：自动下载、换版本、以新版本连上（不靠 git）');
  check(fs.existsSync(path.join(appData(), 'agent-home', 'agent', 'versions', '1.0.1', 'agent.mjs')), '新版本放在用户数据目录（不改 App 本身）');

  // ---------- 坏版本退回 ----------
  publish('1.0.2', true);
  const st = await waitFor(async () => { const m = (await machines()).find((x) => x.name === '测试电脑'); return m?.update?.phase === 'failed' && /退回/.test(m.update.text) && m.online && m.version?.pkg === '1.0.1' && m; }, '坏版本退回', 120_000);
  check(!!st, '1.0.2 起不来：自动退回 1.0.1，relay 收到“更新失败已退回”', st?.update?.text);
  const hs = JSON.parse(fs.readFileSync(path.join(appData(), 'agent-home', 'agent', 'state.json'), 'utf8'));
  check(hs.bad.includes('1.0.2') && hs.current === '1.0.1', '记下坏版本，当前回到 1.0.1', JSON.stringify(hs));
  await sleep(8000);
  const m4 = (await machines()).find((x) => x.name === '测试电脑');
  check(m4.online && m4.version?.pkg === '1.0.1' && !m4.outdated, '之后不再自动更新到坏版本（不算落后）', JSON.stringify(m4.version));
  check(await waitFor(async () => /退回/.test(await text('#hEvent')), '本机页提示'), '本机页提示“更新失败，已自动退回”');
  const hv = await waitFor(async () => { const t = await text('#hVersion'); return /1\.0\.2/.test(t) && t; }, '版本栏提到 1.0.2', 20_000).catch(() => text('#hVersion'));
  check(/已退回，不可用/.test(hv) && !/最新 1\.0\.2/.test(hv), '版本栏：退回的坏版本不写成“最新”，标“已退回，不可用”', hv);
  check(!/最新 1\.0\.2/.test(await text('#uAgent')), '更新页：接活程序一栏同样不把坏版本当最新', await text('#uAgent'));
  // 之后发好版本：照常更新
  publish('1.0.3');
  const m5 = await waitFor(async () => (await machines()).find((m) => m.name === '测试电脑' && m.online && m.version?.pkg === '1.0.3'), '更新到 1.0.3', 90_000).catch(() => null);
  check(!!m5, '坏版本之后发布好版本 1.0.3：照常自动更新');
  const hv2 = await waitFor(async () => { const t = await text('#hVersion'); return /1\.0\.3/.test(t) && t; }, '版本栏 1.0.3', 20_000).catch(() => text('#hVersion'));
  check(/Awen 电脑端 1\.0\.3/.test(hv2) && !/退回/.test(hv2), '版本栏：换到好版本后正常显示', hv2);
  check(realSnap() === realBefore, '没碰真实的 Awen 设置目录', realSnap());
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message, '\n--- relay ---\n', rlog.slice(-1500), '\n--- app ---\n', alog.slice(-1500), '\n--- agent ---\n', agentLog().slice(-2500));
} finally {
  try { cdp?.close(); } catch {}
  appProc.kill();
  await sleep(1500);
  if (IS_WIN) {
    try { execFileSync('taskkill.exe', ['/T', '/F', '/PID', String(relay.pid)], { stdio: 'ignore' }); } catch {}
    // 接活程序是 App 的子进程，App 退出时会停掉它；保险起见按临时目录找一下
    try { execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { stdio: 'ignore' }); } catch {}
  } else {
    try { process.kill(-relay.pid, 'SIGKILL'); } catch {} // 整个进程组（npx 里面的 node 也杀掉）
    // 接活程序是 App 的子进程，App 退出时会停掉它；保险起见按数据目录找一下
    try { execFileSync('pkill', ['-f', tmp]); } catch {}
  }
  if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
