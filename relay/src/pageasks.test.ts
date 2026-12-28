// npx tsx --test src/pageasks.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { LEDGER, ledgerAdd, ledgerLines, openAsks } from './ledger';
import { PAGEASK, PageAsks, mentionBody, mentionLine, pageSaid, replied, stepsSince } from './pageasks';

let seq = 0;
const T0 = Date.now() - 3600_000;
const e = (o: any) => ({ seq: ++seq, ts: T0 + seq * 1000, ...o }) as any;
const user = (text: string, x = {}) => e({ kind: 'user', text, ...x });
const tool = (command: string) => e({ kind: 'tool', id: 't' + seq, name: 'Bash', input: { command } });

test('哪些算用户在事项页说的：他自己打的字；按钮、转话、系统的不算，“好的”不用回', () => {
  assert.ok(pageSaid(user('为啥测试服还往群里发？')));
  for (const x of [user('好的'), user('选 A', { source: 'supervisor-button' }), user('x', { source: 'secretary' }), user('x', { source: 'auto-resume' }), user('x', { coordination: {} })]) assert.ok(!pageSaid(x));
});

test('只动手没说话不算回；动手前交代一句不算；汇报、结尾的正文、长正文算；问之前说的不算', () => {
  const before = e({ kind: 'text', text: '早先说的' }), q = user('为啥？');
  assert.ok(!replied([before, q, tool('ls'), tool('git commit')], q.seq));
  assert.ok(!replied([q, e({ kind: 'text', text: '我先看看 Jenkinsfile' }), tool('ls')], q.seq));
  assert.ok(!replied([q, e({ kind: 'text', text: '好的，我先看一下 Jenkinsfile 里通知那一步是怎么写的，再对照测试服和正式服的配置，确认是哪个环节没有区分环境' }), tool('ls')], q.seq));
  assert.ok(replied([q, tool('ls'), e({ kind: 'text', text: '因为没判断环境，改好了' }), e({ kind: 'status', state: 'idle' })], q.seq));
  const early = [q, e({ kind: 'text', text: '我先看看 Jenkinsfile' })];
  assert.ok(!replied(early, q.seq), '还在跑，最后一句是动手前的交代');
  assert.ok(!replied([...early, e({ kind: 'status', state: 'stopped' }), e({ kind: 'status', state: 'running' })], q.seq), '掉线打断的不算说完');
  assert.ok(!replied([...early, e({ kind: 'error', message: '529' }), e({ kind: 'status', state: 'error' })], q.seq), '报错打断的不算说完');
  assert.ok(replied([q, e({ kind: 'text', text: '因'.repeat(50) }), tool('ls')], q.seq));
  assert.ok(replied([q, tool('ls'), e({ kind: 'report', status: 'done', text: '改好了' })], q.seq));
  assert.ok(!replied([q, e({ kind: 'result', ok: true, summary: '' })], q.seq));
});

test('动了什么：带命令、改动、输出；太长先丢早的输出，改文件的留着', () => {
  const q = user('为啥？');
  const edit = e({ kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: 'Jenkinsfile', old_string: 'notify()', new_string: 'if (prod) notify()' } });
  const evs = [q, edit, ...Array.from({ length: 80 }, (_, i) => [tool('echo ' + 'x'.repeat(200) + i)]).flat()];
  const s = stepsSince(evs, q.seq);
  assert.match(s[0], /Jenkinsfile：把「notify\(\)」改成「if \(prod\) notify\(\)」/);
  assert.ok(s.join('').length < 7500);
  const c = tool('cat a');
  assert.match(stepsSince([q, c, e({ kind: 'tool_result', id: c.id, ok: true, output: '内容' })], q.seq)[0], /cat a → 输出：内容/);
});

test('同一本账：事项页的话不混进“聊天里转的”；回过的不占给 Awen 看的几行；满了先挤了结的', () => {
  let w = ledgerAdd({ actions: [] }, { by: 'page', text: '为啥', open: true, seq: 5, sid: 's', at: 1 });
  assert.equal(openAsks(w).length, 0);
  assert.match(ledgerLines(w, String)[0], /用户在事项页说：为啥（还没回你）/);
  for (let i = 0; i < 40; i++) w = ledgerAdd(w, { by: 'awen', text: 'x' });
  assert.equal(w.ledger!.length, LEDGER.max);
  assert.equal(w.ledger![0].text, '为啥');
});

