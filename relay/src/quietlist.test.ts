// “在等”收起来（public/quietlist.js）：一件事项放哪一组、收起来的一行写什么、几点再核对
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/quietlist.js'), 'utf8');
type T = { id: string; status: string };
function load(S: unknown = {}) {
  const ctx: Record<string, unknown> = { S, Date };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  return ctx.AwenQuiet as { where(f: Record<string, unknown>): string; trim(s: string): string; when(at: number, now: number): string; recheck(t: T): { id: string; at: number } | undefined };
}
const wait = (on: string, text = '') => ({ kind: 'waiting', on, text });

test('分组：在跑 / 等你定 / 在盯着 / 已暂停 / 做完', () => {
  const { where } = load();
  assert.equal(where({ board: { kind: 'working' } }), 'run');
  assert.equal(where({ board: { kind: 'working' }, asked: true }), 'run', '在跑、同时挂着卡片的仍算在跑');
  for (const on of ['awen', 'worker', 'resource', 'machine', 'resume', 'merge', 'parked']) assert.equal(where({ board: wait(on) }), 'watch', on);
  assert.equal(where({ board: { kind: 'stopped' } }), 'watch');
  assert.equal(where({ board: { kind: 'observing' } }), 'watch');
  assert.equal(where({ board: wait('parked'), paused: true }), 'paused');
  assert.equal(where({ board: wait('parked'), paused: true, takenOver: true }), 'watch', '别的事项接手的不是你暂停的');
  assert.equal(where({ board: wait('next', '讨论中，等你接着说：两个方案') }), 'paused');
  assert.equal(where({ board: wait('next', '排队等你拍板：选颜色') }), 'watch');
  assert.equal(where({ closed: true, board: { kind: 'working' } }), 'done');
});

test('等你定的：不管待你处理里有没有卡，都归“等你定”', () => {
  const { where } = load();
  assert.equal(where({ board: wait('user'), asked: true }), 'ask');
  assert.equal(where({ board: wait('user') }), 'ask');
  for (const on of ['awen', 'worker', 'next']) assert.equal(where({ board: wait(on), asked: true }), 'ask', 'Awen 挂了卡找你：' + on);
  assert.equal(where({ board: { kind: 'stopped' }, asked: true }), 'ask');
  assert.equal(where({ needs: true, asked: true }), 'ask', '没有看板状态的旧事项');
  assert.equal(where({ needs: true }), 'ask');
  assert.equal(where({ running: true }), 'run');
  assert.equal(where({}), 'paused', '旧事项没在跑：不冒充在跑');
});

test('一行字：去掉给系统看的主语', () => {
  const { trim } = load();
  assert.equal(trim('执行 AI「接入短信」在等：小林给短信模板，已等 2 小时'), '等小林给短信模板，已等 2 小时');
  assert.equal(trim('执行 AI「打包」在等：等打包跑完，已等 5 分钟'), '等打包跑完，已等 5 分钟');
  assert.equal(trim('执行 AI「甲」额度用完，17:48 自动继续'), '额度用完，17:48 自动继续');
  assert.equal(trim('等 Awen 看下一步：改好了'), '等 Awen 看下一步：改好了');
});

test('几点再核对：今天 / 明天 / 日期', () => {
  const { when } = load();
  const now = new Date(2026, 11, 24, 15, 0).getTime();
  assert.equal(when(new Date(2026, 11, 24, 17, 48).getTime(), now), '今天 17:48');
  assert.equal(when(new Date(2026, 11, 25, 0, 5).getTime(), now), '明天 00:05');
  assert.equal(when(new Date(2026, 11, 27, 10, 0).getTime(), now), '12月27日 10:00');
  assert.equal(when(new Date(2027, 0, 2, 10, 0).getTime(), now), '2027年1月2日 10:00');
});

test('复查：只认关了的事项、还没到点的、最近的一个', () => {
  const at = Date.now() + 3600_000;
  const w = (id: string, x: object) => ({ id, kind: 'watch', taskId: 't', ...x });
  const { recheck } = load({ todoMeta: { wakes: [w('late', { at: at + 9 }), w('a', { at }), w('past', { at: 1 }), w('other', { at, taskId: 'x' }), { id: 'n', kind: 'other', taskId: 't', at: at - 5 }] } });
  assert.equal(recheck({ id: 't', status: 'closed' })?.id, 'a');
  assert.equal(recheck({ id: 't', status: 'in_progress' }), undefined, '重新打开了就不写');
  assert.equal(recheck({ id: 'none', status: 'closed' }), undefined);
});

test('左栏：没关闭的事项恰好出现一次；等你定的直接列出来，不折叠', () => {
  const ctx: Record<string, unknown> = {
    S: {}, Date, esc: String, ic: () => '', needsItems: () => [], taskParked: () => false, boardHhmm: String, timeAgo: () => '刚刚',
    taskState: () => ({ dot: 'wait', warn: true, text: '等你决定：选哪套' }), AwenBoard: { stateLine: () => '' },
  };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  const q = ctx.AwenQuiet as { sideHtml(key: string, items: unknown[], cur: string | null, row: (t: T, as?: { tag?: string }) => string): string; ACTIONS: Record<string, (el: unknown) => void> };
  ctx.scheduleShell = () => {};
  const items = ['run', 'ask', 'watch', 'paused', 'ask'].map((k, i) => ({ k, t: { id: `t${i}`, status: 'in_progress' } }));
  const draw = () => q.sideHtml('p', items, null, (t, as) => `[${t.id}${as?.tag ?? ''}]`);
  assert.deepEqual(draw().match(/\[.*?\]/g), ['[t0]', '[t1等你]', '[t4等你]']);
  for (const k of ['watch', 'paused']) q.ACTIONS['quiet-side']({ dataset: { k: `p:${k}` }, getAttribute: () => 'false' });
  assert.deepEqual(draw().match(/\[t\d/g)?.sort(), ['[t0', '[t1', '[t2', '[t3', '[t4']);
});

test('没有看板状态的旧事项：等额度的归“在盯着”，真在问你的才算等你定', () => {
  const ctx: Record<string, unknown> = {
    S: { tasks: [] }, Date, needsItems: () => [], taskParked: () => false, taskWatching: () => false, sysWaiting: (s: { sys?: boolean }) => !!s.sys,
    taskPending: (t: { pend: unknown[] }) => t.pend, taskSessions: () => [], AwenNeedsFilter: { hidden: (s: { held?: boolean }) => !!s.held },
  };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  const of = (...pend: object[]) => (ctx.AwenQuiet as { of(t: object): string }).of({ id: 't', status: 'in_progress', pend });
  assert.equal(of({}), 'ask');
  assert.equal(of({ sys: true }), 'watch');
  assert.equal(of({ held: true }), 'watch');
  assert.equal(of({ sys: true }, {}), 'ask');
  assert.equal(of(), 'paused');
});
