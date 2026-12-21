// 秘书记得的偏好与约定（prefs.ts / prefhub.ts）：去重 / 取代、确认 / 忽略、控量、不重复问、90 天提示、后台提炼的时机和结果。
// npx tsx --test src/prefs.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrefItem, SessionEvent, SessionEventBody } from '../../shared/protocol';
import { supToolAllowed } from '../../shared/protocol';
import { PREFS, actPref, addPref, applyExtract, askBlocked, buildExtractPrompt, cleanTopic, extractDue, needsCompaction, prefsSection, relevance, selectPrefs, staleIds } from './prefs';
import { MemoryStore } from './memory';
// import { PrefHub } from './prefhub';

const DAY = 24 * 3600_000;
/** 互不相像的一句话（第 i 条） */
const uniq = (i: number, n = 12) => Array.from({ length: n }, (_, k) => String.fromCharCode(0x4e00 + i * 37 + k)).join('');
const NOW = 1000 * DAY;

test('cleanTopic：空的归其他、旧的分段名能用、去掉标点', () => {
  assert.equal(cleanTopic(''), '其他');
  assert.equal(cleanTopic('其它'), '其他');
  assert.equal(cleanTopic('你'), '关于你');
  assert.equal(cleanTopic('项目: Awen'), '项目：Awen');
  assert.equal(cleanTopic('## 部署。'), '部署');
});

test('addPref：说法差不多的合并（刷新时间），已确认的输入把待确认的升为已确认', () => {
  const list: PrefItem[] = [];
  const a = addPref(list, { text: '部署前不用再问我，直接部署', topic: '部署', status: 'pending', source: 'extract' }, NOW);
  assert.equal(a.result, 'added');
  assert.equal(list[0].status, 'pending');
  const b = addPref(list, { text: '部署前不用再问我，直接部署吧', topic: '部署', status: 'confirmed', source: 'user' }, NOW + 1000);
  assert.equal(b.result, 'merged');
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'confirmed');
  assert.equal(list[0].at, NOW + 1000);
  assert.throws(() => addPref(list, { text: '  ', status: 'confirmed', source: 'user' }, NOW));
});

test('addPref：矛盾的以新的为准，旧的标“已被取代”不删；自动提炼的确认了才取代', () => {
  const list: PrefItem[] = [];
  const old = addPref(list, { text: '回复用英文', topic: '回复风格', status: 'confirmed', source: 'user' }, NOW).item;
  // 你说的：马上取代
  const n = addPref(list, { text: '回复改用中文，简短', topic: '回复风格', status: 'confirmed', source: 'user', replaces: old.id }, NOW + 1).item;
  assert.equal(old.status, 'superseded');
  assert.equal(old.supersededBy, n.id);
  assert.equal(list.length, 2);
  // 自动提炼的：先待确认，确认了才取代
  const p = addPref(list, { text: '回复写详细一点，带例子', topic: '回复风格', status: 'pending', source: 'extract', replaces: n.id }, NOW + 2).item;
  assert.equal(n.status, 'confirmed');
  assert.equal(p.replaces, n.id);
  actPref(list, p.id, 'confirm', NOW + 3);
  assert.equal(n.status, 'superseded');
  assert.equal(p.status, 'confirmed');
  assert.equal(p.replaces, undefined);
});

test('addPref：你说过不用记的，自动提炼 / Awen 问的不再加回来；你自己说记住的重新算数', () => {
  const list: PrefItem[] = [];
  const x = addPref(list, { text: '每天早上汇报一次进展', topic: '汇报', status: 'pending', source: 'extract' }, NOW).item;
  actPref(list, x.id, 'ignore', NOW);
  assert.equal(x.status, 'declined');
  assert.equal(addPref(list, { text: '每天早上汇报一次进展', status: 'pending', source: 'extract' }, NOW + 1).result, 'declined');
  assert.equal(list.length, 1);
  const r = addPref(list, { text: '每天早上汇报一次进展', status: 'confirmed', source: 'user' }, NOW + 2);
  assert.equal(r.result, 'merged');
  assert.equal(x.status, 'confirmed');
});

test('actPref：置顶只能已确认的、编辑就算确认、删除清掉指向它的 replaces、保留刷新时间', () => {
  const list: PrefItem[] = [];
  const a = addPref(list, { text: '先不要动数据库', topic: '项目：X', status: 'pending', source: 'extract' }, NOW).item;
  assert.throws(() => actPref(list, a.id, 'pin', NOW));
  actPref(list, a.id, 'edit', NOW + 1, { text: 'X 项目先不要动数据库表结构', topic: '数据库' });
  assert.equal(a.status, 'confirmed');
  assert.equal(a.text, 'X 项目先不要动数据库表结构');
  assert.equal(a.topic, '数据库');
  actPref(list, a.id, 'pin', NOW);
  assert.equal(a.pinned, true);
  const b = addPref(list, { text: '可以改数据库了，随便改', status: 'pending', source: 'extract', replaces: a.id }, NOW).item;
  actPref(list, a.id, 'delete', NOW);
  assert.equal(list.length, 1);
  assert.equal(b.replaces, undefined);
  b.at = NOW - 100 * DAY;
  actPref(list, b.id, 'keep', NOW);
  assert.equal(b.at, NOW);
  assert.throws(() => actPref(list, 'nope', 'delete', NOW), /找不到/);
});

