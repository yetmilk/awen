// 外部接入的通用能力：按外部编号去重 / 更新、标处理完 / 撤回、只留底、超长截断、限流（inbox.ts 的 push、inboxtokens.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INBOX, Inbox, clip, inboxSection, type PushInput } from './inbox';
import { InboxTokens, TOKENS } from './inboxtokens';
import { dayLeft } from './inboxhub';

const T0 = Date.UTC(2026, 11, 22, 8, 0);
const P = (x: Partial<PushInput>): PushInput => ({ via: 'hook', trust: 'external', source: '工单', tokenId: 'tkA', ...x });
const st = (ib: Inbox, id: string, open = false) => ib.view(ib.get('a', id)!, { askOpen: () => open }).status;
/** Awen 看一轮，写个去向 */
function look(ib: Inbox, id: string, now: number, o: { kind: string; ref?: string } = { kind: 'note' }) {
  ib.begin('a', [id], 'r' + now, 'd', now);
  ib.mark('a', id, { ...o, text: '看了' }, now + 1);
  return ib.end('a', [id], true, now + 2);
}

test('同一个编号重推不多一条；不带编号的照旧每次一条', () => {
  const ib = new Inbox(null);
  const a = ib.push('a', P({ key: '1', text: '登录打不开' }), T0);
  assert.equal(a.result, 'added');
  assert.equal(ib.push('a', P({ key: '1', text: '登录打不开' }), T0 + 1).result, 'duplicate');
  assert.equal(ib.push('a', P({ key: '1' }), T0 + 2).result, 'duplicate', '没写的字段算没变');
  ib.push('a', P({ text: 'x' }), T0 + 3);
  ib.push('a', P({ text: 'x' }), T0 + 4);
  assert.equal(ib.list('a').length, 3);
});

test('内容变了更新原条目：攒着的不往后拖；看过的重新攒批再交一次，告诉她是更新', () => {
  const ib = new Inbox(null);
  const { item } = ib.push('a', P({ key: '1', title: 'T', text: '旧' }), T0);
  assert.equal(ib.push('a', P({ key: '1', text: '新' }), T0 + 60_000).result, 'updated');
  assert.equal(item.text, '新');
  assert.equal(item.title, 'T', '没写的不动');
  assert.equal(ib.dueAt('a', 'external', T0), T0 + INBOX.extQuietMs);
  assert.ok(!item.updated, '她还没看过，不算更新');
  look(ib, item.id, T0 + 300_000);
  assert.equal(st(ib, item.id), 'note');
  assert.equal(ib.push('a', P({ key: '1', text: '新' }), T0 + 400_000).result, 'duplicate');
  assert.equal(st(ib, item.id), 'note', '重推不翻出来');
  ib.push('a', P({ key: '1', text: '更新的' }), T0 + 500_000);
  assert.equal(st(ib, item.id), 'wait');
  assert.equal(ib.dueAt('a', 'external', T0), T0 + 500_000 + INBOX.extQuietMs);
  const s = inboxSection([item], () => 't', (t) => `<<${t}>>`, true);
  assert.match(s, /你看过之后来源更新了/);
  assert.match(s, /你之前写的去向：note：看了/);
  look(ib, item.id, T0 + 900_000);
  assert.ok(!item.updated);
  assert.throws(() => ib.push('a', P({ key: '1', title: '', text: '' }), T0), /至少留一个/);
  assert.equal(item.text, '更新的', '被拒的不改');
});

test('她正在看的时候来了更新 / 处理完：这一轮结束再定', () => {
  const ib = new Inbox(null);
  const { item: x } = ib.push('a', P({ key: '1', text: '旧' }), T0);
  ib.begin('a', [x.id], 'r', 'd', T0 + 1);
  ib.push('a', P({ key: '1', text: '新' }), T0 + 2);
  assert.equal(x.state, 'run');
  ib.mark('a', x.id, { kind: 'archive', text: '不用管' }, T0 + 3); // 看的是旧内容
  assert.equal(ib.end('a', [x.id], true, T0 + 4), false, '不立刻叫，重新攒');
  assert.equal(x.state, 'wait');
  assert.equal(x.updated, true);
  ib.begin('a', [x.id], 'r2', 'd', T0 + 5);
  assert.equal(ib.push('a', P({ key: '1', state: 'done' }), T0 + 6).result, 'done');
  assert.equal(x.state, 'run');
  ib.end('a', [x.id], true, T0 + 7);
  assert.equal(x.state, 'arch', '没写去向也不再催');
});

