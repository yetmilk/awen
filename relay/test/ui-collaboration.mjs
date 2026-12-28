// node relay/test/ui-collaboration.mjs relay — 临时数据和独立浏览器配置，模拟电脑，不连接模型。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑
const FEATURES = ['peer_tools_v1', 'providers', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const mkAgent = async (id, name, proj, token = "agtok-123456") => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${token}`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
mac.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-sonnet-5-5', kind: 'text' }] }] },
  { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-5.5', kind: 'text' }] }] },
] }));
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const post = async (route, body, token) => (await fetch('http://127.0.0.1:' + port + '/api/' + route, { method:'POST',
  headers: { 'content-type':'application/json', authorization:'Bearer ' + token }, body: JSON.stringify(body) })).json();
const invite = await post('admin/invites', {}, login.token);
const member = await post('signup', { invite:invite.token, username:'friend', password:'friend-pw-1' });
const computer = await post('machines', { machineId:'mac', machineName:'work' }, member.token);
const work = await mkAgent('mac','work','app',computer.token);
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const shot = async (label) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/ui-collaboration-${label}.png`, Buffer.from(r.result.data, 'base64'));
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    const open = async (token, hash) => {
      await js(`localStorage.setItem('rc_token', ${JSON.stringify(token)}); location.hash = '${hash}'; location.reload(); 1`);
      await sleep(600);
    };
    await open(login.token, '#/settings/peer');
    const page = expr => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title,#peer-form')) || document;
      const q = sel => d.querySelector(sel); return ${expr} })()`);
    const expect = async (expr, desc) => {
      for(let i=0;i<60;i++) { if(await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash,d.body.innerText.slice(-500), [...d.querySelectorAll('iframe')].map(f=>f.src)]")));
    };
    const model = mobile ? 'claude-sonnet-5-5' : 'gpt-5.5';
    const set = (sel, v) => `(q('${sel}').value=${JSON.stringify(v)}, q('${sel}').dispatchEvent(new Event('input')), true)`;
    await expect("q('#peer-new')", '授权页有“授权新成员”');
    await page("(q('#peer-new').click(), true)");
    await page(set('#peer-member', 'nobody'));
    await expect("q('#peer-who')?.textContent.includes('没有找到') && q('#peer-next').disabled", '用户名不存在时提示且不能下一步');
    await page(set('#peer-member', 'friend'));
    await expect("q('#peer-who')?.textContent.includes('找到了') && !q('#peer-next').disabled", '找到对方');
    await page("(q('#peer-next').click(), true)");
    await expect("q('[data-ptab],[data-model]')", '型号读出来了');
    await page(`(q('[data-ptab="${model.startsWith('gpt') ? 'openai' : 'claude'}"]')?.click(), true)`);
    await expect(`q('[data-machine="mac"]')?.getAttribute('aria-checked') === 'true' && q('[data-model="${model}"]')`, '列出所选电脑上报的原始型号');
    await page(`(q('[data-model="${model}"]').click(), true)`);
    await shot(name + '-选型号');
    await expect("!q('#peer-next').disabled", '勾了型号才能下一步');
    await page("(q('#peer-next').click(), true)");
    await expect(`q('.peer-sum')?.textContent.includes('friend') && q('.peer-sum').textContent.includes('${model}') && q('.peer-sum').textContent.includes('持续到你撤销')`, '确认页一句话总结');
    await page("(q('#peer-ok').click(), true)");
    await expect(`q('#peer-mask').hidden && q('#peer-people')?.textContent.includes('${model}') && q('#peer-people').textContent.includes('持续到你撤销')`, '按人显示授权，持续到撤销');
    await sleep(300); await shot(name + '-我授权的人');
    if (mobile) await expect("q('#peer-people [data-add=\"gpt-5.5\"]')", '卡片上能加这台电脑的其他型号');
    await open(member.token, '#/t/new');
    await expect(`q('#nt-project')?.value === 'mac/app' && q('#nt-peer').textContent.includes('${model}')`, '自己的项目与协作型号');
    await page(`(() => {
      const s=q('#nt-peer'); s.selectedIndex=s.options.length-1; s.dispatchEvent(new Event('change'));
      q('#nt-text').value='请读 <button>绿色</button>'; q('#nt-text').dispatchEvent(new Event('input'));
      return true;
    })()`);
    if (mobile) {
      await expect("q('#nt-send').disabled && !q('#nt-disclosure').hidden", '必须同意共享范围');
      await page("(q('#nt-agree').click(),q('#nt-ask').click(),true)");
    }
    await page("(q('#nt-send').click(),true)");
    const prep = await waitFor(m=>m.t==='peer_prepare','项目准备');
    ev(work,prep.sessionId,{kind:'status',state:'running'});
    work.send(JSON.stringify({ t:'peer_ready', turn:prep.turn }));
    await expect(`q('#s-title')?.textContent.includes('协作 · admin · ${model}')`, '协作会话标识');
    const run = await waitFor(m=>m.t==='peer_model','不打开授权人页面直接启动模型');
    check(run.prompt === '请读 <button>绿色</button>', name+'原文自动转发');
    check(run.model === model && run.turn === prep.turn, name+'模型匹配');
    mac.send(JSON.stringify({ t:'peer_call', turn:prep.turn, call:'edit', tool:'apply_patch', args:{ path:'foo', before:'red', after:'green' } }));
    await expect("q('#peer-review pre')?.textContent.includes('green')", '项目端预览改动');
    await page("q('#peer-review [data-decision=yes]:not([data-scope])').click()");
    const call = await waitFor(m=>m.t==='peer_call','允许一次');
    check(call.call==='edit' && call.turn===run.turn,name+'确认后才执行');
    mac.send(JSON.stringify({ t:'peer_end', turn:prep.turn, text:'完成' }));
    ev(work,prep.sessionId,{kind:'status',state:'idle'});
    await expect("q('#peer-review')?.hidden", '审批卡消失');
  }
  check(!agentMsgs.some(m=>m.t==='sup_run'&&m.role==='lead'),'没有负责 AI 轮次');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close(); work.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
