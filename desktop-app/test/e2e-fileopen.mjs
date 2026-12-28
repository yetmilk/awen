// 端到端：真的 Awen 桌面 App（Electron，开发版 electron .）+ 真 relay（临时数据目录、随机端口）+ 假电脑端（临时项目）。
// 1. 网页拿得到 window.errandDesktop 的文件接口（getPathForFile / revealInFinder / openInEditor / openPreviewUrl）
// 2. 用编辑器打开：真的起编辑器进程（用 ERRAND_EDITOR 指向一个记参数的小脚本），带 -g 文件:行号；目录、不存在的路径被主进程拒绝
// 3. 同源 PDF / 原图：window.open、target=_blank 链接、直接跳转都不会把主窗口换掉，而是开出单独的预览窗口（预览窗口里没有桌面桥）
// 用法（仓库根目录，desktop-app 和 relay 装好依赖）：node desktop-app/test/e2e-fileopen.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(DESK, '..');
const require = createRequire(import.meta.url);
const ELECTRON = require(path.join(DESK, 'node_modules', 'electron'));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : (x ?? '')); };

import { testRoot, launchDesktop } from './isolated.mjs';
const tmp = testRoot();
const proj = path.join(tmp, 'proj');
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.writeFileSync(path.join(proj, 'src', 'app.ts'), 'export const a = 1;\n'.repeat(20));
const PDF = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
fs.writeFileSync(path.join(proj, 'spec.pdf'), PDF);
// 假编辑器：把收到的参数写进文件
const editorLog = path.join(tmp, 'editor-args.txt');
const editor = path.join(tmp, 'fake-editor.sh');
fs.writeFileSync(editor, `#!/bin/sh\nprintf '%s\\n' "$@" > '${editorLog}'\n`, { mode: 0o755 });

// ---------- relay ----------
const port = await freePort();
const B = `http://127.0.0.1:${port}`;
const relay = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay-data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'], detached: true,
});
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d)); relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${B}/api/version`); break; } catch { await sleep(200); } }

// 假电脑端：只答读文件
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') return;
  const m = JSON.parse(e.data);
  if (m.t === 'read_file') {
    const buf = fs.readFileSync(path.join(proj, m.path));
    const head = Buffer.from(JSON.stringify({ reqId: m.reqId, size: buf.length, start: m.start, mime: 'application/pdf' }));
    const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
    agent.send(Buffer.concat([len, head, buf.subarray(m.start, m.start + m.length)]));
  } else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例Mac' }, projects: [{ id: 'orders', name: '订单系统', path: proj, isGit: false }], running: [], features: ['files'] }));
const login = await (await fetch(`${B}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const homeDir = path.join(tmp, 'home');
const promoDir = path.join(homeDir, 'Documents', 'demo-docs');
const demoHtml = path.join(promoDir, '2026-项目演示稿.html');
const delivDir = path.join(homeDir, '.errand', 'wt', 'demo', '_deliverables');
const delivMd = path.join(delivDir, '示例角色设定.md');
const runSh = path.join(homeDir, 'Documents', 'run.sh');
const sshKey = path.join(homeDir, '.ssh', 'id_rsa');
const envSecret = path.join(homeDir, '.env');
const linkSecret = path.join(homeDir, 'Documents', 'link-secret.txt');
fs.mkdirSync(promoDir, { recursive: true });
fs.mkdirSync(delivDir, { recursive: true });
fs.mkdirSync(path.dirname(sshKey), { recursive: true });
fs.writeFileSync(demoHtml, '<h1>演示稿</h1>');
fs.writeFileSync(delivMd, '# 9只杂鱼怪物设定');
fs.writeFileSync(runSh, '#!/bin/sh\necho hi\n', { mode: 0o755 });
fs.writeFileSync(sshKey, 'PRIVATE-KEY');
fs.writeFileSync(envSecret, 'SECRET=1');
fs.symlinkSync(sshKey, linkSecret);

// ---------- 桌面 App ----------
const dport = await freePort();
const app = launchDesktop(tmp, ELECTRON, ['.', `--remote-debugging-port=${dport}`], {
  cwd: DESK,
  env: { ...process.env, ERRAND_URL: `${B}/`, ERRAND_USER_DATA: path.join(tmp, 'userdata'), ERRAND_EDITOR: editor, HOME: homeDir, ERRAND_DEBUG: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let alog = '';
app.stdout.on('data', (d) => (alog += d)); app.stderr.on('data', (d) => (alog += d));

const targets = async () => { try { return await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); } catch { return []; } };
let page;
for (let i = 0; i < 100 && !page; i++) { page = (await targets()).find((t) => t.type === 'page' && t.url.startsWith(B)); if (!page) await sleep(300); }
const cdpOf = async (t) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cmd = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const js = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; return r?.exceptionDetails ? { __err: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text } : r?.result?.value; };
  return { ws, cmd, js };
};
const previews = async () => (await targets()).filter((t) => t.type === 'page' && t.url.includes('/api/file'));

