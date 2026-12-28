// 真浏览器：聊天里点引用，原话在两千多条以前、还没加载，也能一次跳到并闪一下（relay/public/quote.js loadBack）。
// 用法（仓库根目录）：node relay/test/ui-quotejump.mjs relay（CHROME=Chrome 路径）。只用临时数据目录和空闲端口，不连电脑。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-quotejump-'));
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
  const acc = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts[0].id, now = Date.now(), N = 2400;
  const ev = [];
  for (let i = 1; i < N; i++) ev.push(i % 2 ? { kind: 'user', seq: i, ts: now - (N - i) * 60_000, text: `示例消息 ${i}` } : { kind: 'sup_msg', seq: i, ts: now - (N - i) * 60_000, text: `示例回复 ${i}` });
  ev.push({ kind: 'sup_msg', seq: N, ts: now, text: '官网改版做完了', replyTo: { seq: 5, role: 'user', text: '示例消息 5', ts: ev[4].ts } });
  fs.mkdirSync(path.join(data, 'events'), { recursive: true });
  fs.writeFileSync(path.join(data, 'events/sup.jsonl'), ev.map((e) => JSON.stringify(e) + '\n').join(''));
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify([{ id: 'sup', accountId: acc, type: 'supervisor', title: 'Awen', machineId: '', projectId: '', status: 'idle', createdAt: now, updatedAt: now, lastSeq: N, preview: '' }]));
  await start();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  for (const [name, viewport] of [['手机', { width: 390, height: 844 }], ['电脑', { width: 1280, height: 800 }]]) {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript((t) => localStorage.setItem('rc_token', t), token);
    const page = await ctx.newPage(), errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`${base}/#/`);
    await page.locator(`#timeline [data-seq="${N}"] .qref`).waitFor({ timeout: 15_000 });
    check(!(await page.locator('#timeline [data-seq="5"]').count()), `${name}：原话一开始没加载`);
    const t0 = Date.now();
    await page.evaluate((n) => document.querySelector(`#timeline [data-seq="${n}"] .qref`).click(), N);
    const hit = await page.waitForFunction(() => { const r = document.querySelector('#timeline [data-seq="5"]')?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; }, null, { timeout: 25_000 }).then(() => true, () => false);
    check(hit, `${name}：跳到了 2400 条以前的原话（${Date.now() - t0}ms）`, await page.evaluate(() => document.querySelector('.toast')?.textContent ?? ''));
    await sleep(1200);
    check(await page.evaluate(() => { const r = document.querySelector('#timeline [data-seq="5"]')?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; }), `${name}：停在那里，没被拉回底部`);
    check(await page.evaluate(() => { const s = [...document.querySelectorAll('#timeline > [data-seq]')].map((x) => +x.dataset.seq); return new Set(s).size === s.length; }), `${name}：没有重复的消息`);
    check(!errs.length, `${name}：页面没报错`, errs.join('；'));
    await ctx.close();
  }
} catch (e) { bad++; console.log('✘', e.message); } finally {
  await browser?.close().catch(() => {});
  await stop().catch(() => {});
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
