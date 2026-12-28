// 真浏览器端到端回归测试（独立临时数据目录、随机空闲端口、无头 Chrome，不碰真实数据与桌面端）：
// 1. Awen 聊天消息带 6 张 PPT 预览图（acceptgate.js 默认显示前 4 张、折叠后 2 张 .accept-extra）：
//    点第 1 张打开大图查看器，逐张按顺序切换 1→2→3→4→5→6，绝不跳页、不漏折叠图；
// 2. 慢网切图（CDP Fetch 拦截延迟第 2 张 650ms、第 3 张 120ms）：
//    切到未下载完的新图时先隐藏旧图（.iv-pending）且不拿旧图做残影滑入，超 120ms 显示轻量转圈（.iv-loading）；
//    快速连切 1→2→3 时，晚到达的第 2 张不会乱序覆盖当前第 3 张；
// 3. 鼠标点 .iv-next 到末页（按钮变 disabled）及点 .iv-prev 到首页（按钮变 disabled）后，
//    真键盘 ArrowLeft / ArrowRight / Esc 依然生效；长按 repeat=true 不会一次跳多张；
// 4. 邻图预载：在某张图停留片刻后切下一张不出现加载转圈。
// 用法：node relay/test/ui-imgviewer-switch.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] || 'relay';
const freePort = () =>
  new Promise((r) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });

const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-iv-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  AUTO_UPDATE_AGENTS: '0',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
for (let i = 0; i < 100; i++) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/version`);
    break;
  } catch {
    await sleep(200);
  }
}

// 生成 6 张不同颜色、不同尺寸的测试图片（一眼能分辨且尺寸互不相同，方便断言 naturalWidth）
const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-iv-media-'));
const ff = process.env.FFMPEG_PATH || 'ffmpeg';
const colors = ['0xd94848', '0x2b8a3e', '0x1971c2', '0xe67700', '0x7950f2', '0x0c8599'];
const files = new Map();
for (let idx = 0; idx < 6; idx++) {
  const n = idx + 1;
  const w = 640 + idx * 40; // 640, 680, 720, 760, 800, 840
  const filePath = path.join(mediaDir, `slide-${n}.jpg`);
  const r = spawnSync(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${colors[idx]}:s=${w}x400:d=1`, '-frames:v', '1', filePath]);
  if (r.status !== 0) throw new Error('ffmpeg 失败: ' + r.stderr.toString());
  files.set(`/snap/slide-${n}.jpg`, fs.readFileSync(filePath));
}

// 模拟在线电脑端：能收 send_files，返回 6 张图片（和真实 Awen 聊天 post_message files 完全同链路）
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.binaryType = 'arraybuffer';
const send = (m) => agent.send(JSON.stringify(m));
const supReplies = new Map();
const agentMsgs = [];
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return supReplies.get(m.reqId)?.(m);
  if (m.t === 'send_files') {
    const items = (m.files || []).map((f, i) => {
      const buf = files.get(f.path);
      return {
        kind: 'image',
        name: `slide-${i + 1}.jpg`,
        caption: f.caption || `第 ${i + 1} 页`,
        path: `/tmp/.local/deliverables/slide-${i + 1}.jpg`,
        size: buf.length,
        hash: String(i + 1).repeat(64).slice(0, 64),
        width: 640 + i * 40,
        height: 400,
      };
    });
    return send({ t: 'reply', reqId: m.reqId, ok: true, data: { items, errors: [] } });
  }
  if (m.t === 'read_file') {
    const mIdx = /slide-(\d+)\.jpg$/.exec(m.path)?.[1];
    const f = mIdx ? files.get(`/snap/slide-${mIdx}.jpg`) : null;
    if (!f) return send({ t: 'reply', reqId: m.reqId, ok: false, error: `文件不存在：${m.path}` });
    const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: 'image/jpeg' }));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    return agent.send(Buffer.concat([len, header, f.subarray(m.start, m.start + m.length)]));
  }
  if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
};
await new Promise((r) => (agent.onopen = r));
send({
  t: 'hello',
  machine: { id: 'mac', name: '测试Mac' },
  projects: [{ id: 'p1', name: 'demo', path: '/tmp/demo', isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver', 'send_files'],
});
await sleep(200);

const login = await (
  await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })
).json();

// 通过真实 Awen 聊天发一条带 6 张 PPT 预览图的消息
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (client.onopen = r));
let rq = 0;
const callTool = (roundId, tool, args) =>
  new Promise((r) => {
    const reqId = `c${++rq}`;
    supReplies.set(reqId, r);
    send({ t: 'sup_call', reqId, roundId, tool, args });
  });
const waitAgent = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const i = agentMsgs.findIndex(pred);
    if (i >= 0) return agentMsgs.splice(i, 1)[0];
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-2000));
};