test('标处理完 / 撤回：归档、能重复标；明确写 open 才重新打开', () => {
  const ib = new Inbox(null);
  const { item: x } = ib.push('a', P({ key: '1', text: 'x' }), T0);
  assert.equal(ib.push('a', P({ key: '1', state: 'done' }), T0 + 1).result, 'done');
  assert.equal(st(ib, x.id), 'arch');
  assert.equal(ib.dueAt('a', 'external', T0), undefined, '不叫她了');
  assert.equal(ib.push('a', P({ key: '1', state: 'done' }), T0 + 2).result, 'duplicate');
  assert.equal(ib.push('a', P({ key: '1', text: 'x' }), T0 + 3).result, 'duplicate', '迟到的重推不打开');
  assert.equal(ib.push('a', P({ key: '1', text: 'y' }), T0 + 4).result, 'updated');
  assert.equal(x.state, 'arch', '只更新内容');
  assert.equal(ib.push('a', P({ key: '1', text: 'y', state: 'open' }), T0 + 5).result, 'reopened');
  assert.equal(x.state, 'wait');
  assert.equal(ib.push('a', P({ key: '1', state: 'withdrawn' }), T0 + 6).result, 'withdrawn');
  assert.match(x.outcomes.at(-1)!.text, /撤回/);
  const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as { code: string }).code; } };
  assert.equal(code(() => ib.push('a', P({ key: '没推过', state: 'done' }), T0)), 'not_found');
  assert.equal(code(() => ib.push('a', P({ state: 'done' }), T0)), 'key_required');
});

test('只认自己令牌的编号', () => {
  const ib = new Inbox(null);
  const { item: x } = ib.push('a', P({ key: '1', text: 'A 的' }), T0);
  assert.throws(() => ib.push('a', P({ tokenId: 'tkB', key: '1', state: 'done' }), T0), /没推过/);
  assert.equal(ib.push('a', P({ tokenId: 'tkB', key: '1', text: 'B 的' }), T0).result, 'added');
  assert.equal(x.text, 'A 的');
  assert.equal(x.state, 'wait');
});

test('处理完时她挂的待办还开着：再交一次收掉，只交一次；只留底的不叫', () => {
  const ib = new Inbox(null);
  const { item: x } = ib.push('a', P({ key: '1', text: 'x' }), T0);
  look(ib, x.id, T0 + 1, { kind: 'todo', ref: 'td1' });
  ib.push('a', P({ key: '1', state: 'done' }), T0 + 10, () => true);
  assert.equal(x.state, 'wait');
  assert.match(inboxSection([x], () => 't', String, true), /来源那边已经处理了，你之前给它挂的还没收尾/);
  ib.begin('a', [x.id], 'r', 'd', T0 + 20);
  ib.end('a', [x.id], true, T0 + 21, () => true);
  assert.equal(x.state, 'arch');
  const q = ib.push('a', P({ key: '2', text: 'x' }), T0).item;
  look(ib, q.id, T0 + 1, { kind: 'todo', ref: 'td2' });
  ib.push('a', P({ key: '2', state: 'done', quiet: true }), T0 + 10, () => true);
  assert.equal(q.state, 'arch');
});

test('只留底：收下、更新、重新打开都不叫；你点让她看才叫；切过去时攒着的也不叫了', () => {
  const ib = new Inbox(null);
  const { item: x } = ib.push('a', P({ key: '1', text: 'x', quiet: true }), T0);
  assert.equal(st(ib, x.id), 'keep');
  ib.push('a', P({ key: '1', text: 'y', quiet: true }), T0 + 1);
  assert.equal(st(ib, x.id), 'keep');
  ib.push('a', P({ key: '1', state: 'done', quiet: true }), T0 + 2);
  ib.push('a', P({ key: '1', state: 'open', quiet: true }), T0 + 3);
  assert.equal(st(ib, x.id), 'keep');
  assert.equal(ib.dueAt('a', 'external', T0), undefined);
  ib.redo('a', x.id);
  assert.equal(st(ib, x.id), 'wait');
  const y = ib.push('a', P({ text: '攒着的' }), T0).item;
  const z = ib.push('a', P({ tokenId: 'tkB', text: '别的来源' }), T0).item;
  ib.quietSource('a', 'tkA', T0);
  assert.deepEqual([x, y, z].map((i) => st(ib, i.id)), ['wait', 'keep', 'wait'], '你点过立即看的、别的来源的不受影响');
});

