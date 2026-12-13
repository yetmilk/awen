// 秘书聊天顶上的事项看板（public/board.js，网页脚本）：分组、一句人话、上次看之后的变化
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/board.js');
const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx);
const B = ctx.AwenBoard;
/** vm 里出来的对象 / 数组换成本地的（deepStrictEqual 会比原型） */
const J = (x: unknown) => JSON.parse(JSON.stringify(x));

test('分组：已停 > 等你 > 在干活 > 在等条件 > 观察中 > 做完；按 relay 算的状态分', () => {
  assert.deepEqual(J(B.GROUPS.map((g: any) => g.key)), ['stopped', 'ask', 'running', 'waiting', 'observing', 'done']);
  assert.deepEqual(J(B.GROUPS.filter((g: any) => g.open).map((g: any) => g.key)), ['stopped', 'ask']);
  assert.equal(B.groupOf(null), null);
  assert.equal(B.groupOf({ kind: 'stopped', reason: 'idle' }), 'stopped');
  assert.equal(B.groupOf({ kind: 'working' }), 'running');
  assert.equal(B.groupOf({ kind: 'observing' }), 'observing');
  assert.equal(B.groupOf({ kind: 'waiting', on: 'user' }), 'ask');
  assert.equal(B.groupOf({ kind: 'waiting', on: 'close' }), 'done');
  assert.equal(B.groupOf({ kind: 'waiting', on: 'resource' }), 'waiting');
  assert.equal(B.groupOf({ kind: 'waiting', on: 'parked' }), 'waiting');
  // 旧 relay 没给状态时的退回分法
  assert.equal(B.group({ closed: true, needs: true }), null);
  assert.equal(B.group({ needs: true, done: true, stuck: true }), 'ask');
  assert.equal(B.group({ done: true, stuck: true }), 'done');
  assert.equal(B.group({ stuck: true }), 'stopped');
  assert.equal(B.group({}), 'running');
});

test('状态那一句：{d} 按现在的时间换成时长，{t} 换成时:分', () => {
  const now = 1_800_000_000_000;
  const b = { kind: 'waiting', on: 'resource', text: '工人「X」排队等资源：内存不够，已等 {d}', since: now - 12 * 60_000 };
  assert.equal(B.stateLine(b, now, () => ''), '工人「X」排队等资源：内存不够，已等 12 分钟');
  assert.equal(B.stateLine(b, now + 60 * 60_000, () => ''), '工人「X」排队等资源：内存不够，已等 1 小时');
  assert.equal(B.stateLine({ kind: 'stopped', text: '工人「X」 {t} 做完，负责 AI 未收尾', since: now, at: now }, now, () => '01:49'), '工人「X」 01:49 做完，负责 AI 未收尾');
  assert.equal(B.stateLine(null, now, () => ''), '');
  assert.equal(B.stateLine({ ...b, since: now - 20_000 }, now, () => ''), '工人「X」排队等资源：内存不够，已等不到 1 分钟');
});

test('签名：换组、现状更新、换问题算变化；同样的状态不算', () => {
  const t = { id: 'a', statusAt: 1 };
  // 已停换了原因算变化；在干活里换了工人不算
  assert.notEqual(B.sig({ ...t, board: { key: 'stopped:idle:w1' } }, 'stopped'), B.sig({ ...t, board: { key: 'stopped:unfollowed:w1' } }, 'stopped'));
  assert.equal(B.sig({ ...t, board: { key: 'working::w1' } }, 'running'), B.sig({ ...t, board: { key: 'working::lead' } }, 'running'));
  assert.equal(B.sig(t, 'running'), B.sig({ ...t }, 'running'));
  assert.notEqual(B.sig(t, 'running'), B.sig(t, 'stopped'));
  assert.notEqual(B.sig(t, 'running'), B.sig({ ...t, statusAt: 2 }, 'running'));
  assert.notEqual(B.sig({ ...t, awaiting: { since: 1 } }, 'ask'), B.sig({ ...t, awaiting: { since: 2 } }, 'ask'));
});

test('一句人话：取整句，不在句子中间切；后面还有就标 more', () => {
  assert.deepEqual(J(B.gist('')), { text: '', more: false });
  assert.deepEqual(J(B.gist('看板做完了。')), { text: '看板做完了', more: false });
  const g = B.gist('**后端**接口已经改好。下一步：等你确认要不要上线；然后部署到线上。', 30);
  assert.equal(g.text, '后端接口已经改好。下一步：等你确认要不要上线；');
  assert.equal(g.more, true);
  // 第一句就很长：整句给（网页单行省略），不硬切
  const long = '这是一句非常非常长的没有任何标点符号的现状描述一直写下去超过了上限';
  assert.equal(B.gist(long, 10).text, long);
  assert.equal(B.gist(long, 10).more, true);
  assert.equal(B.gist('- 第一点\n- 第二点', 60).text, '第一点 第二点');
});

test('上次看之后的变化：第一次不标；新增和变了的标“新”；看过后记下并清掉已经不在的', () => {
  const items = [{ id: 'a', sig: '1' }, { id: 'b', sig: '1' }];
  assert.equal(B.load(null), null);
  assert.equal(B.load('坏的'), null);
  assert.deepEqual(J(B.fresh(null, items)), []);
  const seen = B.baseline(items);
  assert.deepEqual(J(B.fresh(seen, items)), []);
  const now = [{ id: 'a', sig: '2' }, { id: 'b', sig: '1' }, { id: 'c', sig: '1' }];
  assert.deepEqual(J(B.fresh(seen, now)), ['a', 'c']);
  // 只看了 a（c 在折叠的组里没看）：a 不再新，c 还是新；不在看板上的旧记录去掉
  const after = B.mark({ ...seen, gone: 'x' }, now, ['a']);
  assert.deepEqual(J(after), { a: '2', b: '1' });
  assert.deepEqual(J(B.fresh(after, now)), ['c']);
});
