// npx tsx --test src/closedue.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endHits, endsNow, endsTask, takenLoop } from './closedue';
import { parseDecision } from './manager';
import { deriveTaskState } from './taskstate';
import { taskStateText } from './secretary';

const T = (no: number, title: string, x = {}): any => ({ id: 'T' + no, no, title, direct: true, status: 'in_progress', sessionIds: ['s' + no], updatedAt: 1, createdAt: 1, generation: 1, ...x });
const LIST = [T(12, '登录页改版'), T(13, '导出报表'), T(524, '放权进度页'), T(526, '上手约好放权')];
const ids = (s: string, touched: string[] = []) => endHits(s, LIST, touched).map(h => h.id + (h.takenBy ? '>' + h.takenBy : ''));

test('认出说的是哪个事项停掉 / 并进哪个', () => {
  for (const [s, want, touched] of [
    ['#524 暂停，放权进度并进 #526 做', ['T524>T526']],
    ['放权进度并进 #526 做', ['T524>T526']],
    ['把 #12 合并到 #13', ['T12>T13']],
    ['合并 #12 到 #13', ['T12>T13']],
    ['12 号由 13 号接手', ['T12>T13']],
    ['#13 已经接手 #12 了', ['T12>T13']],
    ['这个并进 #526 吧', ['T12>T526'], ['T12']],
    ['#12 停掉，#13 继续', ['T12']],
    ['事项 12 不做了', ['T12']],
    ['关掉 #13', ['T13']],
    ['停掉吧', ['T12'], ['T12']],
  ] as [string, string[], string[]?][]) assert.deepEqual(ids(s, touched), want, s);
});
test('只是暂停、提问、说别关、没提到事项的不认', () => {
  for (const s of ['#12 先暂停', '#12 为什么关掉了？', '#12 关了吗', '#12 先别关掉', '#12 不要停掉', '这个弹窗关掉', '#12 接着做', '12 月 13 号不做了', '#12 先别做了，等我回来', '#12 先停掉，明天再说', '#12 先暂停，让 #13 先做', '#12 别让 #13 接手', '#12 不要交给 #13 接手',
    '（待你处理）「#12 停掉还是继续」：继续做']) assert.deepEqual(ids(s), [], s);
  assert.equal(endsTask(undefined, LIST[0], LIST, true), false);
  assert.equal(endsTask('这个不做了', LIST[0], LIST, true), true);
  assert.equal(endsTask('这个不做了', LIST[0], LIST), false);
});

test('要关时核对用的更严：说的就是这个事项本身才算', () => {
  const sure = (s: string, here = true) => endsTask(s, LIST[0], LIST, here, true);
  for (const s of ['#12 停掉', '把 #12 关掉', '这个不用再做了', '停掉吧', '这个横幅不换了，事项停掉吧，不做了', '关掉 #12', '这个并进 #13 吧', '（待你处理）「#12 停掉还是继续」：停掉', '（待你处理）「把 #12 停掉？」：同意']) assert.equal(sure(s), true, s);
  for (const s of ['首页的弹窗不要了', '顺便把那个活动弹窗关掉', '#12 里的自动重试关掉', '#12 的代码合到 #13 的分支']) assert.equal(sure(s), false, s);
});

const CLOSE = '{"action":"none","reason":"并走了","close":{"reason":"并进 #13","taken_by":"#13"}}', KEEP = '{"action":"none","reason":"还有一步没做"}';

test('被接手不显示成暂停；绕回来的认得出；决定里的 close', () => {
  const t = T(12, 'x', { pauseState: { at: 1, stopped: [] }, takenOver: { id: 'T13', no: 13, title: '导出报表', at: 1 } });
  assert.match(deriveTaskState({ now: 2, task: t, workers: [] })!.text, /已由 #13 「导出报表」接手/);
  assert.match(taskStateText(t), /已由 #13 接手（不是暂停）/);
  assert.equal(takenLoop(T(13, ''), t, id => id === 'T13' ? T(13, '') : undefined), true);
  assert.equal(takenLoop(T(1, ''), T(2, ''), () => undefined), false);
  assert.deepEqual(parseDecision(CLOSE).close, { reason: '并进 #13', takenBy: '#13' });
  assert.equal(parseDecision(KEEP).close, undefined);
});

test('暂停着的事项：整句就是不做了 / 并走了才直接关，带别的内容的不关', () => {
  const now = (s: string) => { const h = endsNow(s, LIST[0], LIST); return h && (h.takenBy ?? 'stop'); };
  for (const s of ['这个不做了', '不做了', '停掉吧', '这个事项取消了', '#12 关掉', '关掉这个事项。']) assert.equal(now(s), 'stop', s);
  for (const s of ['这个并进 #526 吧', '不单独做了，并进 #526']) assert.equal(now(s), 'T526', s);
  for (const s of ['放弃旧方案，按新方案继续', '关掉首页弹窗，然后继续', '等 #13 接手后再恢复', '让 #13 一起做接口，这边继续做页面', '放弃旧方案', '关掉首页弹窗', '先不做了', '不做了吗？', '不要停掉', '#13 关掉'])
    assert.equal(now(s), undefined, s);
});