function rig(answers: (string | undefined)[]) {
  const t: any = { id: 'T', no: 453, title: '发翻译', direct: true, status: 'in_progress', sessionIds: ['s'], updatedAt: Date.now() };
  const r = { t, ev: [user('开事项')] as any[], phase: 'idle' as 'idle' | 'busy' | 'wait', viewing: false, asked: [] as any[], chat: [] as any[], cards: [] as any[], online: true, pushed: [] as string[] };
  const p = new PageAsks({
    tasks: { accounts: () => ['a'], list: () => [t], get: () => t, ofSession: () => t, lead: (_a, _i, x) => Object.assign(t, x) },
    events: (_s, after) => r.ev.filter(x => x.seq > after), session: () => ({ id: 's', state: 'idle' }), phase: () => r.phase, viewing: () => r.viewing, hhmm: () => '11:17',
    ask: (_a, _t, _s, x) => { r.asked.push(x); const v = answers.shift(); return v === undefined ? undefined : Promise.resolve(v); },
    append: (_s, b) => void r.ev.push(e(b)), chat: (_a, b) => void r.chat.push(b), card: (_a, _t, _s, spec, quote) => { r.cards.push({ spec, quote }); return true; },
    push: (_a, _s, x) => r.pushed.push(x) > 0 && r.online, toAwen: () => {},
  });
  const say = (text: string) => { const x = user(text); r.ev.push(x); p.heard('a', 's', x); return x; };
  const silent = () => { r.ev.push(tool('git commit'), e({ kind: 'status', state: 'idle' })); p.turnEnd('a', 's'); };
  const go = async (now?: number) => { p.check('a', 'T', now); await new Promise(x => setTimeout(x, 5)); };
  const open = () => (t.workLog?.ledger ?? []).filter((x: any) => x.by === 'page' && x.open);
  return Object.assign(r, { p, say, silent, go, open });
}
const SAY = JSON.stringify({ action: 'none', say: '因为没判断环境，已经改成只有正式服发' });

test('攒了两句没回：叫一次、合成一条；没看过才在聊天提一句，只提一次', async () => {
  const r = rig([SAY]);
  r.say('为啥测试服还发？'); r.say('只要正式服'); r.silent();
  await r.go(); await r.go();
  assert.equal(r.asked.length, 1);
  assert.equal(r.asked[0].owed.length, 2);
  const echo = r.ev.filter(x => x.echo);
  assert.equal(echo.length, 1);
  assert.deepEqual(echo[0].echo.asks.map((q: any) => q.text), ['为啥测试服还发？', '只要正式服']);
  assert.equal(r.open().length, 0);
  assert.equal(r.chat.length, 0, '刚补的先等他回来看');
  await r.go(Date.now() + PAGEASK.graceMs + 1); await r.go(Date.now() + PAGEASK.graceMs * 3);
  assert.equal(r.chat.length, 1);
  assert.deepEqual([r.chat[0].kind, r.chat[0].echo.no, r.chat[0].echo.n, r.chat[0].echo.miss], ['sup_ack', 453, 2, undefined]);
  assert.equal(r.chat[0].echo.taskId, 'T');
});

test('正看着这个事项、或者后来打开过：聊天里不提', async () => {
  for (const later of [false, true]) {
    const r = rig([SAY]);
    r.viewing = !later;
    r.say('为啥？'); r.silent(); await r.go();
    r.viewing = false;
    if (later) r.p.seen('a', 'T');
    await r.go(Date.now() + PAGEASK.graceMs + 1);
    assert.equal(r.ev.filter(x => x.echo).length, 1);
    assert.equal(r.chat.length, 0);
  }
});

test('执行 AI 回了、他自己点了停止、开事项的第一句、一轮还没结束：都不叫她', async () => {
  const r = rig([]);
  r.p.heard('a', 's', r.ev[0]); assert.equal(r.open().length, 0);
  r.say('为啥？'); r.ev.push(tool('ls'), e({ kind: 'text', text: '因为没判断' })); r.ev.push(e({ kind: 'status', state: 'idle' })); r.p.turnEnd('a', 's'); await r.go();
  assert.equal(r.open().length, 0);
  r.say('再问'); await r.go(); assert.equal(r.open().length, 1);
  r.p.drop('a', 'T'); assert.equal(r.open().length, 0);
  assert.equal(r.asked.length, 0);
});

