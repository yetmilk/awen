// npx tsx --test src/needslist.test.ts — list_asks 和用户「待你处理」页列的一样：拿网页 needsItems 的原代码对着跑
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { listAsks, needsItems, notCard, type NeedsInput } from './needslist';

const read = (f: string) => fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const APP = read('app.js');
/** 从 app.js 里原样抠出一个顶层函数 / 箭头函数 */
function cutFn(name: string): string {
  const at = APP.search(new RegExp(`^(function ${name}\\(|const ${name} = )`, 'm'));
  assert.ok(at >= 0, `app.js 里没有 ${name}`);
  const rest = APP.slice(at);
  if (rest.startsWith('function')) return rest.slice(0, rest.indexOf('\n}\n') + 2);
  return rest.slice(0, rest.search(/;( \/\/.*)?\n/) + 1);
}
const SRC = ['pendingSessions', 'quotaUntil', 'autoScheduled', 'quotaWaiting', 'sysWaiting', 'machineOf', 'taskOfSession', 'supChoice', 'SUP_OPTION_TTL', 'supQuestionOpen', 'UPDATE_BUSY', 'outdatedMachines', 'needsItems'].map(cutFn).join('\n');

function page(d: NeedsInput): string[] {
  const S = {
    sessions: new Map(d.sessions.map(s => [s.id, s])), tasks: d.tasks, uasks: d.asks, machines: d.machines, projects: [], updateSeen: new Set(),
    peer: { reviews: d.reviews }, supervisor: { id: 'sup', confirm: d.confirm }, events: new Map([['sup', d.chat]]),
  };
  const ctx: Record<string, unknown> = { S, Date, document: { addEventListener() {} }, AwenAskTab: { list: () => S.uasks }, AwenChatAsk: {} };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('needsfilter.js') + '\n' + SRC + '\n' + read('peerneeds.js').replace("'use strict';", ''), ctx);
  return Array.from(vm.runInContext('needsItems().map((i) => i.key)', ctx) as string[]);
}

const NOW = Date.now();
const data = (o: object) => ({ sessions: [], tasks: [], asks: [], machines: [], reviews: [], chat: [], classes: [], ...o }) as unknown as NeedsInput;
const sess = (id: string, pending: object | undefined, more: object = {}) => ({ id, title: '会话' + id, projectId: 'mac/p', ...(pending ? { pending: { kind: 'decision', text: '选哪个', since: NOW - 1000, ...pending } } : {}), ...more });
const task = (no: number, sid: string, more: object = {}) => ({ id: 't' + no, no, title: '事项' + no, direct: true, status: 'in_progress', sessionIds: [sid], ...more });
const ask = (id: string, sessionId: string, more: object = {}) => ({ id, sessionId, kind: 'decision', title: '卡' + id, since: NOW - 500, state: 'open', by: 'awen', ...more });
const same = (d: NeedsInput, want: string[]) => {
  const mine = needsItems(d, Date.now()).items.map(i => i.key);
  assert.deepEqual(mine, page(d), '和网页列的一样');
  assert.deepEqual([...mine].sort(), [...want].sort());
};

test('执行 AI 直接问的、卡住的都列；归 Awen 的、会自动继续的、暂停和关了的、归档的不列', () => {
  const quotaMac = { id: 'mac', name: 'Mac', claudeAccounts: { profiles: [{ limitedUntil: NOW + 3600_000 }] } };
  same(data({
    machines: [quotaMac],
    sessions: [
      sess('dec', {}), sess('blk', { kind: 'blocked', since: NOW - 9 }), sess('fail', { kind: 'failed' }), sess('off', { kind: 'failed' }, { autoResume: { off: 'exhausted' } }),
      sess('unclear', { kind: 'unreported' }), sess('loose', { kind: 'unreported' }), sess('held', { held: true }), sess('auto', { kind: 'failed' }, { autoResume: { at: NOW } }),
      sess('quota', { kind: 'failed', sys: 'quota' }), sess('until', { kind: 'failed', sys: 'quota', until: NOW + 60_000 }), sess('back', { kind: 'failed', sys: 'quota', until: NOW - 60_000 }),
      sess('else', { kind: 'failed', sys: 'quota' }, { projectId: 'win/p' }), sess('paused', {}), sess('closed', {}), sess('arch', {}, { archivedAt: 1 }), sess('chat', { chatKey: 'k' }), sess('idle', undefined),
    ],
    tasks: [task(1, 'dec'), task(2, 'blk'), task(3, 'unclear'), task(4, 'held'), task(5, 'paused', { pauseState: 'paused' }), task(6, 'closed', { status: 'closed' })],
  }), ['s:dec', 's:blk', 's:fail', 's:off', 's:loose', 's:back', 's:else']);
});

