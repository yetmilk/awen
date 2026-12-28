// 我的代表：谁能进来、能干什么、重启和判断途中的变化（通道和模型用假的，真的链路见 test/e2e-delegate*.mjs）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Delegates, parseVerdict, type DelegateDeps } from './delegates';
import { parseEvent, type InMsg } from './feishu';
import { headBatch, nowBatch } from './workqueue';

const wait = (ms = 15) => new Promise(r => setTimeout(r, ms));
function rig(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlg-')), over: Partial<DelegateDeps> = {}) {
  const x = { dir, said: [] as string[], opened: [] as any[], told: [] as string[], paused: [] as string[], looked: [] as any[], asks: [] as any[], accepted: 0,
    task: { title: '加导出', closed: false, state: '正在做' }, tellAs: 'sent' as 'sent' | 'held' | 'paused' | 'offline', input: undefined as any,
    judge: async (_: any): Promise<any> => ({ action: 'reply', reply: '好' }), say: (_: InMsg) => {}, d: undefined as unknown as Delegates };
  x.d = new Delegates(dir, {
    channel: (_r, on) => { x.say = on; return { stop() {}, state: () => ({ state: 'on' }), reply: async (_id: string, t: string) => void x.said.push(t), image: async () => {}, file: async (_i: string, n: string) => void x.said.push('file:' + n), nameOf: async (u: string) => u } as any; },
    judge: async (_a, i) => { x.input = i; const v = await x.judge(i); return v && JSON.stringify(v); },
    projects: () => ['官网改版', '订单系统'], open: (_r, _t, s) => { x.opened.push(s); return 'T' + x.opened.length; }, lookup: (...a) => void x.looked.push(a),
    tell: (_r, _t, s) => { if (x.tellAs === 'sent' || x.tellAs === 'held') x.told.push(s); return x.tellAs; },
    accept: () => { x.accepted++; return 'done'; }, task: () => x.task, askUser: (_r, p) => void x.asks.push(p), unask: () => {}, pause: (_a, id) => void x.paused.push(id), changed: () => {}, ...over,
  }, 20);
  return x;
}
const make = (x: ReturnType<typeof rig>, p = {}) => x.d.create('acc', { appId: 'cli_0123456789abcdef', appSecret: 'sec', projects: ['官网改版'], who: 'all', ...p });
let n = 0;
const msg = (text: string, o: Partial<InMsg> = {}): InMsg => ({ id: 'm' + ++n, uid: '小林', text, ...o });
const OPEN = { action: 'open', project: '官网改版', title: '加导出', reply: '好' };

test('先问用户：没同意不干活，同意后接着办那句；不用了的不再问', async () => {
  const x = rig(), id = make(x, { who: 'ask' });
  x.judge = async () => OPEN;
  x.say(msg('加个导出')); await wait();
  assert.equal(x.opened.length, 0); assert.equal(x.asks.length, 1);
  x.d.person('acc', id, '小林', 'allow'); await wait();
  assert.equal(x.opened.length, 1);
  x.d.person('acc', id, '小林', 'deny');
  assert.deepEqual(x.paused, ['T1']);
  x.say(msg('再来')); await wait();
  assert.equal(x.asks.length, 1); assert.equal(x.opened.length, 1);
});

test('没放开的项目、只回答的代表：模型说开也开不了', async () => {
  const x = rig(), id = make(x);
  x.judge = async () => ({ ...OPEN, project: '订单系统' });
  x.say(msg('改订单')); await wait();
  assert.equal(x.opened.length, 0);
  x.d.set('acc', id, { mode: 'answer' });
  x.judge = async () => OPEN;
  x.say(msg('加导出')); await wait();
  assert.equal(x.opened.length, 0);
});

test('她在听的时候把人移出、停用：不开事项', async () => {
  for (const how of ['drop', 'off']) {
    const x = rig(), id = make(x);
    x.judge = async () => { how === 'drop' ? x.d.person('acc', id, '小林', 'drop') : x.d.set('acc', id, { on: false }); return OPEN; };
    x.say(msg('加导出')); await wait();
    assert.equal(x.opened.length, 0, how);
  }
});

test('判断途中重启：起来后接着处理，只开一个事项、话不记两遍', async () => {
  const a = rig(); make(a);
  a.judge = () => new Promise(() => {});
  a.say(msg('加导出')); await wait();
  const b = rig(a.dir); b.judge = async () => OPEN;
  b.d.start(); await wait(60);
  assert.equal(b.opened.length, 1);
  assert.equal(b.input.history.length, 0);
  const c = rig(a.dir); c.judge = async () => OPEN;
  c.d.start(); await wait(60);
  assert.equal(c.opened.length, 0);
});