test('一直在跑（#453）：过了时限叫一次；她说还没得说就等这一轮结束再叫', async () => {
  const r = rig([JSON.stringify({ action: 'none' }), SAY]);
  r.phase = 'busy';
  const q = r.say('为啥？'); r.ev.push(tool('sleep'));
  await r.go(q.ts + PAGEASK.lateMs - 1000); assert.equal(r.asked.length, 0);
  await r.go(q.ts + PAGEASK.lateMs + 1); assert.equal(r.asked.length, 1);
  await r.go(Date.now() + PAGEASK.lateMs * 5); assert.equal(r.asked.length, 1);
  r.phase = 'idle'; r.silent(); await r.go();
  assert.equal(r.asked.length, 2);
  assert.equal(r.ev.filter(x => x.echo).length, 1);
});

test('答不上来：挂卡，写清为什么找、引用原话带时间能跳回去；聊天里不再提', async () => {
  const r = rig([JSON.stringify({ action: 'ask', question: '测试服要不要发？', options: ['不发', '发'], recommended: 0 })]);
  const q = r.say('为啥测试服还发？'); r.silent(); await r.go();
  assert.equal(r.cards.length, 1);
  assert.match(r.cards[0].spec.text, /为什么现在找你：你在事项页 11:17 说的这句，Awen 这边还需要你定一下/);
  assert.deepEqual([r.cards[0].quote.seq, r.cards[0].quote.taskId], [q.seq, 'T']);
  await r.go(Date.now() + PAGEASK.graceMs * 2);
  assert.equal(r.chat.length, 0); assert.equal(r.open().length, 0);
});

test('叫不醒：重试到上限，系统照实说一句，不悄悄丢', async () => {
  const r = rig(['', '', '', '']);
  r.say('为啥？'); r.silent();
  for (let i = 0; i < 6; i++) await r.go(Date.now() + i * PAGEASK.retryMs * 17);
  assert.equal(r.asked.length, PAGEASK.maxTries);
  assert.match(r.ev.filter(x => x.echo)[0].echo.text, /暂时没回音/);
});

test('让执行 AI 自己答；看下一步时顺带 say 的就是回音，不另叫', async () => {
  const r = rig([JSON.stringify({ action: 'continue', text: '回他原因' })]);
  r.say('为啥？'); r.silent(); await r.go();
  assert.match(r.pushed[0], /你还没回他。回他原因/); assert.equal(r.open().length, 1);
  assert.equal(r.p.owedFor('a', r.t, 's')?.owed.length, 1);
  assert.equal(r.p.quote('a', r.t, 's')?.text, '为啥？'); assert.equal(r.open().length, 1, '只取引用不销账');
  assert.ok(r.p.said('a', r.t, 's', '改好了')); assert.ok(!r.p.said('a', r.t, 's', '别的'));
  assert.equal(r.asked.length, 1);
});

test('上线前没回音的补记一次，回过的不补', () => {
  const r = rig([]);
  r.ev.push(user('甲'), e({ kind: 'text', text: '回了' }), e({ kind: 'status', state: 'idle' }), user('乙'), tool('ls'));
  r.p.backfill('a'); r.p.backfill('a');
  assert.deepEqual(r.open().map((x: any) => x.text), ['乙']);
});

test('聊天那句', () => {
  const b = mentionBody({ id: 'T', no: 7, title: 'x' }, [{ at: 1, text: '答'.repeat(300), asks: [{ seq: 3, role: 'user', text: '问', taskId: 'T' }] }]);
  assert.deepEqual(b, { kind: 'sup_ack', echo: { taskId: 'T', no: 7, title: 'x', n: 1, seq: 3 } });
});

test('她的电脑没开：不算叫过，回来以后照样答；等了一整天才照实说', async () => {
  const r = rig([undefined, undefined, undefined, undefined, SAY]);
  r.say('为啥？'); r.silent();
  for (let i = 0; i < 5; i++) await r.go(Date.now() + i * PAGEASK.retryMs * 2);
  assert.match(r.ev.filter(x => x.echo)[0].echo.text, /没判断环境/);
  const o = rig([]);
  o.say('为啥？'); o.silent(); await o.go(Date.now() + PAGEASK.backfillMs * 2);
  assert.match(o.ev.filter(x => x.echo)[0].echo.text, /暂时没回音/);
  await o.go(Date.now() + PAGEASK.graceMs * 2);
  assert.equal(o.chat[0].echo.miss, true);
});

