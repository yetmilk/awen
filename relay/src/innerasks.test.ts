// “待你处理”只放看得懂的事（innerasks.ts）。例子都是 12-23 真实漏给用户的
import test from 'node:test';
import assert from 'node:assert/strict';
import { AWEN_ONLY, UNVERIFIED, closeWhy } from './closeask';
import { askOwner, cardLack, closeDelay, closeStep, directText, INNER, missStep, noiseOf } from './innerasks';
import { TODO, todoAgain } from './awentodo';
import { askEffects, AwenAsks, awenAskOf, cleanSpec, userAskFrom, type AwenAsk } from './awenasks';

const A = {
  p518: { kind: 'stuck', title: '请挂个今晚 22:30 的回头看，到点在本事项叫我核对 zifufu 的外壳', text: '不用找用户，Awen 自己挂 follow_up 就行。' },
  p548: { kind: 'act', title: '用户已点头「删掉这 6 条」：请写 to_awen，用 delete_inbox 直接删' },
  p559: { kind: 'machine', title: '更新并重启电脑端到 2026.1223.44（提交 538d91a）' },
  phone: { kind: 'act', title: '把你平时玩星岛的手机插到 Mac 上' },
  auth: { kind: 'auth', title: '打开 DemoApp 授权页', url: 'https://b.example', code: 'AB12', expiresAt: 9e15 },
} as const;

test('归谁：写给 Awen 办的 / 要用户处理的 / 有时效的', () => {
  for (const a of [A.p518, A.p548, A.p559]) assert.equal(askOwner(a), 'inner', a.title);
  assert.equal(askOwner(A.phone), 'user');
  assert.equal(askOwner(A.auth), 'timed');
  assert.equal(askOwner({ kind: 'auth', title: '登录' }), 'timed');
  assert.equal(askOwner({ kind: 'act', title: '点一下批准', url: 'https://x' }), 'timed');
  assert.equal(askOwner({ kind: 'machine', title: '更新', url: 'https://x' }), 'inner', '动电脑端带个说明链接，还是她的');
  assert.equal(askOwner({ kind: 'decision', title: 'post_message 要不要加 kind' }), 'user', '拍板里提到工具名照样是用户的');
});

test('没接上：写给 Awen 的怎么走都到不了用户，次数有上限', () => {
  for (const a of [A.p518, A.p548, A.p559]) {
    const seen: string[] = [];
    let handed = false;
    for (let misses = 1; misses < 50; misses++) {
      const s = missStep(a, { misses, handed });
      seen.push(s.to);
      if (s.to === 'awen') handed = true;
      if (s.to === 'end') break;
    }
    assert.deepEqual(seen, [...Array(INNER.tries).fill('retry'), 'awen', 'end']);
  }
  assert.equal(missStep(A.p559, { misses: 1, spent: true }).to, 'awen', '没有判断轮能看（普通对话）：直接交给聊天里的她');
});

test('没接上：有时效的马上给用户；要用户处理的再叫两次才给', () => {
  assert.equal(missStep(A.auth, { misses: 1 }).to, 'user');
  assert.deepEqual([1, 2, 3].map(misses => missStep(A.phone, { misses }).to), ['retry', 'retry', 'user']);
  assert.equal(missStep(A.phone, { misses: 3, own: true }).to, 'retry');
  assert.equal(missStep(A.phone, { misses: 1, handed: true }).to, 'user');
});

test('她说过会儿再看：不算推回去，没接上再叫的也不算（#537 #559 以前三次就转给用户）', () => {
  const t = new AwenAsks(null);
  t.put('a', awenAskOf({ kind: 'awen_ask', id: 'k', ask: 'machine', title: '重启' }, 's', 't', 0) as AwenAsk);
  for (let i = 0; i < 3; i++) { t.mark('a', 's', 'k', 'held', i, i); t.mark('a', 's', 'k', 'judging', i); }
  const a = t.mark('a', 's', 'k', 'held', 9, 9)!;
  a.retry = true;
  t.mark('a', 's', 'k', 'judging', 9);
  assert.equal(a.bounces, 0);
  assert.equal(a.looks, 3);
  assert.equal(a.retry, undefined);
});

