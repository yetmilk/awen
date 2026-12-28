// npx tsx --test src/askwake.test.ts（在 relay 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import { ASKWAKE, arm, askWakeStep, callBlocked, citedRule, cleanMin, remindHint, ruleMinutes, tooSoon, wantsRemind, type AskCard } from './askwake';
import { abilityStep, gapText } from './abilities';
import { starters, choices, defaults, everyone } from './rulelayers';
import { parseDecision } from './manager';
import { processTasks, wakeTasks } from './chatprocess';
import { TodoWakes } from './todowake';
import { UserAsks } from './userasks';
import type { SessionEvent } from '../../shared/protocol';
import type { UserAsk } from '../../shared/userask';

const RULE = '所有要发版的业务叫到号以后要强提醒我；如果「待你处理」我没及时看，可以直接到 Awen 聊天里提醒我。';
const doc = `# 通用\n- 先说结论\n- ${RULE}（12-24）\n\n# 项目：商城\n- 验收超过半小时没看就来聊天叫我\n`;
const now = 1_800_000_000_000;
const card = (o: Partial<UserAsk> = {}): AskCard => {
  const rec: UserAsk = { id: 'a', sessionId: 's', kind: 'act', title: 't', since: now, state: 'open', ...o };
  return { key: 'k' + rec.id, id: rec.id, sessionId: 's', title: rec.title, since: rec.since, rec };
};

test('照抄的规矩：真有才算，带不带日期、少抄一截都认；编的、别的项目的不认', () => {
  assert.equal(citedRule(doc, RULE + '（12-24）', []), RULE);
  assert.equal(citedRule(doc, '如果「待你处理」我没及时看，可以直接到 Awen 聊天里提醒我', []), RULE);
  assert.equal(citedRule(doc, '用户要求每次都来聊天喊他', []), undefined);
  assert.equal(citedRule(doc, '', []), undefined);
  assert.equal(citedRule(doc, '验收超过半小时没看就来聊天叫我', []), undefined);
  assert.ok(citedRule(doc, '验收超过半小时没看就来聊天叫我', ['商城']));
  assert.equal(citedRule(doc, '先说结论', []), undefined, '和提醒无关的规矩不能当依据');
  assert.ok(wantsRemind('10 分钟没点就喊我')); assert.ok(!wantsRemind('把首页改成蓝色'));
});

test('只有产品自带默认条目的账号：引用不了、也不会因此多叫 Awen', () => {
  const all = [...starters.map((k) => choices[k]), ...[...everyone].map((k) => defaults[k]), ...Object.values(defaults), ...Object.values(choices)];
  const d = '# 通用\n' + all.map((x) => `- ${x}`).join('\n');
  for (const x of all) assert.equal(citedRule(d, x, []), undefined);
  assert.equal(remindHint(d, []), false);
  assert.equal(remindHint('# 通用\n- 先说结论\n', []), false);
  assert.ok(remindHint(doc, []));
  assert.ok(remindHint('# 通用\n- ping me in chat if a card is unanswered for 10 minutes\n', []));
});

test('挂叫醒：到点只叫一次；处理了 / 暂停着不叫；次数有上限', () => {
  const c = card(), quiet = { quiet: () => false, look: () => false };
  assert.equal(arm(c.rec, 5, now), undefined);
  assert.deepEqual(askWakeStep([c], now + 4 * ASKWAKE.minuteMs, quiet), []);
  assert.deepEqual(askWakeStep([c], now + 6 * ASKWAKE.minuteMs, { ...quiet, quiet: () => true }), [], '暂停着不叫');
  assert.equal(askWakeStep([c], now + 6 * ASKWAKE.minuteMs, quiet).length, 1);
  assert.equal(askWakeStep([c], now + 60 * ASKWAKE.minuteMs, quiet).length, 0, '叫过就没了');
  let why: string | undefined;
  for (let i = 0; i < ASKWAKE.maxArms; i++) { why = arm(c.rec, 1, now); delete c.rec.wake!.at; }
  assert.match(why!, /不再叫醒/);
  assert.equal(cleanMin(0), undefined); assert.equal(cleanMin('x'), undefined); assert.equal(cleanMin(3.4), 3); assert.equal(cleanMin(1e9), ASKWAKE.maxMin);
});

test('系统直接挂的：规矩像在说提醒才叫她看一次；老卡片不翻出来', () => {
  const look = { quiet: () => false, look: () => true };
  const c = card();
  assert.deepEqual(askWakeStep([c], now, { ...look, look: () => false }), []);
  assert.equal(askWakeStep([c], now, look)[0].why, 'look');
  assert.deepEqual(askWakeStep([c], now + 1000, look), []);
  assert.deepEqual(askWakeStep([card({ since: now - ASKWAKE.lookWithinMs })], now, look), []);
});

