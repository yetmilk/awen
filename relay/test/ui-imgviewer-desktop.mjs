// 真浏览器测试：桌面端聊天图片不双弹预览 + macOS 全屏看图器及其他浮层 -webkit-app-region: no-drag
// 用法（仓库根目录）：relay/node_modules/.bin/tsx relay/test/ui-imgviewer-desktop.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () =>
  new Promise((r) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-imgviewer-desk-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  AUTO_UPDATE_AGENTS: '0',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: RELAY,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: process.platform === 'win32',
});
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0;
let bad = 0;
const check = (cond, name, extra) => {
  if (cond) {
    ok++;
    console.log('✔', name);
  } else {
    bad++;
    console.log('✘', name, extra ?? '');
  }
};
for (let i = 0; i < 150; i++) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/version`);
    break;
  } catch {
    await sleep(200);
  }
}

const login = await (
  await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })
).json();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-iv-'));
const chrome = spawn(
  C,
  ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'],
  { stdio: 'ignore' },
);
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json();
    wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl;
  } catch {}
  await sleep(200);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
  }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
};
const cmd = (method, params = {}) =>
  new Promise((r) => {
    const id = ++cid;
    pend.set(id, r);
    cdp.send(JSON.stringify({ id, method, params }));
  });
const ev = async (expr) => {
  const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
  if (r?.exceptionDetails) errs.push(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r?.result?.value;
};
const until = async (expr, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ev(expr)) return true;
    await sleep(80);
  }
  return false;
};

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.reload(); 1`);
  check(await until(`!!window.awenImageViewer && !!window.AwenMdView && !!document.querySelector('#view')`, 8000), '页面加载完成');

  // 模拟 macOS 桌面壳环境（含 desktop-app/src/main.js 的 MAC_DRAG_CSS 和 openPreviewUrl）
  await ev(`(() => {
    window.__previews = [];
    window.errandDesktop = {
      isDesktopApp: true,
      platform: 'darwin',
      openPreviewUrl: async (url, title) => { window.__previews.push({ url, title }); },
    };
    const st = document.createElement('style');
    st.textContent = \`
      html::before { content: ""; position: fixed; top: 0; left: 0; right: 0; height: 10px; -webkit-app-region: drag; z-index: 2147483647; }
      .bar { -webkit-app-region: drag; }
      .bar button, .bar a { -webkit-app-region: no-drag; }
    \`;
    document.head.appendChild(st);
    const box = document.createElement('div');
    box.id = 'test-iv-box';
    box.innerHTML = \`
      <a class="media" href="/icon-192.png" target="_blank"><img id="t-att-img" class="att-img" src="/icon-192.png" alt=""></a>
      <figure class="media">
        <a href="/icon-192.png" target="_blank"><img id="t-fig-img" src="/icon-192.png" alt=""></a>
        <figcaption><a id="t-cap-link" href="/icon-192.png" target="_blank">查看原图</a></figcaption>
      </figure>
      <figure class="media dl-item" data-ready="1">
        <a class="dl-open" href="/icon-192.png" target="_blank"><img id="t-dl-img" src="/icon-192.png" alt=""></a>
      </figure>
      <a id="t-pdf-link" href="/api/file?path=docs%2Fspec.pdf" target="_blank">spec.pdf</a>
    \`;
    document.body.appendChild(box);
    return 1;
  })()`);

  // 1a. 聊天附件图 a.media > img.att-img
  await ev(`window.__previews.length = 0; document.querySelector('#t-att-img').click(); 1`);
  check(await until(`window.awenImageViewer.isOpen()`), '桌面端：点聊天附件图打开站内全屏看图器');
  await sleep(100);
  check((await ev(`window.__previews.length`)) === 0, '桌面端：点聊天附件图不触发独立预览小窗');

  // 2a. 检查看图器 -webkit-app-region: no-drag 与右上角关闭按钮
  const ivRegions = await ev(`(() => {
    const get = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region').trim();
    };
    return { iv: get('.iv'), bar: get('.iv-bar'), close: get('.iv-close'), save: get('.iv-save') };
  })()`);
  check(
    ivRegions && Object.values(ivRegions).every((v) => v === 'no-drag'),
    '全屏看图器 .iv / .iv-bar / .iv-close / .iv-save 均为 no-drag',
    JSON.stringify(ivRegions),
  );
  await ev(`document.querySelector('.iv-close').click(); 1`);
  check(await until(`!window.awenImageViewer.isOpen()`), '点击右上角 × 可正常关闭看图器');

  // 1b. figure.media a > img
  await ev(`window.__previews.length = 0; document.querySelector('#t-fig-img').click(); 1`);
  check(await until(`window.awenImageViewer.isOpen()`), '桌面端：点 .media a > img 打开站内看图器');
  check((await ev(`window.__previews.length`)) === 0, '桌面端：点 .media a > img 不触发独立预览小窗');
  await ev(`window.awenImageViewer.close(); 1`);
  await until(`!window.awenImageViewer.isOpen()`);

  // 1c. 交付物图 .dl-item a.dl-open > img
  await ev(`window.__previews.length = 0; document.querySelector('#t-dl-img').click(); 1`);
  check(await until(`window.awenImageViewer.isOpen()`), '桌面端：点交付物图片打开站内看图器');
  check((await ev(`window.__previews.length`)) === 0, '桌面端：点交付物图片不触发独立预览小窗');
  await ev(`window.awenImageViewer.close(); 1`);
  await until(`!window.awenImageViewer.isOpen()`);

  // 1d. 独立原图文字链接 & PDF 链接仍走桌面预览窗口
  await ev(`window.__previews.length = 0; document.querySelector('#t-cap-link').click(); 1`);
  check(await until(`window.__previews.length === 1 && /icon-192\\.png/.test(window.__previews[0].url)`), '桌面端：非图片元素点击的同源原图文字链接仍走预览窗口');
  check(!(await ev(`window.awenImageViewer.isOpen()`)), '同源原图文字链接未误开站内看图器');

  await ev(`window.__previews.length = 0; document.querySelector('#t-pdf-link').click(); 1`);
  check(await until(`window.__previews.length === 1 && /spec\\.pdf/.test(window.__previews[0].url)`), '桌面端：同源 PDF 链接仍走预览窗口');

  // 2b. 其他全屏浮层 / 弹层 no-drag 核对
  await ev(`window.AwenMdView.openModal({ title: '测试', path: 'test.md', text: '# Hi' }); 1`);
  check(await until(`!!document.querySelector('.mdv-overlay')`), 'mdview 弹层打开');
  const mdvRegions = await ev(`(() => {
    const get = (sel) => { const el = document.querySelector(sel); return el ? (getComputedStyle(el).webkitAppRegion || getComputedStyle(el).getPropertyValue('-webkit-app-region').trim()) : null; };
    return { overlay: get('.mdv-overlay'), close: get('.mdv-close') };
  })()`);
  check(mdvRegions.overlay === 'no-drag' && mdvRegions.close === 'no-drag', 'mdview 弹层及关闭按钮为 no-drag', JSON.stringify(mdvRegions));
  await ev(`document.querySelector('.mdv-close').click(); 1`);
  check(await until(`!document.querySelector('.mdv-overlay')`), 'mdview 弹层可正常关闭');

  const otherRegions = await ev(`(() => {
    const specs = [
      ['dialog', 'dialog'],
      ['.rn-mask', 'div', 'rn-mask'],
      ['.peer-mask', 'div', 'peer-mask'],
      ['.td-mask.on', 'div', 'td-mask on'],
      ['.td-layer.on', 'div', 'td-layer on'],
      ['.qf-drawer', 'div', 'qf-drawer'],
      ['#ib-sheet', 'div', '', 'ib-sheet'],
      ['.vc-call', 'div', 'vc-call'],
      ['.ad-viewer', 'div', 'ad-viewer'],
    ];
    const res = {};
    for (const [label, tag, cls, id] of specs) {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (id) el.id = id;
      document.body.appendChild(el);
      const cs = getComputedStyle(el);
      res[label] = cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region').trim();
      el.remove();
    }
    return res;
  })()`);
  check(
    Object.values(otherRegions).every((v) => v === 'no-drag'),
    '其他全屏浮层/弹层（dialog / rn / peer / td / qf / ib-sheet / vc-call / ad-viewer）均为 no-drag',
    JSON.stringify(otherRegions),
  );

  check(errs.length === 0, '全程没有 JS 报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 出错', err?.stack ?? err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  if (bad) console.log(log.slice(-1500));
  try {
    cdp.close();
  } catch {}
  chrome.kill();
  relay.kill();
  try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(bad ? 1 : 0), 200);
}
