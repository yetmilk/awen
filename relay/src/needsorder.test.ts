// npx tsx --test src/needsorder.test.ts — 「待你处理」按用户规矩里的优先级排：读规矩、对档、排、存；网页和 list_asks 同一个顺序
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { listAsks, needsItems, type NeedsInput } from './needslist';
import { NeedsOrder, ORDER, orderLines, orderNeeds, parseRule, parseTiers, rankKey, type NeedsOrderDeps } from './needsorder';

const NOW = Date.now(), MIN = 60_000;
const sess = (id: string, ago: number, more: object = {}) => ({ id, title: '会话' + id, projectId: 'mac/p', pending: { kind: 'decision', text: '问' + id, since: NOW - ago * MIN, ...more } });
const card = (id: string, ago: number, more: object = {}) => ({ id, sessionId: '', kind: 'decision', title: id, since: NOW - ago * MIN, state: 'open', by: 'awen', ...more });
const task = (no: number, sid: string) => ({ id: 't' + no, no, title: '事项' + no, direct: true, status: 'in_progress', sessionIds: [sid] });
const data = (o: object) => ({ sessions: [], tasks: [], asks: [], machines: [], reviews: [], chat: [], classes: [], ...o }) as unknown as NeedsInput;

/** 网页那份 needsorder.js 排出来的 */
function page(d: NeedsInput, o: object): string[] {
  const ctx: Record<string, unknown> = { S: { needsOrder: o }, Date, Map };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../public/needsorder.js', import.meta.url), 'utf8'), ctx);
  ctx.items = needsItems(d, NOW).items;
  ctx.now = NOW;
  return Array.from(vm.runInContext('AwenNeedsOrder.sort(items, S.needsOrder, now).map((i) => i.key)', ctx) as string[]);
}
function order(d: NeedsInput, o: { ranks: Record<string, number>; old?: true } = { ranks: {} }) {
  const mine = orderNeeds(needsItems(d, NOW).items, o, NOW).map(i => i.key);
  assert.deepEqual(page(d, o), mine, '网页和 relay 一个顺序');
  assert.deepEqual(listAsks(d, NOW, String, x => orderNeeds(x, o, NOW)).asks.map(a => (/^(s|q|sc|u|uf|pr):/.test(a.id) ? a.id : 'ua:' + a.id)), mine, 'list_asks 也是');
  return mine;
}

test('没写优先级：有时限的在前、越快到期越前，其余新的在前，过期的最后；执行 AI 直接问的和卡片一样算', () => {
  const d = data({
    sessions: [sess('old', 90), sess('new', 1), sess('soon', 50, { expiresAt: NOW + 5 * MIN }), sess('gone', 2, { expiresAt: NOW - MIN })],
    tasks: [task(1, 'old'), task(2, 'new'), task(3, 'soon'), task(4, 'gone')],
    asks: [card('late', 3, { expiresAt: NOW + 60 * MIN }), card('dead', 1, { expiresAt: NOW - 5, state: 'expired' })],
  });
  assert.deepEqual(order(d), ['s:soon', 'ua:late', 's:new', 's:old', 's:gone', 'ua:dead']);
});

test('同一事项有几件：挨着放，位置按最靠前的一件；不属于事项的各排各的', () => {
  const d = data({
    sessions: [sess('a', 60), sess('b', 1)], tasks: [task(1, 'a'), task(2, 'b')],
    asks: [card('free', 0, { url: 'https://x.example' }), card('hot', 30, { sessionId: 'a', taskId: 't1', expiresAt: NOW + 3 * MIN, url: 'https://x.example' })],
  });
  assert.deepEqual(order(d), ['ua:hot', 's:a', 'ua:free', 's:b']);
});

