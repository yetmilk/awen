// 真浏览器检查（本机 Chrome，无头）：设置 → 电脑 → 硬盘和文件位置（relay/public/datadir.js）。
// 假电脑端（桩）实现 datadir_status / datadir_migrate（推 datadir_progress）/ worktree_cleanup，走真 relay 转发。
// 手机宽（390）和电脑宽（1280）各走一遍：入口、空间不足提示、选盘、预检够不够、迁移进度、成功、失败已回滚、清理结果；截图存 out/datadir-*.png。
// 用法（在仓库根目录）：node relay/test/ui-datadir.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const GB = 1024 ** 3;

// ---- 假电脑端（桩）：Windows 台式机，C 盘快满了 ----
const FEATURES = ['lead', 'supervisor', 'files', 'report_status', 'worktree', 'self_update', 'disk', 'datadir'];
const ST = {
  dataDir: 'C:\\Users\\me\\.errand', worktreeDir: 'C:\\Users\\me\\.errand\\wt', dataBytes: 48.6 * GB, worktreeBytes: 46.2 * GB,
  canMigrate: true, migrating: false, prevDataDirs: [],
  volumes: [{ path: 'C:\\', label: '系统', freeBytes: 6.3 * GB, totalBytes: 256 * GB }, { path: 'D:\\', label: 'Data', freeBytes: 812 * GB, totalBytes: 1024 * GB }, { path: 'E:\\', label: '备份', freeBytes: 41 * GB, totalBytes: 500 * GB }],
  runningWorkers: 2,
};
const got = []; let migrateN = 0; let progressGate = null;
const mkAgent = async (id, name, features) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const reply = (reqId, ok, d) => a.send(JSON.stringify({ t: 'reply', reqId, ok, ...(ok ? { data: d } : { error: d }) }));
  a.onmessage = async (e) => {
    const m = JSON.parse(e.data); got.push(m);
    if (m.t === 'datadir_status') return reply(m.reqId, true, ST);
    if (m.t === 'worktree_cleanup') { await sleep(600); return reply(m.reqId, true, { removed: 3, freedBytes: 12.4 * GB, paths: ['C:\\Users\\me\\.errand\\wt\\game\\a1b2c3', 'C:\\Users\\me\\.errand\\wt\\game\\d4e5f6', 'C:\\Users\\me\\.errand\\wt\\site\\0789ab'] }); }
    if (m.t === 'datadir_migrate') {
      const n = ++migrateN;
      const prog = (phase, pct, message, result) => a.send(JSON.stringify({ t: 'datadir_progress', reqId: m.reqId, progress: { phase, pct, message, ...(result ? { result } : {}) } }));
      reply(m.reqId, true, { started: true }); // 电脑端马上回复开始了，结果用 datadir_progress 报
      prog('wait_workers', 0, '等 2 个在跑的工人停下…');
      await sleep(400);
      prog('copy', 42, '已复制 20.4 GB / 48.6 GB · 剩约 3 分钟');
      if (progressGate) await progressGate.promise; // 测试在这一步截图
      if (n === 1) {
        prog('verify', 96, '核对文件…');
        await sleep(300);
        Object.assign(ST, { dataDir: m.target, worktreeDir: `${m.target}\\wt`, runningWorkers: 0 });
        ST.volumes[0].freeBytes = 54.9 * GB; ST.volumes[1].freeBytes = 763 * GB;
        return prog('done', 100, '完成', { ok: true, dataDir: m.target, bytes: 48.6 * GB, worktrees: 9 });
      }
      prog('rollback', 80, '核对不一致，退回原位置…');
      await sleep(300);
      return prog('failed', 100, '失败', { ok: false, error: '核对时发现 3 个文件不一致（目标盘写入出错）', rolledBack: true, phase: 'verify' });
    }
    if (m.reqId) reply(m.reqId, true, {});
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'game', name: 'game', path: 'D:\\code\\game', isGit: true }], running: [], features, managed: 'windows' }));
  return a;
};
const pc = await mkAgent('pc', '公司PC', FEATURES);
pc.send(JSON.stringify({ t: 'disk', disk: { level: 'warn', volumes: [], at: Date.now(), text: '剩 6.3GB / 共 256GB', warnBytes: 20 * GB, criticalBytes: 5 * GB, worktrees: [{ projectId: 'game', count: 9, limit: 20 }] } }));
await mkAgent('mac', '家里Mac', FEATURES.filter((f) => f !== 'datadir')); // 老版本：没有 datadir
await sleep(300);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// ---- Chrome ----
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map((x) => x.value ?? x.description).join(' ')); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
let W = 390;
const shot = async (name, full = true) => {
  const p = { format: 'png' };
  const H0 = W > 900 ? 800 : 844;
  // 设置页在 #settings-page 里自己滚：整页截图时先把视口拉到内容那么高，截完再还原
  const h = full ? await ev('(() => { const p = document.querySelector("#settings-page"); return p ? p.scrollHeight + (innerHeight - p.clientHeight) : innerHeight; })()') : H0;
  if (h > H0) { await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: h, deviceScaleFactor: W > 900 ? 1 : 2, mobile: W <= 900 }); await sleep(300); }
  const r = await cmd('Page.captureScreenshot', p);
  if (h > H0) await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H0, deviceScaleFactor: W > 900 ? 1 : 2, mobile: W <= 900 }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Runtime.enable');