test('掉线打断：账留着；事项关了：不叫；等她的时候关了 / 暂停了：作废', async () => {
  const r = rig([SAY]);
  r.say('为啥？'); r.ev.push(tool('ls'), e({ kind: 'status', state: 'stopped' })); r.p.turnEnd('a', 's');
  assert.equal(r.open().length, 1);
  r.t.status = 'closed'; await r.go();
  assert.equal(r.asked.length + r.open().length, 0);
  const w = rig([SAY, SAY]);
  w.say('为啥？'); w.silent(); w.p.check('a', 'T'); w.t.pauseState = { at: 1 }; await new Promise(x => setTimeout(x, 5));
  assert.equal(w.ev.filter(x => x.echo).length, 0); assert.equal(w.open().length, 1);
  delete w.t.pauseState; await w.go(Date.now() + PAGEASK.retryMs + 1);
  assert.equal(w.ev.filter(x => x.echo).length, 1);
});

test('要执行 AI 答但转不过去：照实说，不许空愿、不反复叫', async () => {
  for (const say of [undefined, '我让它查']) {
    const r = rig([JSON.stringify({ action: 'continue', text: '查', say })]);
    r.online = false; r.say('为啥？'); r.silent(); await r.go(); await r.go(Date.now() + PAGEASK.retryMs * 99);
    assert.equal(r.asked.length, 1);
    assert.match(r.ev.filter(x => x.echo)[0].echo.text, /接不上/);
  }
});

test('正单独叫她时又轮到看下一步：不回两遍；旧话试满了不连累新话', async () => {
  const r = rig([SAY]);
  r.say('为啥？'); r.silent(); r.p.check('a', 'T');
  assert.equal(r.p.owedFor('a', r.t, 's'), undefined); assert.ok(!r.p.said('a', r.t, 's', 'x'));
  r.say('又一句'); assert.ok(!r.p.said('a', r.t, 's', 'x'), '没交给她的不算');
  await new Promise(x => setTimeout(x, 5));
  assert.equal(r.ev.filter(x => x.echo).length, 1);
  const o = rig([SAY]);
  o.say('旧'); o.open()[0].tries = 3; o.say('新'); o.silent(); await o.go();
  assert.equal(o.asked.length, 1);
});

test('聊天里那行灰字：给 Awen 看的一行、网页的一行', () => {
  assert.match(mentionLine({ taskId: 't1', title: 'x', n: 1, miss: true }, '10:00'), /\[task:t1\].*没回/);
  const win: Record<string, any> = {};
  vm.runInNewContext(fs.readFileSync(new URL('../public/pageecho.js', import.meta.url), 'utf8'), { window: win });
  const { mention } = win.AwenEcho;
  assert.match(mention({ echo: { taskId: 't1', no: 7, title: 'x', n: 2, seq: 3 } }), /#7 里你说的那 2 句，有回音了/);
  assert.match(mention({ echo: { taskId: 't1', title: '<b>', n: 1, miss: true } }), /「&lt;b&gt;」 里你说的那句，还没回音/);
});

test('执行 AI 回了 / 补过了 / 还欠着：Awen 不另说；没人跟他说话的那几轮照旧能说（#480）', () => {
  const r = rig([]), idle = () => { r.ev.push(e({ kind: 'status', state: 'idle' })); r.p.turnEnd('a', 's'); }, covered = () => r.p.covered('a', r.t, 's');
  r.ev.push(e({ kind: 'report', status: 'done', text: '做完了' })); idle(); assert.ok(!covered(), '开事项的第一句是任务本身，不算他在页面上说话');
  r.say('你能操作电脑帮我接吗？');
  assert.ok(covered(), '还没回，欠着：由补回音那条管');
  r.ev.push(e({ kind: 'report', status: 'blocked', text: '电脑锁着屏，操作不了' })); idle();
  assert.equal(r.open().length, 0); assert.ok(covered(), '执行 AI 回了');
  r.ev.push(user('提醒一句', { source: 'supervisor', now: true })); assert.ok(covered(), '插话不算新的一轮');
  r.ev.push(user('好的'), e({ kind: 'text', text: '嗯' })); idle(); assert.ok(covered(), '“好的”回了也算');
  r.ev.push(user('接着做', { source: 'supervisor', coordination: {} }), e({ kind: 'report', status: 'done', text: '做完了' })); idle();
  assert.ok(!covered(), '她推的那一轮，不是在回他');
  r.say('为啥？'); r.silent(); r.p.owedFor('a', r.t, 's');
  assert.ok(r.p.said('a', r.t, 's', '因为没判断环境')); assert.ok(covered(), '补过一条就不再说第二条');
  assert.equal(r.ev.filter(x => x.echo).length, 1);
});
