// 决策日志（decisions.ts）。npx tsx --test src/decisions.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { UserAsk } from '../../shared/userask';
import { DecisionLog, askRef, exactOption, handedToUser, mentionedOption, scrub } from './decisions';
import { UserAsks } from './userasks';

const DAY = 86400_000;
const T0 = Date.parse('2026-12-21T04:00:00Z');
const TZ = 'Asia/Shanghai';
const card = (o: Partial<UserAsk> = {}): UserAsk => ({ id: 'a', sessionId: 's1', kind: 'decision', title: '用哪个方案', options: ['方案A', '方案B'], recommend: '方案A', since: T0, state: 'open', by: 'awen', ...o });
const make = (dir: string | null = null) => {
  const c = { now: T0 };
  const log = new DecisionLog(dir, () => ({ project: '订单系统' }), () => c.now);
  const asks = new UserAsks(null);
  asks.log = log.asks;
  return { c, log, asks };
};
const rep = (log: DecisionLog, q = {}) => log.report('u', { from: '2026-12-01', to: '2026-12-31', ...q }, TZ);

test('敏感内容不进日志', () => {
  assert.equal(scrub('打开 https://b.example/auth?x=1，码 AB12 授权', 200, ['AB12']), '打开 [链接]，码 [已隐藏] 授权');
  assert.equal(scrub('验证码：482913 给我'), '验证码：[已隐藏] 给我');
  assert.equal(scrub('密码是test1234'), '密码是[已隐藏]');
  assert.equal(scrub('推送走 ntfy.sh/my-topic 发到 a.b@c.com'), '推送走 [链接] 发到 [邮箱]');
  assert.doesNotMatch(scrub('用 sk-ant-abc123456789 和 Bearer abcdefg'), /abc/);
  assert.equal(scrub('方案A 改 relay/src/server.ts，发版到 1.2.3'), '方案A 改 relay/src/server.ts，发版到 1.2.3');
});