client.send(JSON.stringify({ t: 'sup_send', text: '把 6 页 PPT 预览图发我看看' }));
const round = await waitAgent((m) => m.t === 'sup_run', 'Awen 聊天轮');
const pm = await callTool(round.roundId, 'post_message', {
  title: '6 页 PPT 预览图发你了',
  files: [1, 2, 3, 4, 5, 6].map((n) => ({ path: `/snap/slide-${n}.jpg`, caption: `第 ${n} 页` })),
});
if (!pm.ok) throw new Error('post_message 失败: ' + JSON.stringify(pm));
send({ t: 'sup_done', roundId: round.roundId, ok: true, text: '' });
await sleep(400);

// 启动独立无头 Chrome
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-iv-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 60 && !wsUrl; i++) {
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
const errors = [];
const fetchHandlers = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  }
  if (m.method === 'Fetch.requestPaused') {
    for (const h of fetchHandlers) h(m.params);
  }
};
const cmd = (method, params = {}) =>
  new Promise((r) => {
    const id = ++cid;
    pend.set(id, r);
    cdp.send(JSON.stringify({ id, method, params }));
  });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(expr)) return true;
    await sleep(60);
  }
  return false;
};
const pressKey = async (key, code, repeat = false) => {
  await cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, autoRepeat: repeat });
  await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
};

await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });

try {
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/sup'; location.reload(); 1`);

  check(await until(`document.querySelectorAll('.sup-msg .dl-item img.dl-img').length === 6`), 'Awen 聊天渲染出 6 张 PPT 缩略图');
  check(await until(`document.querySelectorAll('.sup-msg .dl-item.accept-extra').length === 2 && !document.querySelector('.sup-msg .accept-media-wrap')?.classList.contains('expanded')`), '超过 4 张时后 2 张处于 .accept-extra 折叠态');
  check(await until(`[...document.querySelectorAll('.sup-msg .dl-item img.dl-img')].every((i) => !!i.getAttribute('src'))`), '包含折叠图在内的 6 张图全部完成签名');

  // 场景 1：点击第 1 张打开大图查看器，逐张按顺序切换到第 6 张（包括折叠的 5、6 张）
  await js(`document.querySelectorAll('.sup-msg .dl-item img.dl-img')[0].click(); 1`);
  check(await until(`window.awenImageViewer.isOpen() && document.querySelector('.iv-count')?.textContent === '1 / 6' && document.querySelector('.iv-img').naturalWidth === 640`), '点击第 1 张打开查看器并显示 1 / 6（640px）');

  // 停留 200ms 让邻图预载完成，再逐张点击 .iv-next 直到第 6 张
  await sleep(250);
  const widths = [640, 680, 720, 760, 800, 840];
  let seqOk = true;
  let seqInfo = '';
  for (let i = 1; i < 6; i++) {
    await js(`document.querySelector('.iv-next').click(); 1`);
    const matched = await until(`document.querySelector('.iv-count')?.textContent === '${i + 1} / 6' && document.querySelector('.iv-img').naturalWidth === ${widths[i]} && !document.querySelector('.iv-img').classList.contains('iv-pending')`);
    if (!matched) {
      seqOk = false;
      seqInfo = `第 ${i + 1} 张不对: ` + (await js(`JSON.stringify({ cnt: document.querySelector('.iv-count')?.textContent, w: document.querySelector('.iv-img')?.naturalWidth, pending: document.querySelector('.iv-img')?.classList.contains('iv-pending') })`));
      break;
    }
    await sleep(120);
  }
  check(seqOk, '5+ 张含 .accept-extra 折叠图逐张顺序切换 1→2→3→4→5→6 不跳页不漏图', seqInfo);

  // 场景 2：点击 .iv-next 到达末页（disabled）后，真键盘 ← / → / Esc 仍可用，且长按 repeat 不跳页
  check(await js(`document.querySelector('.iv-next').disabled === true`), '末页 6 / 6 时右箭头已 disabled');
  await pressKey('ArrowLeft', 'ArrowLeft', false);
  check(await until(`document.querySelector('.iv-count')?.textContent === '5 / 6' && document.querySelector('.iv-img').naturalWidth === 800`), '点到末页按钮 disabled 后真键盘 ← 仍能回到 5 / 6');

  // 模拟长按 repeat=true：不应连跳
  await pressKey('ArrowLeft', 'ArrowLeft', true);
  await sleep(120);
  check((await js(`document.querySelector('.iv-count')?.textContent`)) === '5 / 6', '长按 repeat=true 不会连跳多页');

  // 用鼠标连点 .iv-prev 到首页 1 / 6（prev 变 disabled），再按真键盘 → 和 Esc
  for (let k = 0; k < 4; k++) {
    await js(`document.querySelector('.iv-prev').click(); 1`);
    await sleep(60);
  }
  check(await until(`document.querySelector('.iv-count')?.textContent === '1 / 6' && document.querySelector('.iv-prev').disabled === true`), '点左箭头回到首页 1 / 6 且左箭头 disabled');
  await pressKey('ArrowRight', 'ArrowRight', false);
  check(await until(`document.querySelector('.iv-count')?.textContent === '2 / 6' && document.querySelector('.iv-img').naturalWidth === 680`), '首页按钮 disabled 后真键盘 → 仍能切到 2 / 6');
  await pressKey('Escape', 'Escape', false);
  check(await until(`!window.awenImageViewer.isOpen() && !document.querySelector('.iv')`), '真键盘 Esc 正常关闭查看器');

  // 场景 3：慢网切图无旧图残影 + 快速连切乱序不覆盖
  // 通过 CDP Fetch 拦截独立查询参数 URL（绕过浏览器内存缓存）：slow=2 延迟 700ms，slow=3 延迟 120ms
  const slowDelay = new Map();
  const urls = await js(`[...document.querySelectorAll('.sup-msg .dl-item img.dl-img')].map((i) => i.src)`);
  const slowItems = urls.slice(0, 4).map((u, idx) => {
    const nu = new URL(u);
    nu.searchParams.set('slowtest', String(idx + 1));
    return { src: nu.href, full: '' };
  });
  slowDelay.set('2', 700);
  slowDelay.set('3', 120);
  slowDelay.set('4', 100);

  let slow2Resolved = false;
  await cmd('Fetch.enable', { patterns: [{ urlPattern: '*slowtest=*', requestStage: 'Request' }] });
  fetchHandlers.push((params) => {
    const tag = new URL(params.request.url).searchParams.get('slowtest');
    const ms = slowDelay.get(tag) || 0;
    setTimeout(() => {
      if (tag === '2') slow2Resolved = true;
      cmd('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
    }, ms);
  });

  // 打开独立 4 张慢网图（从第 1 张开始，第 1 张无延迟）
  await js(`window.awenImageViewer.open(${JSON.stringify(slowItems)}, 0); 1`);
  check(await until(`window.awenImageViewer.isOpen() && document.querySelector('.iv-img').naturalWidth === 640 && !document.querySelector('.iv-img').classList.contains('iv-pending')`), '慢网测试：第 1 张就绪显示（640px）');

  // 立即按右键切到第 2 张（延迟 700ms）：
  // 断言 1：立刻隐藏旧图（.iv-pending、visibility: hidden），绝不把第 1 张当残影滑入
  await pressKey('ArrowRight', 'ArrowRight', false);
  await sleep(180);
  const mid = await js(`(() => {
    const iv = document.querySelector('.iv');
    const img = document.querySelector('.iv-img');
    const cs = getComputedStyle(img);
    return { cnt: document.querySelector('.iv-count')?.textContent, pending: img.classList.contains('iv-pending'), vis: cs.visibility, loading: iv.classList.contains('iv-loading') };
  })()`);
  check(mid?.cnt === '2 / 4' && mid.pending === true && mid.vis === 'hidden' && mid.loading === true, '慢网切图时旧图立即隐藏无残影，超 120ms 显示轻量加载转圈', JSON.stringify(mid));

  // 在第 2 张还没回来时（约 200ms），立刻再按一次右键切到第 3 张（只延迟 120ms）
  await pressKey('ArrowRight', 'ArrowRight', false);
  check(await until(`document.querySelector('.iv-count')?.textContent === '3 / 4' && document.querySelector('.iv-img').naturalWidth === 720 && !document.querySelector('.iv-img').classList.contains('iv-pending')`), '快速连切后第 3 张（720px）先就绪并正常显示');

  // 等慢吞吞的第 2 张彻底返回后再多等 250ms，确认第 3 张绝不被晚到的第 2 张覆盖
  const tWait = Date.now();
  while (!slow2Resolved && Date.now() - tWait < 2000) await sleep(50);
  await sleep(300);
  const afterSlow = await js(`({ cnt: document.querySelector('.iv-count')?.textContent, w: document.querySelector('.iv-img')?.naturalWidth, src: document.querySelector('.iv-img')?.src })`);
  check(afterSlow?.cnt === '3 / 4' && afterSlow.w === 720 && afterSlow.src.includes('slowtest=3'), '较慢的第 2 张晚到后绝不乱序覆盖当前第 3 张', JSON.stringify(afterSlow));

  // 此时再按左键切回第 2 张（已在缓存中），应瞬间切换不触发 loading
  await pressKey('ArrowLeft', 'ArrowLeft', false);
  await sleep(60);
  const back2 = await js(`({ cnt: document.querySelector('.iv-count')?.textContent, w: document.querySelector('.iv-img')?.naturalWidth, loading: document.querySelector('.iv')?.classList.contains('iv-loading'), pending: document.querySelector('.iv-img')?.classList.contains('iv-pending') })`);
  check(back2?.cnt === '2 / 4' && back2.w === 680 && !back2.loading && !back2.pending, '切回已缓存的第 2 张瞬间展示无闪烁', JSON.stringify(back2));

  await pressKey('Escape', 'Escape', false);
  check(await until(`!window.awenImageViewer.isOpen()`), '慢网测试结束后 Esc 正常关闭');
  await cmd('Fetch.disable');

  check(errors.length === 0, '整个浏览器过程无 JS 报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack || err.message, log.slice(-1500));
} finally {
  chrome.kill();
  relay.kill();
  client.close();
  agent.close();
  await sleep(200);
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(mediaDir, { recursive: true, force: true });
  fs.rmSync(prof, { recursive: true, force: true });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