test('收尾没核对清楚：不找用户；留着改动的照旧问', () => {
  const step = (why: string, n = 0, own = false) => closeStep(closeWhy(why), { n, own });
  assert.equal(step(AWEN_ONLY), 'worker');
  assert.equal(step(UNVERIFIED), 'again');
  assert.equal(step(UNVERIFIED, INNER.closeTries), 'stop');
  assert.equal(step('有未合并的改动：proj 2 个没合并的提交'), 'user');
  assert.equal(step('有未合并的改动：x', 0, true), 'again');
  assert.equal(step('未能核对分支：x'), 'again');
  assert.equal(step('未能核对分支：x', INNER.branchTries), 'user');
  assert.ok(closeDelay(0, 60_000) === 60_000 && closeDelay(9, 60_000) === INNER.closeMaxMs);
});

test('Awen 自己没办成的：隔一阵再来一回，有上限', () => {
  const t = { id: 'x', text: '回告反馈人', at: 0, tries: 1, confirm: { id: 'c', at: 0 } };
  const n = todoAgain(t, 1000)!;
  assert.ok(n.notBefore === 1000 + TODO.againMs && n.tries === 0 && !n.confirm);
  assert.equal(todoAgain({ ...n, rounds: TODO.rounds - 1 }, 0), undefined);
});

test('卡片：缺起因、缺选项后果、写着工具名的退回去；后果从原件带', () => {
  assert.match(cardLack({ title: '选哪个', options: ['a', 'b'] }), /why.*effects/s);
  assert.equal(cardLack({ title: '选哪个', why: '你说过', options: ['a', 'b'], effects: ['1', '2'] }), '');
  assert.equal(cardLack({ title: '插手机', why: '要实测', options: ['插好了'] }), '');
  assert.match(cardLack({ title: '用 reply_feedback 回告', why: 'x' }), /工具名/);
  assert.equal(cardLack({ title: '登录', timed: true }), '');
  const src = awenAskOf({ kind: 'awen_ask', id: 'k', ask: 'decision', title: 'q', options: ['a', 'b'], effects: ['甲', '乙'] }, 's', 't', 0) as AwenAsk;
  assert.deepEqual(askEffects({}, src), ['甲', '乙']);
  assert.equal(askEffects({ options: ['c', 'd'] }, src), undefined, '按钮换了，原来的后果对不上');
  const u = userAskFrom(cleanSpec({ from: 'k', why: '为了上线' })!, src, 'awen', 's', 't', 1);
  assert.ok(!('error' in u) && u.why === '为了上线' && u.effects?.length === 2);
});

test('转给用户的原话：带上是哪件事、要做到什么', () => {
  assert.match(directText('插好点按钮', { no: 537, title: '星岛评估', goal: '换不换引擎' }), /插好点按钮[\s\S]*#537 「星岛评估」，要做到：换不换引擎/);
  assert.equal(directText('x', undefined), 'x');
});

test('决策日志的对比口径：认得出 12-23 那几张', () => {
  const n = noiseOf([
    { question: A.p518.title, by: 'direct' }, { question: A.p548.title, by: 'direct' }, { question: A.p559.title, by: 'direct' },
    { question: 'Awen 没办成：反馈 FB-1 用 reply_feedback 回告', by: 'awen' },
    { question: `「盯发版」做完了，收尾前请你看一眼：${AWEN_ONLY}。`, by: 'worker' }, { question: `「上手」做完了，收尾前请你看一眼：${UNVERIFIED}。`, by: 'worker' },
    { question: '谁来合？', by: 'worker', result: 'replied', choice: '啥意思？是online SDK的问题吗？' }, { question: '选哪套？', by: 'worker', result: 'picked', choice: 'A' },
  ]);
  assert.deepEqual(n, { directForwarded: 3, innerRequests: 4, awenFailed: 1, unverifiedClose: 2, userAskedBack: 1 });
});
