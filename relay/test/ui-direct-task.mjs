// node relay/test/ui-direct-task.mjs relay — 临时数据和独立浏览器配置，模拟电脑，不连接模型。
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
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now', 'manager', 'ruledoc'];
const agentMsgs = [];
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_run' && m.trigger === 'manager') {
      // Awen 的判断（事项一开就由她看管）：执行 AI 停下来问的交给你；没到终点让它接着做（理由里故意带 HTML，界面要按纯文本显示）；验收时给 done
      const { why } = JSON.parse(m.prompt);
      a.send(JSON.stringify({t:'sup_done', roundId:m.roundId, ok:true, text: JSON.stringify(why.includes('停下来问') ? {action:'none',reason:'要用户选'} : why.includes('验收') ? {action:'done',reason:'前后数据都有了'} :
        {action:'continue',text:'还差旧版的前后数据，补测旧版再报告',reason:'缺少旧版数据 <img src=x onerror=alert(1)>'})}));
      return;
    }
    agentMsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
    const page = expr => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title')) || document;
      const q = sel => d.querySelector(sel); return ${expr} })()`);
    const expect = async (expr, desc) => {
      for(let i=0;i<60;i++) { if(await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash,d.body.innerText.slice(-500), [...d.querySelectorAll('iframe')].map(f=>f.src)]")));
    };
    await expect("q('#nt-project')?.value === 'mac/game'", "显示项目");
    const send = async (id, text, btn) => page(`(() => {
      const el=q('${id}'); el.value='${text}'; el.dispatchEvent(new Event('input',{bubbles:true})); q('${btn}').click(); return true;
    })()`);
    await send('#nt-text', name + '改成绿色', '#nt-send');
    const m = await waitFor(x=>x.t==='run','新建');
    const W = m.sessionId;
    check(m.text===name+'改成绿色' && m.projectId==='game',name+'原话发到所选项目');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'text',text:'请选颜色'});
    ev(mac,W,{kind:'report',status:'needs_decision',text:'哪种绿？',options:['深绿','浅绿']});
    ev(mac,W,{kind:'status',state:'idle'});
    const ready = "q('#s-title')?.textContent.includes('改成绿色') && q('#s-task')?.hidden && q('#s-task-control')?.textContent.includes('暂停') && q('#pending-box')?.textContent.includes('哪种绿')";
    await expect(ready,'事项直接显示会话和待决定问题');
    await cmd('Page.reload');
    await sleep(600);
    await expect(ready,'刷新后恢复原会话');
    await send('#msg','深绿','#send-btn');
    const reply = await waitFor(x=>x.t==='run','回复');
    check(reply.sessionId===W && reply.text.split('\n\n（终点：')[0]==='深绿',name+'原会话收到回复');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'workspace',mode:'worktree',branch:'test'});
    ev(mac,W,{kind:'text',text:'先检查主题'});
    ev(mac,W,{kind:'tool',id:'read-theme',name:'Bash',input:{command:'cat theme'}});
    ev(mac,W,{kind:'tool_result',id:'read-theme',ok:true,output:'green'});
    await expect("q('#timeline > .steps .tool-body')?.textContent.includes('green')", '运行中收到工具输出');
    await page(`(() => {
      const msg=q('.steps').previousElementSibling;
      q('.tool summary').click();
      d.beforeFinish={ msg, tool:q('.tool'), width:msg.offsetWidth, font:d.defaultView.getComputedStyle(msg).fontSize };
    })()`);
    ev(mac,W,{kind:'notice',text:'已读取主题配置'});
    ev(mac,W,{kind:'text',text:'接下来复核样式'});
    ev(mac,W,{kind:'report',status:'done',goalDone:true,text:'已更新 **深绿**'});
    ev(mac,W,{kind:'result',ok:true,durationMs:29000,turns:1,summary:'已更新'});
    ev(mac,W,{kind:'status',state:'idle'});
    await expect("q('#s-pill')?.textContent.includes('已关闭') && !d.body.innerText.includes('待关闭')", "整件事做完直接收尾关闭");
    await expect("q('.r-done strong')?.textContent==='深绿' && q('.run-toggle')?.innerText.includes('29 秒')", '结论显示为正文，过程标明耗时');
    check(await page(`d.defaultView.getComputedStyle(q('.r-done .md-body')).fontSize==='17px' &&
      q('#timeline').innerText.includes('请选颜色') && !q('#timeline').innerText.includes('接下来复核样式') &&
      !q('#timeline').innerText.includes('已读取主题配置') && !q('.steps').offsetHeight &&
      q('.run-toggle').getBoundingClientRect().bottom <= q('.r-done .md-body').getBoundingClientRect().top`),
      name+'过程入口位于大字总结上方，完工后自动收起');
    check(await page("q('.run-toggle').getAttribute('aria-expanded')==='false' && !q('.result.ok') && !q('#pagecheck-bar') && !document.querySelector('#pagecheck-bar')"),name+'默认折叠且不重复报完成，页面完整');
    check(await page("!!q('.session-name').getClientRects().length === "+mobile), name+'仅独立页显示内层标题');
    check(await page(`(() => {
      q('.run-toggle').click();
      const {msg,tool,width,font}=d.beforeFinish;
      return msg.parentNode===q('#timeline') && msg.nextElementSibling===q('.steps') &&
        msg.offsetWidth===width && d.defaultView.getComputedStyle(msg).fontSize===font &&
        tool===q('.tool') && tool.open && tool.innerText.includes('green') &&
        q('#timeline').innerText.includes('接下来复核样式') && !q('.r-done .progress');
    })()`),name+'原消息位置、宽度、字号和工具展开状态不变');
    check(await page("(q('.run-toggle').click(), !q('.steps').offsetHeight && q('.r-done').offsetHeight>0)"),name+'再次收起只隐藏过程');
    check(await page(`(() => {
      const box=d.createElement('div');
      const render=ev=>d.defaultView.renderEvent(box,ev);
      render({kind:'text',text:'核对中'});
      render({kind:'result',ok:true,summary:'仅结果事件中的总结'});
      render({kind:'user',text:'再查一次',ts:Date.now()});
      render({kind:'text',text:'第二轮过程'});
      render({kind:'report',status:'done',text:'第二轮总结'});
      return box.querySelectorAll(':scope > .r-done').length===2 &&
        box.querySelector('.r-done .md-body').textContent.includes('仅结果事件中的总结') &&
        box.querySelectorAll('.run-toggle').length===2 &&
        (box.querySelectorAll('.run-toggle')[1].click(), box.querySelector('.progress').hidden && !box.lastElementChild.previousElementSibling.hidden);
    })()`),name+'无工具和无报告的轮次也能独立收起');
    await cmd('Page.reload');
    await expect("q('#timeline > .run-toggle')?.getAttribute('aria-expanded')==='false' && !q('.steps').offsetHeight && q('.r-done .md-body').innerText.includes('深绿')", '刷新后仍保留总结并收起过程');
    check(await page(`(() => {
      const box=d.createElement('div');
      const text='改成深绿\\n\\n📎 附件：\\n- 文件 \x60/theme.css\x60\\n\\nAwen 补充背景（不扩大用户授权）：保持布局';
      d.defaultView.renderEvent(box,{kind:'user',source:'secretary',text,ts:Date.now()});
      const ctx=box.querySelector('.relay-context');
      return !ctx.open && ctx.textContent.includes('保持布局') && box.querySelector('.att-file').textContent.includes('theme.css');
    })()`),name+'分开 Awen 背景并保留附件');

    await send('#msg','给我前后数据','#send-btn');
    await waitFor(x=>x.t==='run' && x.sessionId===W,'对比要求');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'report',status:'done',handoff:true,text:'只测了新版'});
    ev(mac,W,{kind:'status',state:'idle'});
    await expect("q('.handoff-line')?.innerText.includes('Awen 负责到终点')", '事项里显示终点那一行');
    const coord = await waitFor(x=>x.t==='run' && x.sessionId===W,'Awen 推进');
    check(coord.source==='secretary' && !coord.text.includes('<img') && coord.text.includes('前后数据'),name+'原会话收到无授权的受限提醒');
    await expect("q('.coordination:not([open])')?.innerText.includes('Awen 推进过') && !q('.close-ask')", '只显示一行，漏项不弹关闭');
    await page("q('.coordination summary').click()");
    await expect("q('.coordination').innerText.includes('旧版数据') && !q('.coordination img')", '协调原因按纯文本显示');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'report',status:'done',goalDone:true,text:'旧版 2 秒，新版 1 秒'});
    ev(mac,W,{kind:'status',state:'idle'});
    await expect("q('.coordination[open]')?.innerText.includes('新版 1 秒') && d.body.innerText.includes('Awen 收尾') && !q('.close-ask')", '补交后同一行更新，Awen 验收后自己收尾，不再问关闭');
    await cmd('Page.reload');
    await sleep(600);
    await expect("q('.coordination:not([open])')?.textContent.includes('新版 1 秒') && !d.body.innerText.includes('没加载完整')", '刷新后保留记录，分栏加载完整');
    // 从会话菜单进入讨论，刷新不丢，明确确认后才切到实施。
    await page("q('[data-action=session-menu]').click()");
    await sleep(460);
    await page("[...d.querySelectorAll('.sheet-item')].find(b=>b.innerText.includes('先讨论方案')).click()");
    await sleep(260);
    await expect("q('#msg').value.includes('先讨论方案')", '选择讨论只填草稿');
    await page("q('#send-btn').click()");
    const plan = await waitFor(x=>x.t==='run' && x.sessionId===W, '讨论请求');
    check(plan.text.includes('不实施产品改动'), name+'讨论约束传给工人');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'init',model:'claude-sonnet-4-6',claudeSessionId:W});
    await expect("q('#plan-hint:not([hidden])') && q('#stop-btn:not([hidden])')", '讨论状态可见');
    await send('#msg','还有其他选择吗','#send-btn');
    await expect("q('#timeline .queue-item [data-action=queue-now]')", '讨论中的补充先排队');
    await page("(q('#timeline .queue-item [data-action=queue-now]').click(), 1)");
    const follow = await waitFor(x=>x.t==='inject' && x.sessionId===W,'讨论中的补充');
    check(follow.text.includes('不实施产品改动'), name+'同轮追问沿用讨论限制');
    ev(mac,W,{kind:'inject',id:follow.id,ok:true});
    ev(mac,W,{kind:'report',status:'done',text:'备选方案已列出'});
    ev(mac,W,{kind:'status',state:'idle'});
    await expect("q('#stop-btn[hidden]') && q('.now-tag')", '收到讨论回复');
    await cmd('Page.reload');
    await sleep(600);
    await expect("q('#plan-hint:not([hidden]) button')?.textContent==='开始实施'", '刷新后仍在讨论');
    fs.writeFileSync(path.resolve(RELAY, '../out/discuss-' + (mobile ? 'phone' : 'desktop') + '.png'),
      Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    await page("(d.defaultView.confirm=()=>false,q('[data-action=plan-start]').click())");
    check(await page("!q('#plan-hint').hidden && !q('#msg').value") && !agentMsgs.some(x=>x.t==='run' && x.sessionId===W),name+'取消确认不执行');
    await page("(d.defaultView.confirm=()=>true,q('[data-action=plan-start]').click())");
    const start = await waitFor(x=>x.t==='run' && x.sessionId===W, '确认实施');
    check(start.text.includes('按这个方案开始实施') && start.text.includes('终点：'),name+'开始实施时 Awen 按终点推进');
    await expect("q('#plan-hint').hidden", '明确开做后退出讨论');
    ev(mac,W,{kind:'status',state:'running'});
    ev(mac,W,{kind:'status',state:'stopped'});
    // 以前的“记得的偏好”“学到的规矩”都并进了“我的规矩”一页
    await js("location.hash='#/settings/prefs';location.reload();1");
    await sleep(900);
    await expect("q('.mem-page')?.innerText.includes('我的规矩') && q('.mem-page').innerText.includes('默认终点') && !q('.sg-seg')", '设置只有一份我的规矩');
    fs.writeFileSync(path.resolve(RELAY, '../out/ruledoc-' + (mobile ? 'phone' : 'desktop') + '.png'),
      Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
  check(!agentMsgs.some(m=>m.t==='sup_run'&&m.role==='lead'),'没有负责 AI 轮次');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
