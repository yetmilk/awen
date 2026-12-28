import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskInfo } from '../../shared/protocol';
import { mainTicket, nearQuery, nearTasks, Overlap } from './overlap';

const T = (no: number, title: string, goal = '', p: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't' + no, no, title, goal, status: 'in_progress', direct: true, sessionIds: ['s' + no], createdAt: no, updatedAt: Date.now() + no, createdBy: 'user', ...p }) as TaskInfo;

test('目标相近的在跑事项：同一件排前面先问一句；不相干、关掉的不列', () => {
  const all = [
    T(1, '订单发布硬流程耗时拆解', '接着用户的快速查询办：只读，不改任何东西。把订单系统发布的硬流程逐步拉出来，看每一步耗时'),
    T(2, '官网改版首页', '把官网首页换成新的视觉稿，手机和电脑都要适配'),
    T(3, '修待办周视图卡片文字出框', '待办周视图里卡片的文字超出边框'),
    T(4, '订单发布提速', '同一件，已经关了', { status: 'closed' }),
  ];
  const same = () => true;
  assert.deepEqual(nearTasks({ title: '优化订单发布', goal: '结合硬流程的耗时拆解，优化订单系统发布的硬流程，做到生产核对生效' }, all, same).map(n => n.task.no), [1]);
  const again = nearTasks({ title: '修复待办周视图文字出框与列头裁切', goal: '待办周视图卡片文字超出边框、列头被裁' }, all, same);
  assert.deepEqual([again[0].task.no, again[0].same], [3, true]);
  assert.deepEqual(nearTasks({ title: '给登录页加短信验证码', goal: '新用户用手机号登录' }, all, same), []);
  // 套话一样不算像
  assert.deepEqual(nearTasks({ title: '查服务器磁盘', goal: '接着用户的快速查询办：只读，不改任何东西。看看磁盘占用' }, all, same), []);
  // 不同项目要更像才列，而且不拦
  assert.ok(!nearTasks({ title: '修复待办周视图文字出框与列头裁切', goal: '待办周视图卡片文字超出边框' }, all, () => false).some(n => n.same));
});

test('开好了把相近的记在事项上，之后看这个事项时带着；对方关了就不再提', () => {
  const list = [T(3, '修待办周视图卡片文字出框', '待办周视图里卡片的文字超出边框'), T(5, '修复待办周视图文字出框与列头裁切', '待办周视图卡片文字超出边框、列头被裁'), T(6, '给登录页加短信验证码', '新用户用手机号登录')];
  const get = (id: string) => list.find(t => t.id === id);
  const v = new Overlap({ tasks: { list: () => list, get: (_a, id) => get(id), lead: (_a, id, p) => Object.assign(get(id)!, p) }, project: () => 'p', now: (_a, t) => t.statusText });
  assert.deepEqual(v.opened('a', 't5').map(n => n.task.no), [3]);
  assert.deepEqual(get('t5')!.workLog!.overlap, { near: ['t3'] });
  assert.match(v.facts('a', get('t5')!).join(), /相近的在跑事项：#3/);
  assert.deepEqual(v.opened('a', 't6'), []);
  get('t3')!.status = 'closed';
  assert.deepEqual(v.facts('a', get('t5')!), []);
});

test('开查询前：问的单子有在跑事项正提着就算；字面像也算；不相干的、关掉的、别的项目的不算', () => {
  const all = [
    T(1, '清点名下工单', '把手头的研发工单推到结单', { statusText: '#2080 等下次发版点一次「重发码」；另有 6 张单等批结单' }),
    T(2, '拆解发版耗时', '拿最近几次发版（如 #1624、#2080、#2015）算每步耗时'),
    T(3, '登录白屏', '完成工单 #20801：登录页白屏', { statusText: '在修' }),
    T(4, '朗读卡住不出声', '点朗读按钮以后卡住、语音合成超时，查清原因并修好'),
    T(5, '重发码', '修好 #2080', { status: 'closed' }),
  ];
  const nos = (q: string, same: (t: TaskInfo) => boolean | undefined = () => true) => nearQuery(q, all, same).map(n => n.task.no);
  const real = '用户原话：「帮我查一下这个版本是不是已经被同事带上线了」。指工单 #2080：正式服现在跑的镜像是否已经含 !206（b100-abc1234）。跑 `wf view 2080`，看 #2080 的最新评论。不部署、不留言。';
  assert.deepEqual(nos(real), [1]);
  assert.deepEqual(nos(real, () => false), []);
  // 正在跑的事项 statusText 是空的：看最近一次进度
  assert.deepEqual(nearQuery(real, [{ ...all[0], statusText: undefined }], () => true, () => '正在跑，上次进度：#2080 只读核实完，同事在 #2080/c/5 回复要手动更新').map(n => n.task.no), [1]);
  assert.deepEqual(nos(real, () => undefined), [1]); // 没说哪个项目：单子编号照认
  assert.deepEqual(nos('为什么点朗读按钮以后语音合成超时'), [4]);
  assert.deepEqual(nos('relay/src/server.ts 有多少行'), []);
  assert.deepEqual(nos('挑一张没人认领的单，排除 #2080、#1624、#2015'), []);
  assert.deepEqual([mainTicket('看 #7，参考 #8；#7 的评论'), mainTicket('#7 和 #8'), mainTicket('没有编号')], ['#7', undefined, undefined]);
});