test('selectPrefs：只带已确认的；先置顶，再相关的；不超过字数 / 条数；相关的算命中', () => {
  const list: PrefItem[] = [];
  addPref(list, { text: '待确认的不带', status: 'pending', source: 'extract' }, NOW);
  for (let i = 0; i < 40; i++) addPref(list, { text: uniq(i, 30), topic: `主题${i}`, status: 'confirmed', source: 'user' }, NOW + i);
  const dep = addPref(list, { text: '部署前不用问我', topic: '部署', status: 'confirmed', source: 'user' }, NOW - DAY).item;
  const pin = addPref(list, { text: '回复简短', topic: '回复风格', status: 'confirmed', source: 'user' }, NOW - 2 * DAY).item;
  actPref(list, pin.id, 'pin', NOW);
  const sel = selectPrefs(list, '帮我把这个部署一下');
  assert.ok(sel.items.length <= PREFS.injectItems);
  assert.ok(sel.items.reduce((n, p) => n + p.text.length + p.topic.length + 4, 0) <= PREFS.injectChars);
  assert.equal(sel.items[0].id, pin.id, '置顶的在最前');
  assert.equal(sel.items[1].id, dep.id, '和这一轮话题相关的其次（虽然旧）');
  assert.ok(sel.hits.includes(dep.id));
  assert.ok(sel.omitted > 0);
  assert.ok(!sel.items.some((p) => p.status !== 'confirmed'));
  assert.ok(relevance(dep, '部署') >= 2);
  assert.equal(relevance(dep, ''), 0);
});

