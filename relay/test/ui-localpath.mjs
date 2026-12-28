// 真浏览器 UI 验证：桌面端聊天消息本机路径渲染（可点芯片 + 访达/资源管理器小按钮、点击打开/定位、敏感与缺失路径退回纯文本）与手机端/纯网页端保持原样。
// 用法（仓库根目录）：relay/node_modules/.bin/tsx relay/test/ui-localpath.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-localpath-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50',
  SUPERVISOR_AWAY_MS: '0',
  AUTO_UPDATE_AGENTS: '0',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假电脑端：响应 Awen 聊天消息
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
let posted = false;
let supRound = null;
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') return;
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') {
    supRound = m.roundId;
    const text = [
      '文件都整理好了：',
      '',
      '- 演示稿：/Users/demo/Documents/demo-docs/2026-项目演示稿.html',
      '- 目录：~/Documents/demo-docs',
      '- 设定文档：`/Users/demo/.errand/wt/demo/_deliverables/示例角色设定.md`',
      '- 脚本（只定位不运行）：`~/Documents/deploy.sh`',
      '- 不存在的文件：~/Documents/已删除的草稿.md',
      '- 敏感密钥（应拦截保持纯文本）：`~/.ssh/id_rsa`',
    ].join('\n');
    agent.send(JSON.stringify({ t: 'sup_call', reqId: 'c1', roundId: m.roundId, tool: 'post_message', args: { text } }));
  } else if (m.t === 'sup_reply' && m.reqId === 'c1') {
    posted = true;
    agent.send(JSON.stringify({ t: 'sup_done', roundId: supRound, ok: true, text: '' }));
  } else if (m.reqId) {
    agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  }
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例Mac' }, projects: [], running: [], features: ['secretary', 'supervisor', 'files'] }));
await sleep(300);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'sup_send', text: '把刚才的演示稿和目录路径发我' }));
for (let i = 0; i < 80 && !posted; i++) await sleep(100);
await sleep(300);

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const cport = await freePort();
const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-chrome-'));
const chrome = spawn(CHROME, [`--remote-debugging-port=${cport}`, `--user-data-dir=${cdir}`, '--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
let page;
for (let i = 0; i < 100 && !page; i++) {
  try { page = (await (await fetch(`http://127.0.0.1:${cport}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
  if (!page) await sleep(150);
}
const cdp = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; return r?.exceptionDetails ? { __err: r.exceptionDetails.exception?.description } : r?.result?.value; };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  // ===== 1. 桌面 App 环境（在页面加载前注入模拟 window.errandDesktop） =====
  const mockDesktopScript = `
    window.__lpCalls = [];
    window.errandDesktop = {
      isDesktopApp: true,
      platform: 'darwin',
      statLocalPaths: async (paths) => {
        const out = {};
        for (const p of paths) {
          if (p.includes('2026-项目演示稿.html') || p.includes('示例角色设定.md')) out[p] = { exists: true, allowed: true, isDir: false, executable: false };
          else if (p === '~/Documents/demo-docs') out[p] = { exists: true, allowed: true, isDir: true, executable: false };
          else if (p === '~/Documents/deploy.sh') out[p] = { exists: true, allowed: true, isDir: false, executable: true };
          else out[p] = { exists: false, allowed: false, isDir: false, executable: false };
        }
        return out;
      },
      openLocalPath: async (p) => {
        window.__lpCalls.push(['open', p]);
        if (p === '~/Documents/deploy.sh') return { ok: true, action: 'revealed', reason: 'executable', path: p };
        return { ok: true, action: 'opened', path: p };
      },
      revealInFinder: async (p, opts) => {
        window.__lpCalls.push(['reveal', p, opts]);
        return true;
      },
    };
  `;
  const { result: scriptId } = await cmd('Page.addScriptToEvaluateOnNewDocument', { source: mockDesktopScript });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('#sup-chat .lp-ref.lp-ready').length === 4`, 8000), '桌面端：4 个存在的本机路径升级为可点芯片', await ev(`document.querySelectorAll('#sup-chat .lp-ref.lp-ready').length`));
  check((await ev(`document.querySelectorAll('#sup-chat .lp-reveal').length`)) === 4, '桌面端：4 个路径均附带访达定位小按钮');
  check(await ev(`(() => {
    const abs = [...document.querySelectorAll('#sup-chat [data-lp-state="absent"]')];
    return abs.length === 2 && abs.every((x) => !x.classList.contains('lp-ready') && !x.hasAttribute('data-action'));
  })()`), '桌面端：不存在文件与敏感密钥退回纯文本');

  // 点击路径打开 + 点击访达小按钮 + 点击脚本弹安全提示
  await ev(`document.querySelector('#sup-chat .lp-ref.lp-ready[data-path*="2026-项目演示稿.html"]').click(); 1`);
  await ev(`document.querySelector('#sup-chat .lp-reveal[data-lp-reveal="~/Documents/demo-docs"]').click(); 1`);
  await ev(`document.querySelector('#sup-chat .lp-ref.lp-ready[data-path="~/Documents/deploy.sh"]').click(); 1`);
  await sleep(300);
  const log = await ev(`JSON.stringify(window.__lpCalls)`);
  check(log.includes('2026-项目演示稿.html') && log.includes('["reveal","~/Documents/demo-docs",{"homeOnly":true}]') && log.includes('["open","~/Documents/deploy.sh"]'), '桌面端：点击打开与点击访达定位均命中正确 IPC', log);
  check(await until(`/安全起见.*访达.*未直接运行/.test(document.body.innerText)`, 3000), '桌面端：点击可执行脚本给出不直接运行的轻量提示');
  await shot('out/localpath-desk.png');

  // ===== 2. 手机端 / 纯网页端（移除注入的 desktop mock 并真正刷新页面） =====
  await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId.identifier });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.reload', { ignoreCache: true });
  await sleep(500);
  await until(`/2026-项目演示稿/.test(document.querySelector('#sup-chat')?.innerText || '')`, 8000);
  await sleep(400);
  check((await ev(`!window.errandDesktop && document.querySelectorAll('#sup-chat .lp-ref, #sup-chat .lp-reveal').length === 0`)), '手机端/纯网页端：不渲染本机路径芯片与访达按钮，保持原样');
  await shot('out/localpath-phone.png');

  check(errs.length === 0, '全程无 JS 报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.stack);
}
console.log(`${ok} 通过，${bad} 失败`);
try { chrome.kill('SIGKILL'); } catch {}
try { relay.kill('SIGKILL'); } catch {}
ws.close();
agent.close();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(cdir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