test('文件：一样的算重复，换了的删掉旧的；重启后编号还在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inboxpush-'));
  const ib = new Inbox(dir);
  const f = (s: string) => [{ name: 'a.txt', data: Buffer.from(s) }];
  const { item: x } = ib.push('a', P({ key: '1', files: f('one') }), T0);
  const old = ib.filePath('a', x.files[0])!;
  assert.equal(ib.push('a', P({ key: '1', files: f('one') }), T0).result, 'duplicate');
  assert.equal(ib.push('a', P({ key: '1', files: f('two') }), T0).result, 'updated');
  assert.ok(!fs.existsSync(old));
  assert.equal(fs.readFileSync(ib.filePath('a', x.files[0])!, 'utf8'), 'two');
  const again = new Inbox(dir);
  assert.equal(again.push('a', P({ key: '1', files: f('two') }), T0).result, 'duplicate');
  again.push('a', P({ key: '1', text: '留字', files: [] }), T0);
  assert.equal(again.list('a')[0].files.length, 0, '写空数组就是清掉');
  // 正在看时来源处理完、relay 重启：不再叫
  const b = again.list('a')[0];
  again.begin('a', [b.id], 'r', 'd', T0);
  again.push('a', P({ key: '1', state: 'done' }), T0);
  assert.equal(new Inbox(dir).get('a', b.id)!.state, 'arch');
});

test('来源处理完以后你让她重看：听你的，出错照样重试，重启也不归档', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inboxpush-'));
  const ib = new Inbox(dir);
  const { item: x } = ib.push('a', P({ key: '1', text: 'x' }), T0);
  ib.push('a', P({ key: '1', state: 'done' }), T0 + 1);
  ib.redo('a', x.id, T0 + 2);
  ib.begin('a', [x.id], 'r', 'd', T0 + 3);
  assert.equal(new Inbox(dir).get('a', x.id)!.state, 'wait', '重启');
  assert.equal(ib.end('a', [x.id], false, T0 + 4), true, '出错再交');
  look(ib, x.id, T0 + 5, { kind: 'ask', ref: 'k' });
  assert.equal(st(ib, x.id, true), 'ask');
  assert.equal(ib.push('a', P({ key: '1', state: 'done' }), T0 + 9).result, 'duplicate');
  assert.equal(st(ib, x.id, true), 'ask');
});

test('空文件不冲掉原来的；只留底的一直在更新就不清；重看时文件等送到', () => {
  const ib = new Inbox(null);
  const day = 864e5;
  const { item: x } = ib.push('a', P({ key: '1', quiet: true, files: [{ name: 'a.txt', data: Buffer.from('one') }] }), T0);
  assert.equal(ib.push('a', P({ key: '1', quiet: true, files: [{ name: 'a.txt', data: Buffer.alloc(0) }] }), T0).result, 'duplicate');
  assert.equal(x.files.length, 1);
  ib.push('a', P({ key: '1', quiet: true, text: '还在' }), T0 + 29 * day);
  ib.trim('a', T0 + 31 * day);
  assert.ok(ib.get('a', x.id));
  ib.redo('a', x.id, T0 + 31 * day);
  assert.equal(ib.due('a', T0 + 31 * day + 1, 'd').ext.length, 0, '文件还没送到');
  x.files[0].line = '- 文件 `/x`';
  assert.equal(ib.due('a', T0 + 31 * day + 2, 'd').ext.length, 1);
  ib.trim('a', T0 + 90 * day);
  assert.ok(ib.get('a', x.id), '攒着的不清');
});