test('prefsSection：按主题分组；有工具的一轮带 id 和用法，负责 AI 那边不带 id', () => {
  const list: PrefItem[] = [];
  const a = addPref(list, { text: '部署前不用问我', topic: '部署', status: 'confirmed', source: 'user' }, NOW).item;
  const sel = selectPrefs(list);
  const withTools = prefsSection(sel, { tools: true });
  assert.match(withTools, new RegExp(`\\[p:${a.id}\\]`));
  assert.match(withTools, /propose_pref/);
  assert.match(withTools, /- 部署：/);
  const lead = prefsSection(sel);
  assert.doesNotMatch(lead, /\[p:/);
  assert.doesNotMatch(lead, /propose_pref/);
  assert.match(prefsSection(selectPrefs([])), /还没有/);
});

test('askBlocked：同一句（记着的 / 拒过的 / 在等确认的）、同主题拒过或问过的都不再问', () => {
  const list: PrefItem[] = [];
  assert.equal(askBlocked(list, '部署前不用问我', '部署'), undefined);
  const a = addPref(list, { text: '部署前不用问我', topic: '部署', status: 'pending', source: 'ask' }, NOW).item;
  assert.match(askBlocked(list, '部署前不用问我了', '其他')!, /在等用户确认/);
  assert.match(askBlocked(list, '上线流程按我说的来', '部署')!, /已经问过/);
  actPref(list, a.id, 'ignore', NOW);
  assert.match(askBlocked(list, '部署前不用问我', '其他')!, /不用记/);
  assert.match(askBlocked(list, '上线流程按我说的来', '部署')!, /不用记/);
  assert.equal(askBlocked(list, '回复简短', '回复风格'), undefined);
});

test('staleIds：90 天没命中的已确认条目（置顶的不算）', () => {
  const list: PrefItem[] = [];
  const a = addPref(list, { text: '很久以前的偏好一条', status: 'confirmed', source: 'user' }, NOW - 91 * DAY).item;
  const b = addPref(list, { text: '置顶的老偏好一条', status: 'confirmed', source: 'user' }, NOW - 91 * DAY).item;
  actPref(list, b.id, 'pin', NOW);
  addPref(list, { text: '最近的偏好一条', status: 'confirmed', source: 'user' }, NOW - DAY);
  addPref(list, { text: '待确认的老条目', status: 'pending', source: 'extract' }, NOW - 200 * DAY);
  assert.deepEqual(staleIds(list, NOW), [a.id]);
});

test('extractDue：20 条 / 停下来 10 分钟 / 要合并（一天一次）；失败后隔一阵', () => {
  const base = { now: NOW, meta: {}, compact: false };
  assert.equal(extractDue({ ...base, newCount: 0 }), false);
  assert.equal(extractDue({ ...base, newCount: 5, lastUserAt: NOW - 60_000 }), false, '正在聊');
  assert.equal(extractDue({ ...base, newCount: 5, lastUserAt: NOW - PREFS.extractIdleMs }), true, '停下来 10 分钟');
  assert.equal(extractDue({ ...base, newCount: PREFS.extractEvery, lastUserAt: NOW }), true, '够 20 条');
  assert.equal(extractDue({ ...base, newCount: 0, compact: true }), true);
  assert.equal(extractDue({ ...base, newCount: 0, compact: true, meta: { compactAt: NOW - 3600_000 } }), false);
  assert.equal(extractDue({ ...base, newCount: 30, meta: { failAt: NOW - 60_000 } }), false);
});

test('applyExtract：new 待确认、明确说记住的（原话里真有）直接确认、same 刷新、replace 确认后才取代、merges 合并同主题', () => {
  const list: PrefItem[] = [];
  const old = addPref(list, { text: '回复用英文', topic: '回复风格', status: 'confirmed', source: 'user' }, NOW - DAY).item;
  const dep = addPref(list, { text: '部署前不用问我', topic: '部署', status: 'confirmed', source: 'user' }, NOW - 10 * DAY).item;
  const msgs = [
    { seq: 10, ts: NOW - 5000, text: '以后回复都用中文吧' },
    { seq: 11, ts: NOW - 4000, text: '记住：X 项目先不要动数据库' },
    { seq: 12, ts: NOW - 3000, text: '部署的事照旧，不用问' },
    { seq: 13, ts: NOW - 2000, text: '这个按钮改成红色' },
  ];
  const r = applyExtract(
    list,
    {
      items: [
        { text: '回复用中文', topic: '回复风格', action: 'replace', ref: old.id, msg: 1 },
        { text: 'X 项目先不要动数据库', topic: '项目：X', action: 'new', msg: 2, explicit: true },
        { text: '部署前不用问', topic: '部署', action: 'same', ref: dep.id, msg: 3 },
        { text: '按钮是红色的', topic: '界面', action: 'new', msg: 4, explicit: true }, // 模型说 explicit，原话里没有“记住”：不算
        { text: '', action: 'new' },
        'garbage',
      ],
    },
    msgs,
    NOW,
  );
  assert.deepEqual(r, { added: 3, merged: 1, replaced: 1, confirmed: 1, compacted: 0 });
  const zh = list.find((p) => p.text === '回复用中文')!;
  assert.equal(zh.status, 'pending');
  assert.equal(zh.replaces, old.id);
  assert.equal(zh.sourceAt, NOW - 5000);
  assert.equal(old.status, 'confirmed', '自动提炼的不能直接顶掉你确认过的');
  assert.equal(list.find((p) => p.text === 'X 项目先不要动数据库')!.status, 'confirmed');
  assert.equal(list.find((p) => p.text === '按钮是红色的')!.status, 'pending');
  assert.equal(dep.at, NOW);
  // 合并：只合并已确认、没置顶的，至少两条
  const a = addPref(list, { text: '测试先跑单元测试', topic: '测试', status: 'confirmed', source: 'user' }, NOW).item;
  const b = addPref(list, { text: '测试要补新用例覆盖', topic: '测试', status: 'confirmed', source: 'user' }, NOW).item;
  const c = applyExtract(list, { items: [], merges: [{ ids: [a.id, b.id], text: '测试：先跑单元测试，补新用例', topic: '测试' }, { ids: [a.id], text: '只有一条' }] }, [], NOW);
  assert.equal(c.compacted, 1);
  assert.equal(a.status, 'superseded');
  assert.equal(b.status, 'superseded');
  const m = list.find((p) => p.source === 'merge')!;
  assert.equal(m.status, 'confirmed');
  assert.equal(a.supersededBy, m.id);
});

test('needsCompaction / buildExtractPrompt', () => {
  const list: PrefItem[] = [];
  for (let i = 0; i < PREFS.injectItems + 1; i++) addPref(list, { text: uniq(i), status: 'confirmed', source: 'user' }, NOW);
  assert.equal(needsCompaction(list), true);
  assert.equal(needsCompaction(list.slice(0, 3)), false);
  const p = buildExtractPrompt({ now: NOW, tz: 'Asia/Taipei', msgs: [{ seq: 1, ts: NOW, text: '以后都用中文' }], list, compact: true, history: true });
  assert.match(p, /\[1\] .*以后都用中文/);
  assert.match(p, /merges/);
  assert.match(p, /第一次/);
  assert.match(p, new RegExp(`\\[${list[0].id}\\] 已确认`));
});