test('有档的按档；同档快到期的在前、其余新的在前（写了等得久的在前就反过来）；没说到的排后面；还没判断的有时限先放最前', () => {
  const asks = [card('t2old', 50), card('t2new', 5), card('t1', 90), card('t2due', 40, { expiresAt: NOW + 9 * MIN }), card('none', 1), card('nonedue', 1, { expiresAt: NOW + MIN }), card('fresh', 0), card('freshdue', 0, { expiresAt: NOW + 30 * MIN })]
    .map((a, i) => ({ ...a, taskId: 'x' + i }));
  const d = data({ asks }), k = Object.fromEntries(needsItems(d, NOW).items.map(i => [i.key.slice(3), rankKey(i)]));
  const ranks = { [k.t2old]: 2, [k.t2new]: 2, [k.t1]: 1, [k.t2due]: 2, [k.none]: 0, [k.nonedue]: 0 };
  const ids = (o: string[]) => o.map(x => x.slice(3));
  assert.deepEqual(ids(order(d, { ranks })), ['freshdue', 't1', 't2due', 't2new', 't2old', 'nonedue', 'fresh', 'none']);
  assert.deepEqual(ids(order(d, { ranks, old: true })), ['freshdue', 't1', 't2due', 't2old', 't2new', 'nonedue', 'none', 'fresh']);
});

test('借来的型号等允许：10 分钟的时限也算', () => {
  const d = data({ sessions: [{ id: 'p', title: 'p', projectId: 'mac/p', peer: { owner: '小林', model: 'm' } }, sess('n', 0)], tasks: [task(1, 'p'), task(2, 'n')], reviews: [{ id: 'r', sessionId: 'p', tool: 'run_test', args: {}, until: NOW + 8 * MIN }] });
  assert.deepEqual(order(d), ['pr:p', 's:n']);
});

test('只挑规矩里像在说先后的行：分行写的编号一起带上，“关于你”不算，明说待你处理的在前', () => {
  const doc = '# 通用\n- 先说结论\n- 一天最多排 5 件\n- 待你处理这样排：\n  1. 客户的事\n  2. 其他\n- 用中文\n\n# 关于你\n- 急性子，优先看重速度\n\n# 项目：官网改版\n- 这个项目的事优先给我看';
  assert.deepEqual(orderLines(doc), ['待你处理这样排：', '1. 客户的事', '2. 其他', '（项目 官网改版）这个项目的事优先给我看']);
  assert.deepEqual(orderLines('- 用中文回复\n- 默认终点：上线'), []);
});

test('她答得不对的不认', () => {
  assert.equal(parseRule('不知道', ['a']), undefined);
  assert.deepEqual(parseRule('{"from":[9],"tiers":["x"]}', ['a']), undefined, '说不出哪一行：再问');
  assert.deepEqual(parseRule('{"from":[],"tiers":[]}', ['a']), { tiers: [], from: [] }, '规矩里没说');
  assert.deepEqual(parseRule('```json\n{"from":[1],"tiers":["x"," "],"same":"old","by_day":true}\n```', ['a']), { tiers: ['x'], from: ['a'], old: true, byDay: true });
  assert.deepEqual([...parseTiers('{"items":[{"id":1,"tier":2},{"id":2,"tier":9},{"id":7,"tier":1},{"id":3,"tier":0}]}', 3, 2)], [[0, 2], [2, 0]]);
  assert.deepEqual([...parseTiers('{"items":[{"id":1,"card":"按钮写"通过"和"要改"","tier":1},{"id":2,"card":"x","tier":2}]}', 2, 2)], [[0, 1], [1, 2]], '原话里的引号弄坏了 JSON 也认得出');
});