test('暂停、离线时说的：存着，能送了再送', async () => {
  const x = rig(); make(x);
  x.judge = async () => OPEN;
  const m = msg('加导出'); x.say(m); await wait();
  x.judge = async () => ({ action: 'tell', reply: '好' });
  x.tellAs = 'paused'; x.say(msg('要带表头', { root: m.id })); await wait();
  x.tellAs = 'offline'; x.say(msg('用中文列名', { root: m.id })); await wait();
  assert.match(x.said.at(-1)!, /没连上/);
  x.d.tick(); assert.deepEqual(x.told, []);
  x.tellAs = 'sent'; x.d.tick(); x.d.tick();
  assert.deepEqual(x.told, ['要带表头\n用中文列名']);
});

test('电脑连上后先说了新话：旧话排在前面一起送，不会后到', async () => {
  const x = rig(); make(x);
  x.judge = async () => OPEN;
  const m = msg('加导出'); x.say(m); await wait();
  x.judge = async () => ({ action: 'tell', reply: '好' });
  x.tellAs = 'offline'; x.say(msg('用红色', { root: m.id })); await wait();
  x.tellAs = 'sent'; x.say(msg('不，用蓝色', { root: m.id })); await wait();
  x.d.tick();
  assert.deepEqual(x.told, ['用红色\n不，用蓝色']);
});

test('重启后马上来的新消息：不和重放的一起处理两遍', async () => {
  const a = rig(); make(a);
  a.judge = () => new Promise(() => {});
  a.say(msg('旧的', { uid: '小王' })); await wait();
  const b = rig(a.dir); b.judge = async () => { await wait(60); return OPEN; };
  b.d.start(); b.say(msg('新的', { direct: true })); await wait(250);
  assert.equal(b.opened.length, 2);
});

test('同一话题开第二件：关了照样告诉他，上一件的状态不带过来', async () => {
  const x = rig(); make(x);
  x.judge = async () => OPEN;
  const m = msg('加导出'); x.say(m); await wait();
  x.task.closed = true; x.d.tick(); await wait();
  x.say(msg('再加个筛选', { root: m.id })); await wait();
  assert.equal(x.opened.length, 2);
  x.task.closed = false; x.d.tick();
  x.task.closed = true; x.d.tick(); await wait();
  assert.equal(x.said.filter(t => /已经结束/.test(t)).length, 2);
});

test('等他看结果时：没听成的话不当返工；关了的事项说一次，再说可以不报错', async () => {
  const x = rig(); make(x);
  x.judge = async () => OPEN;
  const m = msg('加导出'); x.say(m); await wait();
  x.d.ofTask('acc', 'T1')!.topic.review = { summary: 'x' };
  x.judge = async () => undefined;
  x.say(msg('谢谢', { root: m.id })); await wait();
  assert.equal(x.told.length, 0);
  x.task.closed = true;
  x.d.tick(); x.d.tick(); await wait();
  assert.equal(x.said.filter(t => /已经结束/.test(t)).length, 1);
  x.judge = async () => ({ action: 'accept', reply: '好' });
  x.say(msg('可以', { root: m.id })); await wait();
  assert.equal(x.accepted, 0);
  assert.match(x.said.at(-1)!, /已经结束/);
  assert.doesNotMatch(x.said.join(), /没弄成/);
});

test('网页看不到 App Secret；改回要同意的，自动进来的人要重新同意', async () => {
  const x = rig(), id = make(x);
  x.say(msg('在吗')); await wait();
  assert.doesNotMatch(JSON.stringify(x.d.views('acc')), /"sec"|appSecret|inbox/);
  assert.equal(x.d.views('acc')[0].people.length, 1);
  x.d.set('acc', id, { who: 'ask' });
  assert.equal(x.d.views('acc')[0].people.length, 0);
  assert.deepEqual(x.d.views('别人'), []);
});

test('飞书事件：@ 自己去掉、单聊标出来、机器人发的不收', () => {
  const ev = (o: any, type = 'user') => ({ sender: { sender_type: type, sender_id: { open_id: 'ou_a' } }, message: { message_id: 'om', message_type: 'text', content: JSON.stringify({ text: '@_user_1 加导出' }), mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '代表' }], ...o } });
  assert.equal(parseEvent(ev({ chat_type: 'group' }), 'ou_bot')!.text, '加导出');
  assert.equal(parseEvent(ev({ chat_type: 'p2p' }), 'ou_bot')!.direct, true);
  assert.equal(parseEvent(ev({ chat_type: 'p2p' }, 'app'), 'ou_bot'), undefined);
});

test('她的回答认不出来就算没听成', () => {
  assert.equal(parseVerdict('嗯'), undefined);
  assert.equal(parseVerdict('{"action":"deploy"}'), undefined);
  assert.equal(parseVerdict('{"action":"reply"}'), undefined);
});

test('排队：发起人的话不和用户的合成一条', () => {
  const q = (id: string, source?: any) => ({ id, text: id, at: 1, ...(source ? { source } : {}) }) as any;
  assert.deepEqual(headBatch([q('a', 'delegate'), q('b')]).map(x => x.id), ['a']);
  assert.deepEqual(nowBatch([q('a', 'delegate'), q('b'), q('c', 'delegate')]).map(x => x.id), ['a', 'c']);
});
