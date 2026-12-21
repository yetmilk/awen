// 用户此刻的状态（userhere.ts 的 report / stateLines / resultFacts）：每台设备在哪一页、前台后台锁屏、在哪打字、最后操作，聊天读到哪
import assert from 'node:assert/strict';
import test from 'node:test';
import { HERE, UserHere, cleanState, resultFacts, type Names } from './userhere';

const hm = (ts: number) => `t${ts}`;
const names: Names = { task: id => ({ T1: '结掉工单' } as Record<string, string>)[id], session: id => ({ s1: '工人甲' } as Record<string, string>)[id] };

test('清洗上报：只认识的字段，不收文字内容', () => {
  const c = cleanState({ page: { name: 'task', id: 'T1', evil: 'x' }, front: true, device: 'android-app', typing: { box: 'task-reply', id: 's1', taskId: 'T1', text: '秘密' }, ago: 1000, extra: 'y' }, 'web');
  assert.deepEqual(c.page, { name: 'task', id: 'T1' });
  assert.equal(c.device, 'android-app');
  assert.deepEqual(c.typing, { box: 'task-reply', id: 's1', taskId: 'T1', since: 0 });
  assert.ok(!JSON.stringify(c).includes('秘密'), '不收内容');
  const d = cleanState({ page: { name: '<script>' }, device: 'pc', typing: { box: 'xx' }, app: 'locked', ago: -5 }, 'mobile-web');
  assert.equal(d.page.name, 'other');
  assert.equal(d.device, 'mobile-web', '不认识的设备用连接时 UA 判断的');
  assert.equal(d.typing?.box, 'other');
  assert.equal(d.front, false, '锁屏不算前台');
  assert.equal(d.ago, 0);
});

test('几台设备：页面、前台后台锁屏、打字、最后操作，标着几点的数据', () => {
  const u = new UserHere();
  const phone = {}, pc = {};
  u.report(phone, 'a', { page: { name: 'task', id: 'T1' }, front: true, device: 'android-app', typing: { box: 'task-reply', id: 's1', taskId: 'T1' }, ago: 0 }, 'web', 1000);
  u.report(pc, 'a', { page: { name: 'chat' }, front: false, device: 'web', ago: 400 }, 'web', 900);
  u.report({}, 'b', { page: { name: 'chat' }, front: true, device: 'web', ago: 0 }, 'web', 900);
  const l = u.stateLines('a', names, hm, 1200, { lastSeq: 9, unread: 2 });
  assert.equal(l[0], '用户此刻（t1200 的数据）：');
  assert.match(l[1], /^- 安卓 App：在前台，开着事项「结掉工单」\[task:T1\]的页面（t1000 起）；正在事项「结掉工单」里回复工人「工人甲」的框里打字（t1000 起，还没发出去）；最后操作 t1000/);
  assert.match(l[2], /^- 电脑网页：网页不在前台（t900 起），停在Awen 聊天；最后操作 t500/);
  assert.match(l[3], /最后一次操作：t1000（安卓 App）/);
  assert.match(l[4], /Awen 聊天：还有 2 条消息用户没看过/);
  assert.ok(!l.join('').includes('账号 b'), '别的账号不混进来');
  assert.equal(u.typingIn('a', 'T1', 1200), true);
  assert.equal(u.typingIn('b', 'T1', 1200), false);
  assert.match(u.facts('a', 'T1', hm, 1200).join('\n'), /正在这个事项里打字回复（安卓 App，t1000 起，还没发出去）/);
});

test('锁屏、切后台、很久没报、断开', () => {
  const u = new UserHere();
  const ws = {};
  u.report(ws, 'a', { page: { name: 'chat' }, front: true, device: 'android-app', app: 'foreground', ago: 0 }, 'web', 1000);
  u.report(ws, 'a', { page: { name: 'chat' }, front: true, device: 'android-app', app: 'background', ago: 0 }, 'web', 2000);
  assert.match(u.stateLines('a', names, hm, 2100).join('\n'), /App 切到后台了（t2000 起），停在Awen 聊天/);
  u.report(ws, 'a', { page: { name: 'chat' }, front: false, device: 'android-app', app: 'locked', ago: 1000 }, 'web', 3000);
  assert.match(u.stateLines('a', names, hm, 3100).join('\n'), /手机锁屏了（t3000 起）/);
  u.report(ws, 'a', { page: { name: 'settings', sub: 'rules' }, front: true, device: 'android-app', ago: 0 }, 'web', 4000);
  assert.match(u.stateLines('a', names, hm, 4000 + HERE.stateTtlMs + 1).join('\n'), /t4000 以后没再报（可能已经离开），当时开着设置 → 规矩/);
  assert.match(u.stateLines('a', names, hm, 4000 + HERE.idleMs + 1000).join('\n'), /但 5 分钟没操作了|以后没再报/);
  u.drop(ws, 5000);
  const l = u.stateLines('a', names, hm, 6000);
  assert.match(l.join('\n'), /没有开着的页面（App、网页都没连着）；最近一次是安卓 App，t5000 断开的/);
});

test('切换页面才改“起”的时间；聊天读到哪、几点读的', () => {
  const u = new UserHere();
  const ws = {};
  u.report(ws, 'a', { page: { name: 'session', id: 's1', taskId: 'T1' }, front: true, device: 'web', ago: 0 }, 'web', 1000);
  u.report(ws, 'a', { page: { name: 'session', id: 's1', taskId: 'T1' }, front: true, device: 'web', ago: 0 }, 'web', 2000);
  assert.match(u.stateLines('a', names, hm, 2000).join('\n'), /工人「工人甲」的会话页（属于事项「结掉工单」\[task:T1\]）（t1000 起）/);
  u.readSup('a', 7, 2500);
  assert.match(u.stateLines('a', names, hm, 2600, { lastSeq: 9, unread: 1 }).join('\n'), /还有 1 条消息用户没看过，上次读到第 7 条（t2500 读的）/);
  assert.match(u.stateLines('a', names, hm, 2600, { lastSeq: 9, unread: 0 }).join('\n'), /消息用户都看过了（t2500 读的）/);
});

test('没上报过（旧网页）：没有状态行；旧网页的消息没有 st 不报错', () => {
  const u = new UserHere();
  u.report({}, 'a', undefined, 'web', 1000);
  assert.deepEqual(u.stateLines('a', names, hm, 1000), []);
});

test('事项结果看没看过', () => {
  assert.deepEqual(resultFacts([], hm), []);
  assert.deepEqual(resultFacts([{ finishedAt: 100, readAt: 150 }], hm), ['这个事项最新一轮结果 t100 出来，用户 t150 打开看过']);
  assert.deepEqual(resultFacts([{ finishedAt: 100, readAt: 150 }], hm, true), [], '只要没看的时：看过的不列');
  assert.deepEqual(resultFacts([{ finishedAt: 200, readAt: 150 }, { finishedAt: 100 }], hm), ['这个事项最新一轮结果 t200 出来，用户还没打开看过（2 个工人的结果没看）']);
});

test('兜底：正在这个事项里打字也算你自己在管', () => {
  const u = new UserHere();
  u.report({}, 'a', { page: { name: 'task', id: 'T1' }, front: true, device: 'web', typing: { box: 'task-reply', id: 's1', taskId: 'T1' }, ago: 0 }, 'web', 1000);
  assert.equal(u.activeSince('a', 'T1', 500, 1100), true);
  assert.equal(u.activeSince('a', 'T1', 500, 1000 + HERE.stateTtlMs + 1), false, '很久没报就不算');
});