/** 假的 Awen：rules 照 read 答，items 按标题里的字对档 */
function rig(o: { doc: string; needs: NeedsInput; read?: (rules: { id: number; text: string }[]) => object; tier?: (x: Record<string, string>) => number; dir?: string | null; today?: () => string }) {
  const s = { ...o, asked: [] as Record<string, any>[], changes: 0, now: NOW, reply: undefined as undefined | (() => Promise<string> | undefined) };
  const deps: NeedsOrderDeps = {
    dir: o.dir ?? null, doc: () => s.doc, needs: () => s.needs, fmt: (_a, ms) => new Date(ms).toISOString(), today: () => s.today?.() ?? '2026-12-24', now: () => s.now, changed: () => { s.changes++; },
    ask: (_a, raw) => {
      const q = JSON.parse(raw);
      s.asked.push(q);
      if (s.reply) return s.reply();
      return Promise.resolve(JSON.stringify(q.items ? { items: q.items.map((x: Record<string, string>) => ({ id: x.id, tier: s.tier!(x) })) } : s.read!(q.rules)));
    },
  };
  return { s, no: new NeedsOrder(deps), deps };
}
const titles = (r: ReturnType<typeof rig>) => orderNeeds(needsItems(r.s.needs, NOW).items, r.no.view('u'), NOW).map(i => (i.kind === 'uask' ? i.a.title : i.key));
const three = () => data({ asks: [card('客户催报价', 30), card('上线点头', 20), card('周报选题', 1)].map((a, i) => ({ ...a, taskId: 'x' + i })) });

test('没写先后的一次都不问；写了的读一次、对一次，之后不变就不再问；改规矩后顺序跟着变，删掉回默认', async () => {
  const r = rig({ doc: '- 用中文', needs: three(), read: rules => ({ from: [1], tiers: rules[0].text.includes('客户第一') ? ['客户', '其他'] : ['上线', '其他'] }), tier: x => (x.title.includes(/客户/.test(r.s.doc) ? '客户' : '上线') ? 1 : 2) });
  await r.no.step('u');
  assert.equal(r.s.asked.length, 0);
  assert.deepEqual(titles(r), ['周报选题', '上线点头', '客户催报价']);
  r.s.doc = '- 用中文\n- 待你处理里客户第一';
  await r.no.step('u'); await r.no.step('u'); await r.no.step('u');
  assert.equal(r.s.asked.length, 2, '读规矩一次、对档一次');
  assert.ok(r.s.asked[1].items.every((x: object) => !('by' in x) && !('recommend' in x)), '谁提的、推荐哪个不给她：会被当成有人在等');
  assert.equal(r.s.changes, 1, '一起换上，只变一次');
  assert.deepEqual(titles(r), ['客户催报价', '周报选题', '上线点头']);
  // 别的规矩变了不重新问
  r.s.doc += '\n- 回复短一点';
  await r.no.step('u');
  assert.equal(r.s.asked.length, 2);
  r.s.doc = '- 待你处理先看上线的';
  await r.no.step('u');
  assert.deepEqual(titles(r), ['上线点头', '周报选题', '客户催报价']);
  r.s.doc = '- 用中文';
  await r.no.step('u');
  assert.deepEqual(titles(r), ['周报选题', '上线点头', '客户催报价']);
});