test('聊天里喊的上限：同一张、一小时', () => {
  const ev = (key: string, ts: number) => ({ kind: 'sup_msg', seq: 1, ts, text: '', byRule: RULE, askCard: key }) as SessionEvent;
  assert.equal(callBlocked([ev('k', now)], 'k', now), undefined);
  assert.match(callBlocked(Array.from({ length: ASKWAKE.callsPerCard }, () => ev('k', now - 9e6)), 'k', now)!, /这张卡片/);
  assert.match(callBlocked(Array.from({ length: ASKWAKE.callsPerHour }, (_, i) => ev('k' + i, now)), 'z', now)!, /一小时/);
});

test('卡片更新：没换码的留着叫醒，换了码 / 过期再发起的重新算', () => {
  const u = new UserAsks(null), c = card({ code: 'A1' }).rec as UserAsk;
  u.add('x', c); arm(c, 5, now);
  assert.ok(u.add('x', { ...c, wake: undefined, title: '改了标题' } as UserAsk).since);
  const { wake: _, ...plain } = c;
  u.add('y', { ...plain, wake: { at: 9 } });
  assert.equal(u.add('y', { ...plain }).wake?.at, 9);
  assert.equal(u.add('y', { ...plain, code: 'B2' }).wake?.at, undefined);
  assert.ok(u.get('y', 'a')!.wake!.from! > 0, '换了码：从现在重新算');
});

test('叫醒的队列：同一张不重复排；没了的拿掉；跑不成时交回来不丢', () => {
  const w = new TodoWakes(null);
  w.ask('x', { key: 'k', note: 'n', taskId: 't' }, now); w.ask('x', { key: 'k', note: 'n' }, now);
  assert.equal(w.pending('x').length, 1);
  const id = w.pending('x')[0].id, lost: string[] = [];
  assert.ok(w.tick('x', now + 20 * 3600_000, 'Asia/Shanghai'), '电脑离线再久也不丢');
  assert.ok(w.end('x', [id], false, (x) => lost.push(x.ask!))); assert.equal(lost.length, 0);
  w.end('x', [id], false, (x) => lost.push(x.ask!)); assert.deepEqual(lost, ['k']);
  w.ask('x', { key: 'k', note: 'n' }, now); w.dropAsks('x', () => true); assert.equal(w.pending('x').length, 0);
});

test('默认分流不变：这一轮的话还是只进事项页；用户亲口要的进聊天', () => {
  const due = { kind: 'ask', note: '提醒用户', taskId: 't' };
  assert.deepEqual(processTasks({ userMsgs: 0, from: [wakeTasks(due, () => undefined)] }), ['t']);
  assert.deepEqual(wakeTasks({ ...due, user: true }, () => undefined), []);
});

test('判断轮：wake_after_min、rule 能带上；没写就没有', () => {
  const d = parseDecision(`{"action":"none","tell":"叫到号了","rule":"${RULE}","wake_after_min":3,"user_ask":{"title":"点授权"}}`);
  assert.equal(d.wakeAfterMin, 3); assert.equal(d.byRule, RULE); assert.equal(d.tell, '叫到号了');
  assert.equal('wakeAfterMin' in parseDecision('{"action":"none"}'), false);
});

test('记规矩：靠系统机制的先核对；说话习惯直接记；做不到的写清', () => {
  assert.deepEqual(abilityStep({ needs: 'habit', text: '先说结论，别用英文' }), {});
  assert.ok('ask' in abilityStep({ needs: 'system', text: '做完了告诉我' }));
  assert.ok('ask' in abilityStep({ needs: 'habit', text: '10 分钟没点就给我打电话' }), '归错类也兜得住');
  assert.ok('ask' in abilityStep({ text: '给我打电话', support: 'none' }), '没写 gap');
  assert.deepEqual(abilityStep({ text: '给我打电话', support: 'none', gap: '打不了电话' }), { gap: '打不了电话', none: true });
  assert.deepEqual(abilityStep({ text: '到点提醒', support: 'full' }), {});
  assert.match(gapText([{ gap: '打不了电话', none: true }]), /做不到.*打不了电话/);
});

test('规矩写了多久：时间没到先拦一次', () => {
  for (const [r, m] of [['超过半小时没看就叫我', 30], ['5 分钟没处理', 5], ['一个小时没点', 60], ['一小时半没点', 90], ['after 10 minutes', 10], ['没看就叫我', undefined], ['10 分钟没点提醒，2 小时再提醒', 10]] as const) assert.equal(ruleMinutes(r), m, r);
  assert.match(tooSoon('5 分钟没处理', now, now + 1.2 * ASKWAKE.minuteMs)!, /才挂了 1 分钟.*wake_after_min: 4/);
  assert.equal(tooSoon('5 分钟没处理', now, now + 5 * ASKWAKE.minuteMs), undefined);
  assert.equal(tooSoon('没看就叫我', now, now), undefined);
});