test('重启：看的时候来源处理完了、她挂过东西的再交一次；更新后被归档的也再交', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inboxpush-'));
  const ib = new Inbox(dir);
  const a = ib.push('a', P({ key: '1', text: 'x' }), T0).item, b = ib.push('a', P({ key: '2', text: 'x' }), T0).item;
  ib.begin('a', [a.id, b.id], 'r', 'd', T0);
  ib.mark('a', a.id, { kind: 'todo', ref: 'td', text: '记了' }, T0 + 1);
  ib.push('a', P({ key: '1', state: 'done' }), T0 + 2);
  ib.push('a', P({ key: '2', text: 'y' }), T0 + 2);
  ib.mark('a', b.id, { kind: 'archive', text: '不用管' }, T0 + 3);
  const again = new Inbox(dir);
  assert.deepEqual([again.get('a', a.id)!.state, again.get('a', a.id)!.collect], ['wait', true]);
  assert.deepEqual([again.get('a', b.id)!.state, again.get('a', b.id)!.updated], ['wait', true]);
});

test('超长：截短、说清截了什么；重推同样的还算重复', () => {
  const long = '字'.repeat(INBOX.textMax + 5);
  const c = clip(P({ key: '1', text: long, title: 'x'.repeat(201) }));
  assert.deepEqual(c.truncated.sort(), ['text', 'title']);
  assert.equal(c.input.text!.length, INBOX.textMax);
  assert.match(c.input.text!, /原文 20005 字/);
  assert.deepEqual(clip(P({ text: '短' })).truncated, []);
  const ib = new Inbox(null);
  ib.push('a', c.input, T0);
  assert.equal(ib.push('a', clip(P({ key: '1', text: long, title: 'x'.repeat(201) })).input, T0).result, 'duplicate');
});

test('令牌：只留底开关、限流几秒后再试、重推退回每天的条数', () => {
  const tk = new InboxTokens(null);
  const { token, view: v } = tk.create('a', '工单', T0);
  assert.equal(tk.verify(token)!.quiet, false, '默认叫');
  assert.throws(() => tk.setQuiet('b', v.id, true), /没有这个令牌/);
  tk.setQuiet('a', v.id, true);
  assert.equal(tk.verify(token)!.quiet, true);
  assert.equal(tk.list('a')[0].quiet, true);
  for (let i = 0; i < TOKENS.perMinute; i++) tk.hit(v.id, T0, 'd');
  assert.deepEqual([tk.hit(v.id, T0 + 15_000, 'd')!.code, tk.hit(v.id, T0 + 15_000, 'd')!.retryAfter], ['rate_minute', 45]);
  for (let i = TOKENS.perMinute; i < TOKENS.perDay; i++) tk.hit(v.id, T0 + Math.floor(i / 30) * 60_000, 'd');
  const late = T0 + 3600_000;
  assert.deepEqual([tk.hit(v.id, late, 'd', 777)!.code, tk.hit(v.id, late, 'd', 777)!.retryAfter], ['rate_day', 777]);
  tk.refund(v.id);
  assert.equal(tk.hit(v.id, late, 'd'), undefined);
  assert.equal(tk.list('a')[0].count, TOKENS.perDay);
  assert.equal(dayLeft(Date.UTC(2026, 11, 22, 15, 59, 0), 'Asia/Shanghai'), 60);
});

test('接入说明里的数字和代码里的一致', () => {
  const doc = fs.readFileSync(new URL('../public/inbox-api.md', import.meta.url), 'utf8');
  for (const s of [`最多 ${INBOX.textMax} 字`, `最多 ${INBOX.titleMax} 字`, `最多 ${INBOX.fromMax} 字`, `最多 ${INBOX.urlMax} 字`, `最多 ${INBOX.keyMax} 字`, `最多 ${INBOX.filesMax} 个`,
    `单个最大 ${INBOX.fileMax / 1024 / 1024}MB`, `每分钟 ${TOKENS.perMinute} 次`, `每天 ${TOKENS.perDay} 条`, `最多留 ${INBOX.maxItems} 条`, `${INBOX.archKeepMs / 864e5} 天没有更新`]) assert.ok(doc.includes(s), s);
});