test('只问新挂的、内容变了的；跨天只在档里说到日期时重新对；存盘重启不重问', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'needsorder-'));
  let day = '2026-12-24', byDay = false;
  const r = rig({ doc: '- 待你处理按优先级：客户，其他', needs: three(), dir, today: () => day, read: () => ({ from: [1], tiers: ['客户', '其他'], by_day: byDay }), tier: x => (x.title.includes('客户') ? 1 : 2) });
  await r.no.step('u');
  r.s.needs.asks.push({ ...card('客户要发票', 0), taskId: 'x9' } as never);
  await r.no.step('u');
  assert.deepEqual(r.s.asked.at(-1)!.items.map((x: { title: string }) => x.title), ['客户要发票']);
  r.s.needs.asks[1].title = '客户要上线';
  await r.no.step('u');
  assert.deepEqual(r.s.asked.at(-1)!.items.map((x: { title: string }) => x.title), ['客户要上线']);
  const n = r.s.asked.length;
  day = '2026-12-25';
  await r.no.step('u');
  assert.equal(r.s.asked.length, n);
  const again = new NeedsOrder(r.deps);
  assert.deepEqual(again.view('u'), r.no.view('u'));
  await again.step('u');
  assert.equal(r.s.asked.length, n, '重启后不重问');
  byDay = true; r.s.doc += '，当天截止的先';
  await r.no.step('u');
  const m = r.s.asked.length;
  day = '2026-12-26';
  await r.no.step('u');
  assert.equal(r.s.asked.length, m + 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('没答成、答漏了、电脑不在线：照默认顺序，不丢件，隔一阵再试；规矩改了马上重来；一天有上限', async () => {
  const r = rig({ doc: '- 待你处理按优先级：客户，其他', needs: three(), read: () => ({ from: [1], tiers: ['客户', '其他'] }), tier: x => (x.title.includes('客户') ? 1 : 2) });
  const dflt = ['周报选题', '上线点头', '客户催报价'];
  r.s.reply = () => Promise.resolve('');
  await r.no.step('u'); await r.no.step('u');
  assert.equal(r.s.asked.length, 1, '没到点不重试');
  assert.deepEqual(titles(r), dflt);
  r.s.reply = () => undefined;
  r.s.now += ORDER.retryMs + 1;
  await r.no.step('u');
  assert.deepEqual(titles(r), dflt);
  r.s.reply = undefined;
  r.s.now += ORDER.retryMs + 1; // 没有电脑的不算一次没成：一分钟后就再试
  await r.no.step('u');
  assert.deepEqual(titles(r), ['客户催报价', '周报选题', '上线点头']);
  // 新挂的一件没答成：已经排好的不动
  r.s.needs.asks.push({ ...card('新来的', 0), taskId: 'x8' } as never);
  r.s.reply = () => Promise.reject(new Error('断了'));
  await r.no.step('u');
  assert.equal(titles(r).length, 4);
  assert.equal(titles(r)[0], '客户催报价');
  // 换了规矩又没读成：不照旧规矩排
  r.s.doc = '- 待你处理先看上线的';
  r.s.now += 3600_000;
  r.s.reply = () => Promise.resolve('');
  await r.no.step('u');
  assert.equal(titles(r)[0], '新来的');
  r.s.reply = undefined;
  r.s.doc = '- 待你处理先看客户的';
  await r.no.step('u');
  assert.equal(titles(r)[0], '客户催报价', '规矩又改了不用等');
  const n = r.s.asked.length;
  for (let i = 0; i < ORDER.perDay + 20; i++) { r.s.needs.asks[0].title = '客户 ' + i; r.s.now += 3600_000; await r.no.step('u'); }
  assert.ok(r.s.asked.length <= ORDER.perDay + 1 && r.s.asked.length > n);
});

test('有一件老答不上：不耽误新挂的，自己到点再试', async () => {
  const r = rig({ doc: '- 待你处理按优先级：客户，其他', needs: three(), read: () => ({ from: [1], tiers: ['客户', '其他'] }), tier: x => (x.title === '上线点头' ? 99 : x.title.includes('客户') ? 1 : 2) });
  await r.no.step('u');
  await r.no.step('u');
  assert.deepEqual(r.s.asked.map(q => q.items?.length ?? 0), [0, 3, 1], '漏答的当场只补问那一件，没到点不再问');
  r.s.needs.asks.push({ ...card('客户要发票', 40), taskId: 'x9' } as never);
  await r.no.step('u');
  assert.deepEqual(r.s.asked.at(-1)!.items.map((x: { title: string }) => x.title), ['客户要发票']);
  assert.deepEqual(titles(r), ['客户催报价', '客户要发票', '周报选题', '上线点头']);
  await r.no.step('u');
  assert.equal(r.s.asked.length, 4);
  r.s.now += ORDER.retryMs + 1;
  await r.no.step('u');
  assert.deepEqual(r.s.asked.at(-1)!.items.map((x: { title: string }) => x.title), ['上线点头']);
});
