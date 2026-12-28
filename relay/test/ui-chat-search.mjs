// 隔离 relay + 真浏览器。cd relay && node --import tsx test/ui-chat-search.mjs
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
  const sessions = [];
  fs.mkdirSync(path.join(data, 'events'), { recursive: true });
  for (const id of ['chatdemo', 'demo']) {
    const events = Array.from({length: 520}, (_, i) => ({
      seq: i + 1, ts: now - 100000 + i, kind: id === 'chatdemo' && i % 2 ? 'sup_msg' : 'user',
      text: i === 37 ? '前文'.repeat(410) + 'DemoApp 回到底部 <b>原文</b>' : 'Awen 消息 ' + i,
    }));
    fs.writeFileSync(path.join(data, 'events', id+'.jsonl'), events.map(e => JSON.stringify(e) + '\n').join(''));
    sessions.push({ id, accountId: acc, title: id, machineId: 'test', projectId: 'test', state: 'idle', createdAt: now, updatedAt: now, readAt: now, lastSeq: events.length, preview: '',
      ...(id === 'chatdemo' ? { type:'supervisor', supervisor:{} } : {}) });
  }
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify(sessions));
  await start();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  for (const width of [390, 1280]) {
    console.log(width);
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => check(false, e.message));
    await page.addInitScript(t => { if (window === top) localStorage.setItem('rc_token', t); }, token);
    for (const url of ['/#/s/demo', '/#/']) {
      await page.goto(base + url);
      await page.locator('#timeline .msg').last().waitFor();
      await sleep(300);
      const tl = page.locator('#timeline');
      const btn = page.locator('#to-bottom');
      await tl.evaluate(t => t.scrollTop -= 800);
      await btn.waitFor();
      check(await btn.evaluate(b => {
        const r = b.getBoundingClientRect(), area = b.parentElement.getBoundingClientRect();
        return !b.innerText && !b.hasAttribute('data-unread') && area.right - r.right <= 16 &&
          r.top >= b.previousElementSibling.getBoundingClientRect().bottom && r.bottom <= area.bottom;
      }), url+' 上翻显示右下角箭头，不遮挡消息');
      check(!await page.locator('.sup-newpill').count(), '没有悬浮未读胶囊');
      // 补充模拟实时推送，其他历史和搜索请求走本地服务。
      await page.evaluate(chat => addEvents(chat ? 'chatdemo' : 'demo', [{
        seq: 521, ts: Date.now(), kind: chat ? 'sup_msg' : 'user', text: '实时消息'
      }]), url === '/#/');
      check(await btn.evaluate(b => b.hasAttribute('data-unread') && getComputedStyle(b, '::after').width === '8px'), '上翻时收到消息切换提示');
      await btn.click();
      await btn.waitFor({state:'hidden'});
      await page.waitForFunction(() => {
        const t = document.querySelector('#timeline');
        return t.scrollHeight - t.scrollTop - t.clientHeight < 2;
      });
      check(await tl.evaluate(t => t.scrollHeight - t.scrollTop - t.clientHeight < 2), '恢复贴底');
    }
    check(!await page.locator('#timeline [data-seq="38"]').count(), '目标不在当前历史');
    await page.getByRole('button',{name:'搜索聊天记录'}).click();
    const input = page.locator('.chat-search input');
    await input.fill('找不到的词');
    await page.getByText('没有找到相关消息').waitFor();
    await input.fill('Awen');
    await page.getByText('显示更早的结果').click();
    await page.locator('.search-hit').nth(39).waitFor();
    await input.fill('demoapp 底部');
    const hit = page.locator('.search-hit');
    await hit.waitFor();
    check((await hit.innerText()).includes('DemoApp'), '长消息摘要包含关键词');
    await hit.click();
    const target = page.locator('.search-target[data-seq="38"]');
    await target.waitFor();
    check(await target.locator('mark').first().evaluate(el => {
      const r = el.getBoundingClientRect(), t = el.closest('.timeline').getBoundingClientRect();
      return r.top >= t.top && r.bottom <= t.bottom;
    }), '命中词高亮并在视口内');
    check((await target.innerText()).includes('<b>原文</b>'), '原文安全展示');
    await page.getByText('搜索结果',{exact:true}).click();
    await hit.click();
    await target.waitFor();
    await page.locator('.search-foot button').click();
    check(await page.locator('#timeline').evaluate(t => t.scrollHeight - t.scrollTop - t.clientHeight < 2 && t.innerText.includes('实时消息')), '回到最新消息');
    await page.close();
  }
} catch (e) { bad++; console.log('✘', e.message); } finally {
  await browser?.close().catch(() => {});
  await stop().catch(() => {});
  fs.rmSync(data, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