async function size(w, h, mobile) { W = w; await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile }); }
async function open(hash) {
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2200);
}
/** 按选择器（或含文字）找元素，滚到可见，真点（鼠标） */
async function click(sel, text) {
  const r = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'}))[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('CLICK MISS', sel, text ?? ''); return null; }
  await sleep(120);
  for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await sleep(500);
  return r;
}
const text = () => ev(`document.querySelector('#view').innerText`);
const waitText = async (s, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(100); } return false; };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const reset = () => Object.assign(ST, { dataDir: 'C:\\Users\\me\\.errand', worktreeDir: 'C:\\Users\\me\\.errand\\wt', runningWorkers: 2 }, { volumes: ST.volumes.map((v, i) => ({ ...v, freeBytes: [6.3, 812, 41][i] * GB })) });

try {
  for (const [tag, w, h, mobile] of [['m', 390, 844, true], ['d', 1280, 800, false]]) {
    console.log(`\n== ${tag === 'm' ? '手机 390' : '电脑 1280'} ==`);
    reset(); migrateN = 0;
    await size(w, h, mobile);
    await open('#/settings/m/mac');
    await click('a.sg-row', '硬盘和文件位置');
    check((await text()).includes('更新这台电脑'), `${tag} 老版本电脑：数据目录一行提示要更新`);
    await open('#/settings/m/pc');
    check((await text()).includes('硬盘和文件位置'), `${tag} 电脑页有“硬盘和文件位置”入口`);
    if (tag === 'm') await shot('datadir-m-machine', false);
    await click('a.sg-row', '硬盘和文件位置');
    check(await waitText('文件放在哪个盘'), `${tag} 点进数据目录页、读到状态`);
    let t = await text();
    check(t.includes('只剩 6.3 GB') && t.includes('建议搬到 D:'), `${tag} C 盘空间不足提示 + 建议搬到 D:`, t.slice(0, 300));
    check(t.includes('48.6 GB') && t.includes('46.2 GB') && t.includes('2 个执行 AI 在跑'), `${tag} 显示占用和在跑的工人`);
    check(await ev(`document.getElementById('dd-target').value`) === 'D:\\AwenData', `${tag} 默认选剩得最多的 D:，目标 D:\\AwenData`);
    check(t.includes('需要') && t.includes('够') && t.includes('还没停的暂停'), `${tag} 预检：需要多少、够、先等工人`);
    await shot(`datadir-${tag}-1-start`);
    // 选 E 盘：41GB 不够 48.6+5
    await click('.dd-vol', 'E:');
    t = await text();
    check(t.includes('不够，还差') && await ev(`document.querySelector('.dd-go').disabled`), `${tag} 选 E: 空间不够，迁移按钮不能点`);
    await shot(`datadir-${tag}-2-nospace`);
    // 只搬工作目录：46.2+5 还是不够；手填 D: 的文件夹：自动选中 D:
    await click('.dd-opt', '只搬工作目录');
    check(await ev(`document.querySelector('.dd-opt.on')?.innerText.includes('只搬工作目录')`), `${tag} 选“只搬工作目录”`);
    await ev(`(() => { const i = document.getElementById('dd-target'); i.focus(); i.value = 'D:\\\\Work\\\\awen'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200);
    check(await ev(`document.querySelector('.dd-vol.on')?.dataset.path`) === 'D:\\' && !(await ev(`document.querySelector('.dd-go').disabled`)), `${tag} 手填 D:\\Work\\awen：自动选中 D:，可以迁移`);
    check(await ev(`document.activeElement?.id`) === 'dd-target', `${tag} 输入时不打断（焦点还在输入框）`);
    await click('.dd-opt', '数据和工作目录一起搬');
    // 开始迁移 → 确认 → 进度
    let gate; progressGate = { promise: new Promise((r) => (gate = r)) };
    await click('.dd-go');
    check(await ev(`!!document.querySelector('dialog[open]')`), `${tag} 点迁移先弹确认`);
    await click('dialog[open] button', '开始迁移');
    check(await waitText('复制中 · 42%'), `${tag} 显示迁移进度（电脑端推的 datadir.progress）`);
    const mm = got.filter((x) => x.t === 'datadir_migrate').at(-1);
    check(mm?.target === 'D:\\Work\\awen' && mm?.scope === 'all', `${tag} relay 原样转发 target / scope`, JSON.stringify(mm));
    check(await ev(`document.querySelector('.dd-vol').disabled && document.getElementById('dd-target').disabled`), `${tag} 迁移时不能改选择`);
    await shot(`datadir-${tag}-3-progress`);
    gate(); progressGate = null;
    check(await waitText('迁移完成'), `${tag} 迁移成功`);
    await sleep(500);
    t = await text();
    check(t.includes('D:\\Work\\awen\\wt') && !t.includes('只剩'), `${tag} 成功后重新读状态：新位置、提示消失`);
    await shot(`datadir-${tag}-4-done`);
    await click('[data-dd="dismiss"]');
    // 第二次：失败已回滚
    reset();
    await click('[data-dd="reload"]'); await waitText('只剩 6.3 GB');
    await click('.dd-go'); await click('dialog[open] button', '开始迁移');
    check(await waitText('迁移失败，已退回原位置'), `${tag} 失败已回滚的提示`);
    check((await text()).includes('原来的目录照常能用'), `${tag} 说明原目录照常能用`);
    await shot(`datadir-${tag}-5-failed`);
    // 失败给“重试”：同一个位置、同一个范围再迁一次
    const before = got.filter((x) => x.t === 'datadir_migrate');
    check(await ev(`!!document.querySelector('[data-dd="retry"]')`), `${tag} 失败给“重试”`);
    await click('[data-dd="retry"]'); await sleep(800);
    const after = got.filter((x) => x.t === 'datadir_migrate');
    check(after.length === before.length + 1 && after.at(-1).target === before.at(-1).target && after.at(-1).scope === before.at(-1).scope, `${tag} 点重试：同样的位置和范围再发一次迁移`, JSON.stringify(after.map((x) => [x.target, x.scope])));
    await waitText('迁移失败', 8000);
    // 清理半成品
    await click('[data-dd="clean"]');
    check(await waitText('清掉 3 个，释放 12.4 GB'), `${tag} 清理结果：清掉 N 个、释放 X GB`);
    await click('.dd-paths summary');
    await shot(`datadir-${tag}-6-cleaned`);
    // 改窗口大小也不坏
    await size(tag === 'm' ? 360 : 1100, 760, mobile); await sleep(300);
    check(await ev(`!!document.getElementById('dd-root')`), `${tag} 改窗口大小后页面还在`);
  }
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log(relayLog.slice(-2000));
  chrome.kill(); relay.kill(); process.exit(bad ? 1 : 0);
}
