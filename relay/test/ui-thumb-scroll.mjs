// 隔离 relay + 真浏览器。cd relay && node --import tsx test/ui-thumb-scroll.mjs
// 可用 TEST_DRAFT 指向本地原稿，默认使用最小复现。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const RELAY = path.resolve(import.meta.dirname, '..');
const { chromium } = createRequire(path.join(RELAY, 'package.json'))('playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-session-turn-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const base = `http://127.0.0.1:${port}`;
let relay, browser, bad = 0;
const start = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: 'ignore', env: { ...clean, HOME: data, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0' } });
  for (let i = 0; i < 100; i++) { try { await fetch(`${base}/api/version`); return; } catch { await sleep(150); } }
};
const stop = () => new Promise((r) => { relay.once('exit', r); relay.kill(); });
const check = (c, name, extra = '') => { if (!c) bad++; console.log(c ? '✔' : '✘', name, c ? '' : extra); };
try {
  await start(); await stop();
  const acc = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts[0].id, now = Date.now();
  const events = [];
  const add = e => events.push({ seq: events.length + 1, ts: now - 1000 + events.length, ...e });
  add({ kind: 'user', text: '交互稿' });
  add({ kind: 'deliver', items: [{ kind: 'html', id: 'demoart', version: 1, title: '演练' }] });
  for (let i = 0; i < 55; i++) add({ kind: 'user', text: '后续消息' + i });
  fs.mkdirSync(path.join(data, 'events'), { recursive: true });
  fs.writeFileSync(path.join(data, 'events/demo.jsonl'), events.map(e => JSON.stringify(e) + '\n').join(''));
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify([{ id: 'demo', accountId: acc, title: '预览图', machineId: 'test', projectId: 'test', state: 'idle', createdAt: now, updatedAt: now, readAt: now - 2000, finishedAt: now, lastSeq: events.length, preview: '' }]));
  await start();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const page = await browser.newPage({ viewport: { width: Number(process.env.TEST_WIDTH || 390), height: 844 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => check(false, e.message));
  await page.addInitScript(t => { if (window === top) localStorage.setItem('rc_token', t); }, token);
  // 缩略图延迟加载时，稿子初始化可能会滚动到当前页按钮。
  const { withBridge } = await import('../src/artifacts.ts');
  const draft = process.env.TEST_DRAFT ? fs.readFileSync(process.env.TEST_DRAFT) : Buffer.from(
    '<!doctype html><head></head><body><button>1</button><script>document.querySelector("button").scrollIntoView({behavior:"smooth",block:"nearest",inline:"center"})</script></body>');
  await page.route('**/api/artifacts/demoart', r => r.fulfill({ json: { artifact: { title: '演练', versions: [{ v: 1, url: '/api/artifact/demoart/1?s=test' }] } } }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/artifact/demoart/**', async r => {
    await gate;
    await r.fulfill({ contentType: 'text/html; charset=utf-8', body: withBridge(draft) });
  });
  await page.goto(base + '/#/s/demo');
  const thumb = page.locator('.ad-thumb iframe');
  await thumb.waitFor({ state: 'attached' });
  await sleep(1300);
  const pos = await thumb.evaluate(f => {
    const tl = f.closest('#timeline');
    tl.scrollTop += f.getBoundingClientRect().top - tl.getBoundingClientRect().top + 1100;
    return tl.scrollTop;
  });
  await sleep(150);
  release();
  await page.frameLocator('.ad-thumb iframe').locator('button').first().waitFor({ state: 'attached' });
  await sleep(1200);
  const after = await page.locator('#timeline').evaluate(t => t.scrollTop);
  console.log({ pos, after });
  check(Math.abs(pos - after) <= 1, '交互稿缩略图初始化不能把阅读位置带到更早的消息', [pos, after]);
  await page.locator('.ad-card-open').click();
  await page.frameLocator('.ad-viewer iframe').locator('button').first().waitFor({ state: 'attached' });
  check(await page.frameLocator('.ad-viewer iframe').locator('body').evaluate(() => !!window.__awenGuard && /native code/.test(Element.prototype.scrollIntoView.toString())), '打开完整交互稿正常');
} catch (e) { bad++; console.log('✘', e.message); } finally {
  await browser?.close().catch(() => {});
  await stop().catch(() => {});
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