test('同一事项已经在等的，Awen 挂的没时效的那张不重复列；有时效的、系统状态的照列；聊天里的不列', () => {
  const d = data({
    sessions: [sess('a', {}), sess('b', { kind: 'failed', sys: 'restart' }), sess('c', { chatKey: 'k' })], tasks: [task(1, 'a'), task(2, 'b'), task(3, 'c')],
    asks: [ask('dup', 'a'), ask('url', 'a', { url: 'https://x.example' }), ask('own', 'a', { by: undefined }), ask('sys', 'b'), ask('dupc', 'c'), ask('free', ''), ask('chat', '', { chatKey: 'k2' })],
  });
  same(d, ['s:a', 's:b', 'ua:url', 'ua:own', 'ua:sys', 'ua:free']);
  const r = listAsks(d, NOW, String);
  assert.equal(r.count, r.asks.length);
  assert.deepEqual(r.notOnPage?.map(x => x.id), ['dup', 'dupc', 'chat'], '还挂着但页面不单列的，仍然查得到 id');
});

test('系统确认卡、聊天里带按钮问的、借来的型号、电脑更新', () => {
  const m = (seq: number, more: object = {}) => ({ seq, ts: NOW - 1000, kind: 'sup_msg', text: '问' + seq, options: [{ label: '好' }], ...more });
  same(data({
    confirm: { id: 'c', action: 'restart_agent', label: '重启 Mac', at: 5 },
    chat: [m(1), { seq: 2, ts: NOW, kind: 'user', text: '嗯' }, m(3), m(4), { seq: 5, ts: NOW, kind: 'sup_choice', of: 4, index: 0 }, m(6, { ts: NOW - 25 * 3600_000 }), m(7, { options: [{ label: 'x', sessionId: 'a' }] }),
      m(8, { options: [{ label: 'x', together: {} }] }), m(9, { firstRun: {} }), m(10, { quick: { state: 'done' } }), m(11, { quick: { state: 'needs_task' } }), m(12, { quick: { state: 'done' }, options: [{ label: 'x', next: { act: 'open' } }] }),
      m(13), { seq: 14, ts: NOW, kind: 'sup_choice', of: 13, index: 0, watchTask: 't9' }, m(15, { options: undefined })],
    sessions: [sess('p', undefined, { peer: { owner: '小林', model: 'm' } }), sess('q', undefined)], tasks: [task(1, 'p')],
    reviews: [{ id: 'r1', sessionId: 'p', tool: 'run_test', args: {} }, { id: 'r2', sessionId: 'p', tool: 'run_test', args: {} }, { id: 'r3', sessionId: 'q', tool: 'run_test', args: {} }],
    machines: [{ id: 'm1', name: 'A', online: true, outdated: true, selfUpdate: true }, { id: 'm2', name: 'B', online: true, outdated: true, selfUpdate: true, update: { phase: 'fetching', text: '', at: 1 } }, { id: 'm3', name: 'C', update: { phase: 'failed', text: '坏了', at: 1 } }, { id: 'm4', name: 'D', outdated: true, selfUpdate: true }],
  }), ['pr:p', 'sc:5', 'q:3', 'q:11', 'q:12', 'q:13', 'u:all', 'uf:m3']);
});

test('给 Awen 看的内容：哪个事项、问题、按钮、推荐；页面顶上的“以后你定”也带上；不是卡片的改不了', () => {
  const r = listAsks(data({
    sessions: [sess('a', { text: '用哪套？\n两套都能跑', options: ['A', 'B'], brief: { context: '背景', tradeoffs: [], recommend: 'B', why: '' } })], tasks: [task(495, 'a')],
    classes: [{ key: 'k', name: '换图', project: '官网改版', state: 'ask', n: 3, offer: true }, { key: 'z', name: '别的', state: 'ask', n: 1 }],
  }), NOW, () => '10:36');
  assert.deepEqual(r.asks, [{ id: 's:a', by: '执行 AI 停下来直接问用户的', kind: 'decision', title: '用哪套？', task: '#495 事项495', text: '两套都能跑', context: '背景', options: ['A', 'B'], recommend: 'B', since: '10:36', state: '在等用户' }]);
  assert.deepEqual(r.offers, ['项目：官网改版 · 换图']);
  assert.match(notCard('s:a'), /不是挂的卡片/);
  assert.equal(notCard('awen-1'), '');
});