try {
  check(!!page, '桌面 App 起来了，主窗口加载 relay', alog.slice(-800));
  const M = await cdpOf(page);
  await M.js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.reload(); 1`);
  await sleep(2500);
  const api = await M.js(`JSON.stringify(Object.keys(window.errandDesktop || {}).filter((k) => typeof errandDesktop[k] === 'function' || k === 'isDesktopApp'))`);
  check(['getPathForFile', 'revealInFinder', 'openLocalPath', 'statLocalPaths', 'openInEditor', 'openPreviewUrl'].every((k) => api?.includes(k)), '网页拿得到桌面桥的文件接口（含 openLocalPath / statLocalPaths）', api);
  check((await M.js(`errandDesktop.getPathForFile(new File(['x'], 'a.txt'))`)) === '', 'getPathForFile：不是本机文件时返回空串（不报错）');

  // 本机路径存在性校验 + 安全边界 + 前端消息真实渲染激活（零弹窗，不干扰真机）
  const stRes = await M.js(`errandDesktop.statLocalPaths(${JSON.stringify([
    '~/Documents/demo-docs/2026-项目演示稿.html',
    '~/Documents/demo-docs',
    delivMd,
    '~/Documents/run.sh',
    '~/.ssh/id_rsa',
    '~/.env',
    '~/Documents/link-secret.txt',
    '/etc/passwd',
    '~/Documents/not-found.html',
  ])}).then((r) => JSON.stringify(r))`);
  const st = JSON.parse(stRes || '{}');
  check(st['~/Documents/demo-docs/2026-项目演示稿.html']?.exists && !st['~/Documents/demo-docs/2026-项目演示稿.html']?.executable, 'statLocalPaths：中文 HTML 路径存在且允许', stRes);
  check(st['~/Documents/demo-docs']?.exists && st['~/Documents/demo-docs']?.isDir, 'statLocalPaths：~/ 目录存在且识别为目录', stRes);
  check(st[delivMd]?.exists && st[delivMd]?.allowed, 'statLocalPaths：绝对中文交付物路径存在且允许', stRes);
  check(st['~/Documents/run.sh']?.exists && st['~/Documents/run.sh']?.executable, 'statLocalPaths：.sh 脚本识别为可执行（只定位不运行）', stRes);
  check(
    !st['~/.ssh/id_rsa']?.exists && !st['~/.env']?.exists && !st['~/Documents/link-secret.txt']?.exists && !st['/etc/passwd']?.exists && !st['~/Documents/not-found.html']?.exists,
    'statLocalPaths：敏感凭证、symlink 逃逸、系统目录、不存在路径均被隐藏拒绝',
    stRes,
  );
  const s1 = await M.js(`errandDesktop.openLocalPath('~/.ssh/id_rsa').then(() => 'ok', (e) => e.message)`);
  check(/密钥\/敏感凭证/.test(s1), 'openLocalPath：~/.ssh/id_rsa 被主进程拦截', s1);
  const s2 = await M.js(`errandDesktop.openLocalPath('~/Documents/link-secret.txt').then(() => 'ok', (e) => e.message)`);
  check(/密钥\/敏感凭证/.test(s2), 'openLocalPath：指向密钥的符号链接被 realpath 拦截', s2);
  const s3 = await M.js(`errandDesktop.openLocalPath('/etc/passwd').then(() => 'ok', (e) => e.message)`);
  check(/系统目录/.test(s3), 'openLocalPath：系统敏感目录被拦截', s3);
  const s4 = await M.js(`errandDesktop.openLocalPath('~/Documents/not-found.html').then(() => 'ok', (e) => e.message)`);
  check(/没有这个文件/.test(s4), 'openLocalPath：不存在路径报友好提示', s4);
  const s5 = await M.js(`errandDesktop.openLocalPath(${JSON.stringify(path.join(proj, 'src', 'app.ts'))}).then(() => 'ok', (e) => e.message)`);
  check(/仅支持打开用户目录下/.test(s5), 'openLocalPath：用户主目录外路径被拦截', s5);

  // 前端真实渲染 + 自动批量扫描升级
  const domState = await M.js(`(async () => {
    const box = document.createElement('div');
    box.className = 'md';
    box.innerHTML = markdown('演示稿在 ~/Documents/demo-docs/2026-项目演示稿.html，目录 ~/Documents/demo-docs，密钥 \`~/.ssh/id_rsa\`，缺失 ~/Documents/not-found.html');
    document.body.appendChild(box);
    await window.AwenLocalPath.scan(box);
    const out = {
      ready: [...box.querySelectorAll('.lp-ref.lp-ready')].map((x) => x.dataset.path),
      reveals: [...box.querySelectorAll('.lp-reveal')].map((x) => x.dataset.lpReveal),
      absentAction: [...box.querySelectorAll('[data-lp-state="absent"]')].map((x) => x.getAttribute('data-action')),
    };
    box.remove();
    return JSON.stringify(out);
  })()`);
  const ds = JSON.parse(domState || '{}');
  check(
    ds.ready?.includes('~/Documents/demo-docs/2026-项目演示稿.html') &&
      ds.ready?.includes('~/Documents/demo-docs') &&
      ds.reveals?.length === 2 &&
      ds.absentAction?.length === 2 &&
      ds.absentAction.every((x) => x === null),
    '前端真实链路：存在的本机路径升级为可点芯片+访达按钮，敏感与不存在路径退回纯文本',
    domState,
  );

  // 用编辑器打开
  const file = path.join(proj, 'src', 'app.ts');
  await M.js(`errandDesktop.openInEditor(${JSON.stringify(file)}, { line: 7 })`);
  for (let i = 0; i < 30 && !fs.existsSync(editorLog); i++) await sleep(100);
  const args = fs.existsSync(editorLog) ? fs.readFileSync(editorLog, 'utf8').trim().split('\n') : [];
  check(args[0] === '-g' && args[1] === `${file}:7`, '用编辑器打开：真的起了编辑器，参数 -g 文件:7', JSON.stringify(args));
  const e1 = await M.js(`errandDesktop.openInEditor(${JSON.stringify(proj)}, {}).then(() => 'ok', (e) => e.message)`);
  check(/普通文件/.test(e1), '目录不能用编辑器打开（防止把 .app 之类直接运行）', e1);
  const e2 = await M.js(`errandDesktop.revealInFinder(${JSON.stringify(path.join(proj, 'nope.ts'))}).then(() => 'ok', (e) => e.message)`);
  check(/没有这个文件/.test(e2), '在 Finder 中显示：不存在的路径被拒绝并说明原因', e2);
  const e3 = await M.js(`errandDesktop.openInEditor('src/app.ts', {}).then(() => 'ok', (e) => e.message)`);
  check(/绝对路径/.test(e3), '相对路径被拒绝', e3);

  // 同源 PDF：三种打开方式都不覆盖主窗口
  const pdfUrl = `${B}/api/file?project=${encodeURIComponent('mac/orders')}&path=spec.pdf&token=${encodeURIComponent(login.token)}`;
  const home = await M.js('location.href');
  const n0 = (await previews()).length;
  await M.js(`window.open(${JSON.stringify(pdfUrl)}, '_blank'); 1`);
  await sleep(1500);
  check((await M.js('location.href')) === home, 'window.open 同源 PDF：主窗口没被换掉');
  check((await previews()).length === n0 + 1, '开出了单独的预览窗口', JSON.stringify((await targets()).map((t) => t.url)));
  await M.js(`(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(pdfUrl)}; a.target = '_blank'; a.textContent = 'spec.pdf'; document.body.appendChild(a); a.click(); a.remove(); return 1; })()`);
  await sleep(1500);
  check((await M.js('location.href')) === home && (await previews()).length === n0 + 2, 'target=_blank 链接：主窗口不动，开预览窗口');
  await M.js(`location.href = ${JSON.stringify(pdfUrl)}; 1`);
  await sleep(1500);
  check((await M.js('location.href')) === home && (await previews()).length === n0 + 3, '直接跳转到同源文件地址：被拦下，开预览窗口');
  const pv = (await previews())[0];
  const P = await cdpOf(pv);
  check((await P.js('typeof window.errandDesktop')) === 'undefined', '预览窗口里没有桌面桥（拿不到本机接口）');
  P.ws.close();
  // 界面本身的地址照旧在主窗口
  await M.js(`location.hash = '#/settings'; 1`);
  await sleep(500);
  check(/#\/settings$/.test(await M.js('location.href')), 'Awen 自己的页面跳转不受影响');
  M.ws.close();
} catch (err) {
  bad++; console.log('✘ 异常', err.stack, '\n', alog.slice(-1500), rlog.slice(-800));
}
console.log(`${ok} 通过，${bad} 失败`);
try { app.kill('SIGKILL'); } catch {}
try { process.kill(-relay.pid, 'SIGKILL'); } catch {}
agent.close();
setTimeout(() => process.exit(bad ? 1 : 0), 300);
