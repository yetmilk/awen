// node relay/test/ui-slides.mjs <3+ page .pptx> [legacy .ppt] (requires Chrome, LibreOffice, Poppler)
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const original = fs.readFileSync(process.argv[2]);
const data = fs.mkdtempSync(path.resolve('out/slides-'));
const server = net.createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = String(server.address().port);
await new Promise((r) => server.close(r));
const base = 'http://127.0.0.1:' + port;
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: 'relay',
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: port,
    DATA_DIR: data,
    RELAY_SECRET: 's'.repeat(48),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'test-slides',
    AUTO_UPDATE_AGENTS: '0',
  },
});
let relay = start();
let browser;
async function waitReady() {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(base + '/api/version');
      break;
    } catch {
      await sleep(150);
    }
  }
}
try {
  await waitReady();
  const post = async (url, body, token = '') =>
    (
      await fetch(base + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      })
    ).json();
  const { token } = await post('/api/login', { username: 'admin', password: 'pw123456' });
  assert(token);
  async function add(name, content) {
    const x = await post(
      '/api/inbox',
      { via: 'share', text: name, files: [{ name, mime: 'application/octet-stream', data: content.toString('base64') }] },
      token,
    );
    assert(x.id, JSON.stringify(x));
    return { id: x.id, url: base + '/api/inbox/file?id=' + x.id + '&n=0&token=' + token };
  }
  const deck = await add('Awen 翻页预览.pptx', original);
  const preview = async (d) => (await fetch(d.url + '&slides=1')).json();
  const first = await preview(deck);
  console.log(first.pages, first.hit, first.error);
  assert.equal(first.hit, false);
  assert(first.pages >= 3);
  assert.equal((await preview(deck)).hit, true);
  assert.equal((await fetch(base + '/api/slide?ticket=invalid&page=1')).status, 403);
  assert.equal((await fetch(deck.url.split('&token')[0] + '&slides=1')).status, 401);
  if (process.argv[3]) assert.equal((await preview(await add('兼容.ppt', fs.readFileSync(process.argv[3])))).pages, first.pages);
  const bad = await add('损坏.pptx', Buffer.from('broken file'));
  assert((await preview(bad)).error);
  browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
  for (const mobile of [true, false]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      hasTouch: mobile,
      isMobile: mobile,
    });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => console.log(e.message));
    await page.addInitScript((t) => localStorage.setItem('rc_token', t), token);
    if (!mobile) await page.addInitScript(() => { window.errandDesktop = { isDesktopApp: true, platform: 'darwin' }; });
    let busy = 0, expired = 0, renewed = 0;
    await page.route('**/api/slide?*', async route => {
      if (route.request().url().endsWith('page=3') && !busy++) return route.fulfill({ status: 503 });
      await route.continue();
    });
    page.on('response', async r => {
      if (r.url().includes('/api/slide?') && r.status() === 403) expired++;
      if (expired && r.url().includes('slides=1') && r.ok() && (await r.json()).hit) renewed++;
    });
    await page.goto(base + '/#/inbox');
    const open = async ({ id }) => {
      await page
        .locator('[data-ib-toggle="' + id + '"]')
        .first()
        .click();
      await page
        .locator('[data-ib-card="' + id + '"] [data-ib-preview=ppt]')
        .first()
        .click();
    };
    const ready = async (n) => {
      await page.waitForFunction((n) => {
        const img = document.querySelector('.iv-deck .iv-img');
        return img?.naturalWidth > 0 && img.src.startsWith('blob:') && !img.classList.contains('iv-pending') &&
          document.querySelector('.iv-count input').valueAsNumber === n;
      }, n);
      await page.waitForTimeout(360);
      assert.equal(await page.locator('.iv-deck').count(), 1);
    };
    try {
      await open(deck);
      await ready(1);
      const left = (await page.locator('.iv-title').boundingBox()).x;
      assert(mobile ? left < 50 : left >= 96);
      const exit = new Promise(resolve => relay.once('exit', resolve));
      relay.kill();
      await exit;
      relay = start();
      await waitReady();
      if (mobile) {
        const session = await page.context().newCDPSession(page);
        for (const x of [330, 280, 210, 140, 80, 0])
          await session.send('Input.dispatchTouchEvent', {
            type: x === 330 ? 'touchStart' : x ? 'touchMove' : 'touchEnd',
            touchPoints: x ? [{ x, y: 420 }] : [],
          });
        await ready(2);
        await page.locator('.iv-next').tap();
        await ready(3);
        await page.locator('.iv-prev').tap();
        await ready(2);
      } else {
        await page.keyboard.press('ArrowRight');
        await ready(2);
        await page.keyboard.press('ArrowLeft');
        await ready(1);
        await page.locator('.iv-count input').fill('3');
        await page.keyboard.press('Enter');
        await ready(3);
      }
      assert(expired >= 1 && renewed === 1 && busy >= 2, JSON.stringify({ expired, renewed, busy }));
      console.log({ mobile, left, expired, renewed, busy });
      await page.screenshot({ path: 'out/slides-' + (mobile ? 'phone' : 'desktop') + '.png' });
      if (mobile) {
        const touch = await page.context().newCDPSession(page);
        for (const d of [40, 70, 100, 135, 0])
          await touch.send('Input.dispatchTouchEvent', {
            type: d === 40 ? 'touchStart' : d ? 'touchMove' : 'touchEnd',
            touchPoints: d
              ? [
                  { x: 195 - d, y: 420, id: 1 },
                  { x: 195 + d, y: 420, id: 2 },
                ]
              : [],
          });
        await page.waitForFunction(() => document.querySelector('.iv-img').getBoundingClientRect().width > 600);
      }
      const downloaded = page.waitForEvent('download');
      await page.locator('.iv-save').click();
      assert.deepEqual(fs.readFileSync(await (await downloaded).path()), original);
      await page.locator('.iv-close').click();
      await page.waitForSelector('.iv', { state: 'detached' });
      await open(bad);
      await page.waitForSelector('.iv-message:has-text("下载")');
      assert(await page.locator('.iv-save').isEnabled());
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-500));
      throw e;
    }
    await page.close();
  }
  console.log('PASS slides');
} finally {
  await browser?.close();
  if (relay.exitCode === null)
    await new Promise((r) => {
      relay.once('exit', r);
      relay.kill();
    });
  fs.rmSync(data, { force: true, recursive: true });
}
