// 真浏览器检查（本机 Chrome 无头，手机 390 宽 + 电脑 1280 宽）：「设置 → 电脑 → 某台电脑」最下面“断开这台电脑”（relay/public/unbind.js）。
// 点取消不动；确认后电脑从列表里没了、弹出 6 位数；离线 / 旧版电脑也能断，说明怎么接到别的账号。电脑端是假的，数据在临时目录。
// 用法（仓库根目录）：node relay/test/ui-unbind.mjs；截图在 out/unbind-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'out');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : x ?? ''); };
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-unbind-'));
const B = `http://127.0.0.1:${port}`;
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: 'ignore', env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', PUBLIC_URL: '' } });
for (let i = 0; i < 150; i++) { try { await fetch(`${B}/api/version`); break; } catch { await sleep(200); } }
const token = (await (await fetch(`${B}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json()).token;

async function agent(id, name, features) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId) ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'site', name: '官网改版', path: '/x', isGit: true }], running: [], features: ['worktree', 'files', 'supervisor', 'secretary', ...features], managed: 'launchd' }));
  await sleep(200);
  return ws;
}
const browser = await chromium.launch({ executablePath: process.env.CHROME || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), channel: process.platform === 'win32' ? 'chrome' : undefined });
try {
  for (const [kind, viewport] of [['phone', { width: 390, height: 844 }], ['desk', { width: 1280, height: 800 }]]) {
    await agent(`mac-${kind}`, '办公笔记本', ['unbind']);
    await agent(`old-${kind}`, '旧台式机', []);
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'zh-CN', isMobile: kind === 'phone', hasTouch: kind === 'phone', serviceWorkers: 'block' });
    await ctx.addInitScript((t) => localStorage.setItem('rc_token', t), token);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${B}/#/settings/m/mac-${kind}`);
    const row = page.locator('[data-action="machine-unbind"]');
    await row.waitFor({ timeout: 15_000 });
    await row.scrollIntoViewIfNeeded();
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, `unbind-${kind}-1-page.png`) });
    check(await row.count() === 1 && /断开这台电脑/.test(await row.innerText()), `${kind}：电脑页最下面有“断开这台电脑”`);
    check(!/工人|解除配对/.test(await page.locator('main').innerText()), `${kind}：没有旧说法`);
    await row.click();
    await sleep(600);
    await page.screenshot({ path: path.join(OUT, `unbind-${kind}-2-confirm.png`) });
    await page.locator('dialog.sheet .cancel').click();
    await sleep(500);
    check(await page.evaluate((id) => S.machines.some((m) => m.id === id), `mac-${kind}`), `${kind}：点取消什么都没动`);
    await row.click();
    await sleep(600);
    await page.locator('dialog.sheet .sheet-item.danger').click();
    await page.locator('.ub-code').waitFor({ timeout: 10_000 });
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, `unbind-${kind}-3-done.png`) });
    check(/^\d{3} \d{3}$/.test(await page.locator('.ub-code').innerText()), `${kind}：断开后给 6 位数`);
    check(!(await page.evaluate((id) => S.machines.some((m) => m.id === id), `mac-${kind}`)) && page.url().endsWith('#/settings/pcs'), `${kind}：电脑从列表里没了，回到电脑列表`, page.url());
    await page.locator('.ub-done + .cancel').click();
    await page.evaluate((id) => { location.hash = `#/settings/m/${id}`; }, `old-${kind}`);
    await sleep(800);
    await row.click();
    await sleep(600);
    await page.locator('dialog.sheet .sheet-item.danger').click();
    await page.locator('.ub-done').waitFor({ timeout: 10_000 });
    check(!(await page.locator('.ub-code').count()) && /点「接上这台电脑」/.test(await page.locator('.ub-done').innerText()), `${kind}：旧版电脑端也能断，说明怎么接到别的账号`);
    check(!errors.length, `${kind}：没有脚本报错`, errors.join('\n'));
    await ctx.close();
  }
} catch (err) { bad++; console.log('✘', err.message); }
await browser.close();
relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