test('评审补的：各种写法的码、问句、复用的 id、她否掉的选项', () => {
  for (const t of ['验证码是：483920', '验证码：483 920', '483920 是验证码', '密码是 P@ssw0rd!', '密码：hunter#22']) assert.doesNotMatch(scrub(t), /483|920|ssw0rd|hunter|22/, t);
  assert.equal(exactOption('直接上线？', ['直接上线', '先灰度']), undefined);
  assert.equal(exactOption('先灰度吗', ['直接上线', '先灰度']), undefined);
  assert.equal(mentionedOption('方案A风险太大，走第二种', ['方案A', '方案B']), undefined);
  assert.equal(mentionedOption('选 ECharts，按流程走', ['ECharts', 'Chart.js']), 'ECharts');
  const { log, asks } = make();
  const d = (o = {}) => log.decided('u', { kind: 'decision', via: 'ask', ref: askRef(card({ id: 'confirm' })), question: '要不要删旧表', options: ['是', '否'], chosen: '否', sessionId: 's1', ...o });
  d();
  asks.add('u', card({ id: 'confirm', title: '要不要发公告', options: ['是', '否'], recommend: undefined }));
  log.answer('u', askRef(card({ id: 'confirm' })), '是？');
  assert.equal(log.list('u')[1].result, 'replied');
  log.userSaid('u', 's1', '是？');
  assert.equal(log.list('u')[0].outcome, undefined, '别的问题的回答不连累');
  asks.remove('u', () => true);
  // 日志读不了不挡正事
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-'));
  fs.mkdirSync(path.join(dir, 'u.jsonl'));
  const bad = make(dir);
  assert.equal(bad.log.live('u', 'x'), undefined);
  bad.asks.add('u', card());
  assert.equal(bad.asks.list('u').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('选项识别：整句才算，否定的不算', () => {
  const o = ['方案A', '方案B', '要', '不要'];
  assert.equal(exactOption('改成方案B吧', o), '方案B');
  assert.equal(exactOption('不要', o), '不要');
  assert.equal(exactOption('方案B 有什么区别', o), undefined);
  assert.equal(mentionedOption('用方案A，规矩里写了', o.slice(0, 2)), '方案A');
  assert.equal(mentionedOption('别用方案B', o.slice(0, 2)), undefined);
  assert.equal(mentionedOption('方案A 比方案B 好', o.slice(0, 2)), undefined);
});

test('卡片：选推荐、选别的、不用了、过期、撤掉、更新不重复', () => {
  const { c, log, asks } = make();
  const put = (id: string, o = {}) => asks.add('u', card({ id, since: c.now, ...o }));
  const answer = (id: string, said: string) => { log.answer('u', askRef(card({ id })), said); asks.remove('u', a => a.id === id); };
  put('1'); put('1', { title: '用哪个方案（改过）' }); answer('1', '方案A');
  put('2'); answer('2', '方案B');
  put('3'); log.close('u', askRef(card({ id: '3' })), 'dismissed'); asks.remove('u', a => a.id === '3');
  put('4', { expiresAt: T0 + 60_000 }); asks.tick('u', T0 + 61_000); asks.remove('u', a => a.id === '4');
  put('5'); asks.remove('u', a => a.id === '5');
  put('6', { kind: 'auth', code: 'ZX81', title: '授权 ZX81' }); answer('6', '我的码是 777888');
  const r = rep(log);
  const { noise, ...need } = r.needUser;
  assert.equal(noise.awenFailed, 0);
  assert.deepEqual(need, { total: 6, picked: 2, dismissed: 1, expired: 1, withdrawn: 1, replied: 1, followedRecommend: '1/2' });
  assert.equal(r.kinds.auth.needUser.total, 1);
  assert.equal(log.list('u')[0].question, '用哪个方案（改过）');
  assert.doesNotMatch(JSON.stringify(log.list('u')), /ZX81|777888/);
});

test('挤掉的、换标识的不漏不重', () => {
  const { log, asks } = make();
  for (let i = 0; i < 6; i++) asks.add('u', card({ id: 'k' + i }));
  assert.equal(log.list('u').filter(r => r.result === 'withdrawn').length, 1);
  log.move('u', askRef(card({ id: 'k5' })), askRef(card({ id: 'x', sessionId: '' })));
  asks.remove('u', a => a.id === 'k5');
  asks.add('u', card({ id: 'x', sessionId: '' }));
  assert.equal(log.list('u').length, 6);
});

test('Awen 定的：明确改选算推翻，说了别的算不确定，没动静的过 7 天算没见推翻', () => {
  const { c, log } = make();
  const d = (sessionId: string, chosen = '用方案A') => log.decided('u', { kind: 'decision', via: 'pending', question: '用哪个方案', options: ['方案A', '方案B'], chosen, basis: '规矩里写了', sessionId })!;
  d('s1'); d('s2'); d('s3'); d('s4', '按常规来'); d('s5');
  log.userSaid('u', 's1', '改成方案B');
  log.userSaid('u', 's2', '进度怎么样，顺便看看样式');
  log.userSaid('u', 's3', '方案A');
  log.userSaid('u', 's4', '方案B');
  assert.deepEqual(log.list('u').map(r => r.outcome), ['overturned', 'uncertain', 'confirmed', 'uncertain', undefined]);
  // 说不准的，后来明确改选了：改成推翻
  log.userSaid('u', 's2', '方案B');
  assert.equal(log.list('u')[1].outcome, 'overturned');
  const a = rep(log).awenDecided;
  assert.equal(a.total, 5);
  assert.equal(a.overturnedRate, '40%');
  assert.equal(a.overturnedRateIfUncertainCounted, '60%');
  assert.equal((a as Record<string, unknown>).watching, 1);
  c.now += 8 * DAY;
  log.userSaid('u', 's5', '方案B'); // 太久以后说的不算冲它来的
  assert.equal((rep(log).awenDecided as Record<string, unknown>).no_sign, 1);
});

test('同一个问题后来又问到用户：选得不一样算推翻；别的问题、刚回答的那句不连累', () => {
  const { log, asks } = make();
  log.decided('u', { kind: 'decision', via: 'ask', ref: askRef(card({ id: 'q' })), question: '用哪个方案', options: ['方案A', '方案B'], chosen: '方案A', sessionId: 's1' });
  log.decided('u', { kind: 'decision', via: 'pending', question: '要不要录视频', options: ['录', '不录'], chosen: '不录', sessionId: 's1' });
  asks.add('u', card({ id: 'q' }));
  log.answer('u', askRef(card({ id: 'q' })), '方案B');
  log.userSaid('u', 's1', '方案B');
  assert.deepEqual(log.list('u').filter(r => r.who === 'awen').map(r => r.outcome), ['overturned', undefined]);
});

test('后台改的设置：改回原样算推翻，改成第三种说不准，自己又改的不算', () => {
  const { log } = make();
  const d = (ref: string, before: string, chosen: string) => log.decided('u', { kind: 'config', via: 'config', ref, question: ref, before, chosen });
  d('model:manager', '跟聊天一样（claude-opus-5-5）', 'gpt-6.2-sol'); d('model:voice', 'x', 'y'); d('switch_machine', 'Mac', 'PC'); d('switch_machine', 'PC', 'NUC');
  log.userConfig('u', { 'model:manager': '跟聊天一样（claude-fable-5-2）', 'model:voice': 'z', switch_machine: 'NUC' });
  assert.deepEqual(log.list('u').map(r => r.outcome), ['overturned', 'uncertain', 'replaced', undefined]);
});

test('存盘：重启还在、账号隔离、写坏一行不影响别的、只追加', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-'));
  try {
    const a = make(dir);
    a.asks.add('u', card()); a.asks.add('v', card({ title: '别人的' }));
    a.log.answer('u', askRef(card()), '方案B');
    fs.appendFileSync(path.join(dir, 'u.jsonl'), '{"id":"断');
    const b = make(dir);
    assert.equal(b.log.list('u').length, 1);
    assert.equal(b.log.list('u')[0].choice, '方案B');
    assert.equal(b.log.list('v')[0].question, '别人的');
    b.asks.add('u', card({ id: 'z' }));
    assert.equal(make(dir).log.list('u').length, 2);
    // 重启后挂着的已经不在了：收掉
    b.log.sweep('u', () => 'withdrawn');
    assert.equal(b.log.list('u')[1].result, 'withdrawn');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('按天 / 周分、参数检查、回看规矩带哪些', () => {
  const { c, log, asks } = make();
  asks.add('u', card({ id: '1' })); log.answer('u', askRef(card({ id: '1' })), '方案B');
  c.now += 7 * DAY;
  asks.add('u', card({ id: '2', since: c.now })); asks.remove('u', a => a.id === '2');
  log.decided('u', { kind: 'stuck', via: 'pending', question: 'q', chosen: 'c', sessionId: 's' });
  const r = rep(log, { by: 'week', limit: 1 });
  assert.deepEqual(r.periods!.map(p => [p.period, p.needUser.total, p.awenDecided.total]), [['2026-12-21 起的一周', 1, 0], ['2026-12-28 起的一周', 1, 1]]);
  assert.equal(r.records.length, 1);
  assert.equal(r.matched, 3);
  assert.equal(rep(log, { kind: 'stuck' }).needUser.total, 0);
  assert.throws(() => rep(log, { from: '昨天' }), /YYYY-MM-DD/);
  assert.throws(() => rep(log, { kind: 'x' }), /kind/);
  const h = log.forHabits('u', T0 - 1, String) as Record<string, unknown>[];
  assert.deepEqual(h.map(x => x.who), ['user', 'awen'], '撤掉的不带');
  assert.equal(h[0].userChose, '方案B');
  assert.equal(h[0].recommended, '方案A');
});

test('让执行 AI 接着做、同时挂了卡片：转给用户拍板的不算 Awen 定的', () => {
  const ask = { kind: 'decision', options: ['开做', '先看方案'] };
  assert.equal(handedToUser(ask, undefined), false);
  assert.equal(handedToUser(ask, { kind: 'decision', options: ['换了说法'] }), true);
  assert.equal(handedToUser(ask, { options: ['先看方案', '别的'] }), true);
  assert.equal(handedToUser(ask, { kind: 'auth', options: ['我已授权'] }), false, '问题她答了，只是另要授权');
  assert.equal(handedToUser({ kind: 'blocked' }, { kind: 'act' }), true);
});
