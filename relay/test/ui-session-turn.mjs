// 真浏览器 + 隔离 relay，模拟预览图陆续加载。node relay/test/ui-session-turn.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const RELAY = path.resolve(process.argv[2] ?? 'relay');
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
  const preview = id => add({ kind: 'deliver', items: [{ kind: 'image', id, name: id + '.png' }] });
  for (let i = 0; i < 40; i++) {
    add({ kind: 'user', text: '旧消息' + i });
    preview('old' + i);
  }
  add({ kind: 'user', source: 'supervisor', text: '> 〔用户在回复这条（#3，用户）〕\n> 旧消息1\n\n最新一轮' });
  for (let i = 0; i < 80; i++) add({ kind: 'context', percent: 5 });
  for (let i = 0; i < 8; i++) preview('new' + i);
  add({ kind: 'text', text: '本轮结束' });
  fs.mkdirSync(path.join(data, 'events'), { recursive: true });
  fs.writeFileSync(path.join(data, 'events/demo.jsonl'), events.map(e => JSON.stringify(e) + '\n').join(''));
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify([{ id: 'demo', accountId: acc, title: '预览图', machineId: 'test', projectId: 'test', state: 'idle', createdAt: now, updatedAt: now, readAt: now - 2000, finishedAt: now, lastSeq: events.length, preview: '' }]));
  await start();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => check(false, e.message));
  await page.addInitScript(t => localStorage.setItem('rc_token', t), token);
  await page.route('**/api/media/sign', r => r.fulfill({ json: { urls: Object.fromEntries(r.request().postDataJSON().ids.map(id => [id, { file: base + '/test-img/' + id }])) } }));
  await page.route('**/test-img/*', async r => {
    await sleep(200 + Number(r.request().url().slice(-1)) * 70);
    await r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500"><rect width="600" height="500" fill="blue"/></svg>' });
  });
  const open = async (cached = false) => {
    await page.goto(base + '/#/s/demo');
    await page.waitForSelector('#timeline [data-seq="81"]', { state: 'attached' });
    check(await page.locator('#timeline .dl-img').count() > 8 && await page.locator('#timeline .load-earlier').count() === (cached ? 0 : 1), '默认可直接上翻多轮，有更早历史入口');
    const gap = await page.evaluate(async () => {
      const tl = document.querySelector('#timeline');
      let max = 0;
      for (const t = performance.now(); performance.now() - t < 1200;) {
        await new Promise(requestAnimationFrame);
        max = Math.max(max, tl.scrollHeight - tl.clientHeight - tl.scrollTop);
      }
      return max;
    });
    check(gap <= 1, '图片陆续加载时逐帧贴底', gap);
    check(await page.evaluate(() => [...document.querySelectorAll('#timeline img.dl-img')].every(i => i.naturalWidth)), '预览图加载成功');
  };
  await open();
  check(await page.locator('.tr-newline').count() === 1, '未读分隔线');
  await page.locator('#timeline').evaluate(t => t.scrollTop = 0);
  await sleep(150);
  const y = () => page.locator('#timeline [data-seq="81"]').evaluate(e => e.getBoundingClientRect().top);
  const before = await y();
  await page.click('.load-earlier');
  await page.waitForSelector('#timeline [data-seq="3"]');
  await sleep(1300);
  check(Math.abs(await y() - before) <= 1, '历史图加载后原消息位置不变', [before, await y()]);
  await page.goto(base + '/#/');
  await page.waitForSelector('.session-timeline', { state: 'detached' });
  await open(true);
  // 上翻后，屏幕上方的预览才撑开，当前读到的文字不应移走。
  await page.locator('#timeline [data-seq="81"]').evaluate(el => {
    el.scrollIntoView({ block: 'center' });
    // 图片完成回调早于浏览器派发这次上翻的 scroll 事件。
    el.closest('#timeline').querySelector('.dl-img').dispatchEvent(new Event('load'));
  });
  await sleep(150);
  check(await y() > 0 && await y() < 800, '上翻与图片加载同一帧，不被拉回底部');
  const reading = await y();
  await page.evaluate(() => {
    for (const img of [...document.querySelectorAll('#timeline .dl-img')].slice(0, 5)) img.style.height = '90px';
  });
  await sleep(200);
  check(Math.abs(await y() - reading) <= 1, '阅读中上方预览变高或缩小，文字位置不变', [reading, await y()]);
  await page.evaluate(() => {
    for (const img of document.querySelectorAll('#timeline .dl-img')) img.style.removeProperty('height');
  });
  await sleep(200);
  check(Math.abs(await y() - reading) <= 1, '预览恢复高度时仍留在原文', [reading, await y()]);
  await page.click('#timeline .qref');
  await page.waitForSelector('#timeline [data-seq="3"].q-flash');
  await sleep(1100);
  const box = await page.locator('#timeline [data-seq="3"]').boundingBox();
  check(box.y > 0 && box.y < 800, '引用定位到旧消息', box);
} catch (e) { bad++; console.log('✘', e.message); } finally {
  await browser?.close().catch(() => {});
  await stop().catch(() => {});
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
