// 真浏览器检查（本机 Chrome，无头）：设置 → 电脑 → 硬盘和文件位置 的工作目录占用排行 / 收起 / 防爆盘策略（relay/public/storage.js）。
// 假电脑端（桩，features 有 stow）实现 wt_reclaim（清单 / 收起）/ wt_pin / disk_policy / pool_clear，走真 relay 转发。
// 手机宽（390）和电脑宽（1280）各走一遍：总览条、按实占排、筛选、点开详情、保留、单条收起、勾选批量收起、改策略、清空预备池；截图存 out/storage-*.png。
// 用法（在仓库根目录）：node relay/test/ui-storage.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'st-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const GB = 1024 ** 3;

// ---- 假电脑端（桩）：Mac，MyGame（Unity）和 errand 两个项目 ----
const FEATURES = ['lead', 'supervisor', 'files', 'report_status', 'worktree', 'self_update', 'disk', 'datadir', 'stow'];
const now = Date.now();
const D = 86_400_000;
const mkItem = (id, pid, title, o = {}) => ({ projectId: pid, path: `/Users/me/.errand/wt/${pid}/${id}`, sessionId: id, title, branch: `errand/${id}`, safe: true, reasons: [], dirty: 0, unmerged: 0, target: 'main', lastRunAt: now - 3 * D, state: 'idle', plan: 'later', planText: '闲置满 14 天后收起（还差 11 天）', ...o });
let ITEMS;
const resetItems = () => (ITEMS = [
  mkItem('n1', 'mygame', '排查修复角色移动卡阻与火炮穿模', { state: 'running', reasons: ['正在运行'], plan: 'never', planText: '正在运行，不会自动收起', bytes: 15 * GB, sharedBytes: 31 * GB, dirty: 5, unmerged: 2, lastRunAt: now }),
  mkItem('n2', 'mygame', '调整佛手怪 AI 与子弹密度', { state: 'closed', plan: 'soon', planText: '事项关闭满 1 天，下次检查时收起', bytes: 8 * GB, sharedBytes: 31 * GB, dirty: 4, unmerged: 2 }),
  mkItem('n3', 'mygame', '默认关闭视野机制', { reasons: ['Unity 编辑器正打开这个目录'], plan: 'never', planText: 'Unity 编辑器正打开这个目录，不会自动收起', bytes: 9 * GB, sharedBytes: 31 * GB, unmerged: 1 }),
  mkItem('n4', 'mygame', '打出能在你手机上安装的试玩包', { plan: 'soon', planText: '闲置 16 天，下次检查时收起', bytes: 6 * GB, sharedBytes: 31 * GB, dirty: 2, unmerged: 5, lastRunAt: now - 16 * D }),
  mkItem('e1', 'errand', '修复待办周视图文字出框与列头裁切', { state: 'closed', bytes: 0.9 * GB, plan: 'later', planText: '关闭不满 1 天，约 14 小时后收起' }),
  mkItem('e2', 'errand', '在单独分支实现事项负责 AI', { reasons: ['开着终端'], plan: 'never', planText: '开着终端，不会自动收起', bytes: 1.2 * GB, dirty: 6, unmerged: 3 }),
  mkItem('e3', 'errand', '修复另一个会话的工作目录分支问题', { reasons: ['正在合并或变基（有冲突没解决），存快照会丢冲突信息，要你先处理'], plan: 'block', planText: '正在合并或变基（有冲突没解决），存快照会丢冲突信息，要你先处理', bytes: 0.9 * GB, dirty: 12 }),
]);
resetItems();
let POLICY = { autoReclaim: true, closeDays: 1, idleDays: 14, maxWorktrees: 5, budgetGB: 0, poolOn: true, poolMaxGB: 150 };
let POOL = [{ projectId: 'mygame', idle: 1, filling: 0, bytes: 0.8 * GB, sharedBytes: 12.8 * GB, lastUsedAt: now - 3600_000 }];
const STOWED = [{ at: now - 9 * 3600_000, sessionId: 'old1', projectId: 'errand', title: '换支付回调地址', why: '事项关闭满 1 天', bytes: 0.9 * GB }];
const report = () => ({ dryRun: true, auto: true, at: Date.now(), items: ITEMS, warnings: [], pool: POOL, stowed: STOWED });
const got = [];
const mkAgent = async (id, name, features) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const reply = (reqId, ok, d) => a.send(JSON.stringify({ t: 'reply', reqId, ok, ...(ok ? { data: d } : { error: d }) }));
  a.onmessage = async (e) => {
    const m = JSON.parse(e.data); got.push(m);
    if (m.t === 'wt_reclaim') {
      if (m.dryRun) return reply(m.reqId, true, report());
      await sleep(300);
      for (const p of m.only ?? []) {
        const it = ITEMS.find((x) => x.path === p);
        if (it && !it.reasons.filter((r) => !/开着终端|你设了保留/.test(r)).length) Object.assign(it, { removed: true, snapshot: it.dirty ? 'f'.repeat(40) : undefined });
      }
      const done = ITEMS.filter((x) => x.removed);
      for (const x of done) if (!STOWED.some((s) => s.sessionId === x.sessionId)) STOWED.unshift({ at: Date.now(), sessionId: x.sessionId, projectId: x.projectId, title: x.title, why: '你手动收起', snapshot: x.snapshot, bytes: x.bytes });
      const r = { ...report(), dryRun: false, items: ITEMS.map((x) => ({ ...x })) };
      ITEMS = ITEMS.filter((x) => !x.removed);
      return reply(m.reqId, true, r);
    }
    if (m.t === 'wt_pin') return reply(m.reqId, true, { pinned: m.pinned });
    if (m.t === 'disk_policy') { POLICY = { ...POLICY, ...m.policy }; return reply(m.reqId, true, POLICY); }
    if (m.t === 'pool_clear') { POOL = []; return reply(m.reqId, true, { removed: 1 }); }
    if (m.t === 'datadir_status') return reply(m.reqId, true, { dataDir: '/Users/me/.errand', worktreeDir: '/Users/me/.errand/wt', dataBytes: null, worktreeBytes: null, canMigrate: true, migrating: false, prevDataDirs: [], volumes: [{ path: '/', freeBytes: 193 * GB, totalBytes: 926 * GB }], runningWorkers: 0 });
    if (m.reqId) reply(m.reqId, true, {});
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'mygame', name: 'MyGame', path: '/code/MyGame', isGit: true }, { id: 'errand', name: 'errand', path: '/code/errand', isGit: true }], running: [], features, managed: 'mac' }));
  return a;
};
const mac = await mkAgent('mac', 'MacBook Pro', FEATURES);
const diskMsg = () => ({ t: 'disk', disk: { level: 'ok', volumes: [{ path: '/Users/me/.errand', free: 193 * GB, total: 926 * GB, level: 'ok' }], at: Date.now(), text: '剩 193GB', warnBytes: 60 * GB, criticalBytes: 25 * GB, wtBytes: 41 * GB, poolBytes: 0.8 * GB, sharedBytes: 136 * GB, budgetBytes: 231 * GB, policy: POLICY, autoReclaim: true } });
mac.send(JSON.stringify(diskMsg()));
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
const text = () => ev(`document.querySelector('#view').innerText + '\\n' + (document.querySelector('#toasts')?.innerText ?? '')`);
const waitText = async (s, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(100); } return false; };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
try {
  for (const [tag, w, h, mobile] of [['m', 390, 844, true], ['d', 1280, 800, false]]) {
    console.log(`\n== ${tag === 'm' ? '手机 390' : '电脑 1280'} ==`);
    resetItems(); POOL = [{ projectId: 'mygame', idle: 1, filling: 0, bytes: 0.8 * GB, sharedBytes: 12.8 * GB, lastUsedAt: now - 3600_000 }];
    await size(w, h, mobile);
    await open('#/settings/dd/mac');
    check(await waitText('谁占得最多'), `${tag} 打开硬盘和文件位置：占用排行`);
    let t = await text();
    check(t.includes('193 GB') && t.includes('Awen 工作目录 41.0 GB') && t.includes('预警 60.0 GB') && t.includes('红线 25.0 GB'), `${tag} 总览条：剩余、工作目录、预警线、红线`, t.slice(0, 400));
    check(t.includes('136 GB') && t.includes('删了不腾空间'), `${tag} 说明共享的克隆块不算实占`);
    const order = await ev(`[...document.querySelectorAll('#st-root .st-row:not(.st-head) .st-t')].map(e => e.innerText)`);
    check(order[0] === '排查修复角色移动卡阻与火炮穿模' && order[1] === '默认关闭视野机制' && order.at(-1).includes('修复'), `${tag} 按实占从大到小排`, JSON.stringify(order));
    check(!/工人|派活/.test(await ev(`document.getElementById('st-root').innerText`)), `${tag} 页面没有“工人”“派活”`);
    check(await ev(`!!document.querySelector('#st-root .st-row[data-path$="n1"] .st-cb').disabled`), `${tag} 正在运行的不能勾选`);
    if (tag === 'd') {
      const pos = await ev(`(() => { const a = document.querySelector('.st-main').getBoundingClientRect(), b = document.querySelector('.st-side').getBoundingClientRect(); return { a: a.left, b: b.left, top: Math.abs(a.top - b.top) }; })()`);
      check(pos.b > pos.a + 300 && pos.top < 5, `${tag} 电脑端两栏：策略 / 预备池 / 记录在右栏`, JSON.stringify(pos));
    }
    await shot(`storage-${tag}-1-list`, tag === 'm');
    // 筛选
    await click('.st-chips .chip', '马上会收起');
    const soon = await ev(`[...document.querySelectorAll('#st-root .st-row:not(.st-head) .st-t')].map(e => e.innerText)`);
    check(soon.length === 2 && soon.includes('打出能在你手机上安装的试玩包'), `${tag} 筛选“马上会收起”`, JSON.stringify(soon));
    await click('.st-chips .chip', '不会自动收起');
    check((await ev(`document.querySelectorAll('#st-root .st-row:not(.st-head)').length`)) === 3, `${tag} 筛选“不会自动收起”：Unity、终端、合并中`);
    await click('.st-chips .chip', '全部');
    // 点开详情
    await click('#st-root .st-row .st-t', '调整佛手怪');
    t = await text();
    check(t.includes('4 处改动没提交') && t.includes('2 个提交没合进 main') && t.includes('errand/n2') && t.includes('存快照并清理目录'), `${tag} 详情：改动、分支、收起按钮`);
    await shot(`storage-${tag}-2-detail`, tag === 'm');
    // 保留
    await click('[data-st="pin"]');
    check(got.some((x) => x.t === 'wt_pin' && x.sessionId === 'n2' && x.pinned === true), `${tag} 保留：发 wt_pin`);
    check((await text()).includes('你设了保留'), `${tag} 保留后显示“你设了保留”`);
    // 单条收起
    await click('[data-st="stow"]');
    check(await ev(`!!document.querySelector('dialog[open]')`) && (await ev(`document.querySelector('dialog[open]').innerText`)).includes('先存成快照'), `${tag} 收起先确认，说明改动存快照`);
    await click('dialog[open] button', '存快照并清理');
    check(await waitText('收起了 1 个'), `${tag} 单条收起完成`);
    const sw = got.filter((x) => x.t === 'wt_reclaim' && x.dryRun === false).at(-1);
    check(sw?.force === true && sw.only?.length === 1 && sw.only[0].endsWith('/n2'), `${tag} relay 转发 force + only`, JSON.stringify(sw));
    check(!(await ev(`[...document.querySelectorAll('#st-root .st-row .st-t')].map(e => e.innerText).join('|')`)).includes('调整佛手怪'), `${tag} 收起的从列表里去掉`);
    check((await text()).includes('最近收起') && (await text()).includes('你手动收起'), `${tag} 最近收起里有这条`);
    // 勾选批量
    await click('.st-row[data-path$="n4"] .st-cb');
    await click('.st-row[data-path$="e1"] .st-cb');
    check((await text()).includes('已选 2 个') && (await text()).includes('6.9 GB'), `${tag} 勾选 2 个，显示能腾出多少`);
    await shot(`storage-${tag}-3-picked`, false);
    await click('[data-st="stowpicked"]');
    await click('dialog[open] button', '存快照并清理');
    check(await waitText('收起了 2 个'), `${tag} 批量收起`);
    // 改策略
    await ev(`(() => { const s = document.querySelector('[data-stp="idleDays"]'); s.value = '30'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(500);
    check(got.some((x) => x.t === 'disk_policy' && x.policy?.idleDays === 30), `${tag} 改“闲置多久收起”：发 disk_policy`);
    check(await waitText('已保存'), `${tag} 改策略有提示`);
    // 清空预备池
    await click('[data-st="poolclear"]');
    check(got.some((x) => x.t === 'pool_clear'), `${tag} 现在清空预备池`);
    await sleep(600);
    await shot(`storage-${tag}-4-after`, tag === 'm');
    check(await ev(`!!document.getElementById('dd-root')`), `${tag} 下面还有“文件放在哪个盘”`);
    // 磁盘状态推过来：只重画这一块
    mac.send(JSON.stringify({ ...diskMsg(), disk: { ...diskMsg().disk, volumes: [{ path: '/Users/me/.errand', free: 40 * GB, total: 926 * GB, level: 'warn' }], level: 'warn' } }));
    check(await waitText('低于预警线'), `${tag} 磁盘状态变了，总览条跟着变`);
    mac.send(JSON.stringify(diskMsg()));
  }
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log(relayLog.slice(-2000));
  chrome.kill(); relay.kill(); process.exit(bad ? 1 : 0);
}
