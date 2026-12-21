// 秘书消息里的事项卡片：npx tsx --test src/cards.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { RemindTracker, taskParked, askNotice, askSentence, gist, pushTitle, taskAskBrief, workerAsk, combineReminds, machineRemind, sortCards, taskRemind, taskRemindItem, workerRemind, type RemindItem } from './secretary';

const now = 1_800_000_000_000;
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id,
  title: `事项${id}`,
  status: 'in_progress',
  sessionIds: [],
  createdAt: now - 10_000,
  updatedAt: now - 10_000,
  createdBy: 'supervisor',
  leadId: `lead-${id}`,
  ...extra,
});

const aw = (text: string, since = now) => ({ text, since }) as TaskInfo['awaiting'];

const ship = (text: string, brief?: string) => ({ id: 'c1', action: 'ship', sessionId: 'w', text, ...(brief ? { brief } : {}), at: now }) as TaskInfo['confirm'];

test('一件事项在等你：单独一条提醒，附事项卡片；和推送一个写法', () => {
  const ev = askNotice(task('A', { awaiting: aw('背景很长。\n用哪种敌人？\n细节') }))!;
  assert.equal(ev.remind, true);
  assert.equal(ev.needsYou, true);
  assert.deepEqual(ev.taskCards, ['A']);
  assert.equal(ev.title, '用哪种敌人？');
  assert.equal(ev.detail, '细节 · 事项A');
  assert.equal(askNotice(task('B')), undefined);
  assert.equal(askNotice(task('C', { status: 'closed', awaiting: aw('x') })), undefined);
  assert.equal(askNotice(task('D', { confirm: { action: 'merge', text: '测试都过了。', at: now } as TaskInfo['confirm'] }))!.title, '合并「事项D」的改动？');
});

test('工人在等你（普通对话的权限请求等）：附工人卡片', () => {
  const r = workerRemind({ id: 's1', title: '整理照片', pending: { kind: 'decision', text: '找到 30 张重复的。要不要删掉重复的？', options: ['删', '留着'] } });
  assert.deepEqual(r.msg.cards, ['s1']);
  assert.equal(r.msg.title, '要不要删掉重复的？');
  assert.equal(r.msg.detail, '可选：删 / 留着 · 整理照片');
});

test('电脑要更新 / 更新失败 / 要手动重启：附电脑卡片', () => {
  const a = machineRemind({ id: 'm1', name: '家里Mac', need: 'outdated', behind: 3 });
  assert.deepEqual(a.msg.machineCards, ['m1']);
  assert.equal(a.msg.title, '更新电脑端 · 家里Mac');
  assert.match(a.msg.text, /落后 3 个提交/);
  const b = machineRemind({ id: 'm1', name: '家里Mac', need: 'failed', text: 'merge 冲突' });
  assert.equal(b.msg.title, '电脑端更新失败 · 家里Mac');
  assert.match(b.msg.text, /merge 冲突/);
  assert.equal(machineRemind({ id: 'm1', name: '家里Mac', need: 'manual_restart' }).msg.title, '重启电脑端 · 家里Mac');
});

test('几件一起（你回来时）：一条“你不在时，有 N 件事等你处理”，每件一行，各附各的卡片', () => {
  const ev = combineReminds([
    taskRemind(task('A', { awaiting: aw('用哪种敌人？') }))!,
    taskRemind(task('B', { confirm: ship('都过了。') }))!,
    workerRemind({ id: 's1', title: '修 bug', pending: { kind: 'decision', text: '要不要删表' } }),
    machineRemind({ id: 'm1', name: '家里Mac', need: 'failed' }),
  ])!;
  assert.deepEqual(ev.taskCards, ['A', 'B']);
  assert.deepEqual(ev.cards, ['s1']);
  assert.deepEqual(ev.machineCards, ['m1']);
  assert.equal(ev.title, '你不在时，有 4 件事等你处理');
  assert.equal(ev.remind, undefined); // 有工人 / 电脑：整条显示
  assert.match(ev.text, /- 用哪种敌人？\n- 合并「事项B」的改动？\n- 要不要删表\n- 电脑端更新失败 · 家里Mac/);
  const two = combineReminds([taskRemind(task('A', { awaiting: aw('x') }))!, taskRemind(task('B', { awaiting: aw('y') }))!], false)!;
  assert.equal(two.title, '有 2 件事等你处理');
  assert.equal(two.remind, true);
});

test('几件一起：只有一件时就是它自己那条；没有就不说话', () => {
  assert.equal(combineReminds([taskRemind(task('A', { awaiting: aw('x') }))!])!.title, '回答「事项A」的问题');
  assert.equal(combineReminds([]), undefined);
  assert.equal(taskRemind(task('A')), undefined);
});

test('超过 8 件时卡片放不下，不标 remind（网页整条显示文字）', () => {
  const ev = combineReminds(Array.from({ length: 10 }, (_, i) => taskRemind(task(`T${i}`, { awaiting: aw(`问题${i}`) }))!))!;
  assert.equal(ev.taskCards?.length, 8);
  assert.equal(ev.remind, undefined);
  assert.match(ev.text, /事项T9/);
});

const items = (...ts: TaskInfo[]) => ts.flatMap((t) => taskRemindItem(t) ?? []);
const ids = (l: RemindItem[]) => l.map((x) => x.id);

test('提醒记录：一段等待只提醒一次；追问不再提醒；换成要确认再提醒；不等了再等重新提醒', () => {
  const tr = new RemindTracker(now - 100_000);
  const A1 = task('A', { awaiting: aw('问题1') });
  assert.deepEqual(ids(tr.sync('u', items(A1))), ['t:A']);
  // 还没 mark（你不在秘书聊天）：一直算没提醒过
  assert.deepEqual(ids(tr.sync('u', items(A1))), ['t:A']);
  tr.mark('u', items(A1));
  assert.deepEqual(tr.sync('u', items(A1)), []);
  // 追问（还在等回答）：不再提醒
  assert.deepEqual(tr.sync('u', items(task('A', { awaiting: aw('问题2', now + 5) }))), []);
  // 换成要你确认：再提醒一次
  const A3 = task('A', { awaiting: aw('合并吗', now + 9), confirm: { action: 'merge', text: '合并', at: now + 9 } as TaskInfo['confirm'] });
  assert.deepEqual(ids(tr.sync('u', items(A3))), ['t:A']);
  tr.mark('u', items(A3));
  // 回答了（不等了），又问：重新提醒
  assert.deepEqual(tr.sync('u', items(task('A'))), []);
  assert.deepEqual(ids(tr.sync('u', items(task('A', { awaiting: aw('问题4', now + 20) })))), ['t:A']);
  // 别的账号互不影响
  assert.deepEqual(ids(tr.sync('v', items(A1))), ['t:A']);
  // 工人、电脑一样按 id + 种类记
  const w = { id: 's:1', kind: 'decision', since: now };
  assert.deepEqual(ids(tr.sync('u', [w])), ['s:1']);
  tr.mark('u', [w]);
  assert.deepEqual(tr.sync('u', [w]), []);
});

test('提醒记录：第一次启动（没有记录文件）时，启动前就在等的不提醒（重启不刷屏）', () => {
  const tr = new RemindTracker(now);
  assert.deepEqual(tr.sync('u', items(task('A', { awaiting: aw('旧问题', now - 1) }))), []);
  assert.deepEqual(tr.sync('u', items(task('A', { awaiting: aw('旧问题', now - 1) }))), []);
});

test('提醒记录：落盘后重启接着用——提醒过的不重复，重启前没提醒到的照样提醒', () => {
  const tr = new RemindTracker(now - 100_000);
  const A = task('A', { awaiting: aw('问题A', now - 50_000) });
  const B = task('B', { awaiting: aw('问题B', now - 40_000) });
  tr.mark('u', tr.sync('u', items(A)));
  assert.deepEqual(ids(tr.sync('u', items(A, B))), ['t:B']); // B 出现时你不在：没提醒
  assert.equal(tr.dirty, true);
  // 重启（部署）：从文件恢复
  const back = new RemindTracker(now, JSON.parse(JSON.stringify(tr)));
  assert.deepEqual(ids(back.sync('u', items(A, B))), ['t:B'], '提醒过的 A 不再提醒，没提醒到的 B 照样提醒');
});

test('提醒记录：同一事项隔了一会儿换了新问题再提醒一次；同一轮里的追问不再提醒', () => {
  const tr = new RemindTracker(now - 100_000);
  tr.mark('u', tr.sync('u', items(task('A', { awaiting: aw('问题1', now) }))));
  assert.deepEqual(tr.sync('u', items(task('A', { awaiting: aw('追问', now + 30_000) }))), [], '30 秒内的追问');
  const later = items(task('A', { awaiting: aw('新问题', now + 10 * 60_000) }));
  assert.deepEqual(ids(tr.sync('u', later)), ['t:A'], '10 分钟后的新问题');
  tr.mark('u', later);
  assert.deepEqual(tr.sync('u', later), []);
});

test('提醒记录：短暂消失又回来的同一段等待不重复提醒（重启后工人还没恢复、电脑断线重连）', () => {
  const tr = new RemindTracker(now - 100_000);
  const w = { id: 's:1', kind: 'decision', since: now, reask: true };
  tr.mark('u', tr.sync('u', [w], now));
  assert.deepEqual(tr.sync('u', [], now + 1000), []);
  assert.deepEqual(tr.sync('u', [w], now + 5000), [], '同一个 since 回来：不算新的');
  const m = { id: 'm:pc', kind: 'outdated', since: now };
  tr.mark('u', tr.sync('u', [m], now));
  tr.sync('u', [], now + 1000);
  assert.deepEqual(tr.sync('u', [{ ...m, since: now + 60_000 }], now + 60_000), [], '电脑断开一会儿又连上');
});

const sessions = new Set(['s1', 's2']);
const taskIds = new Set(['t1', 't2']);
const isS = (id: string) => sessions.has(id);
const isT = (id: string) => taskIds.has(id);

test('post_message 卡片：工人进 cards，事项进 taskCards，认 task: 前缀', () => {
  const r = sortCards(['s1', 's1'], ['t1', 'task:t2', '[task:t1]'], isS, isT);
  assert.deepEqual(r, { cards: ['s1'], taskCards: ['t1', 't2'], bad: [] });
});

test('post_message 卡片：老版 agent 把事项 id 放进 cards 也认', () => {
  const r = sortCards(['t1', '[task:t2]', 's2'], undefined, isS, isT);
  assert.deepEqual(r, { cards: ['s2'], taskCards: ['t1', 't2'], bad: [] });
});

test('post_message 卡片：不存在的退回；task: 前缀的只当事项找', () => {
  const r = sortCards(['nope', 'task:s1'], ['zzz'], isS, isT);
  assert.deepEqual(r.cards, []);
  assert.deepEqual(r.taskCards, []);
  assert.deepEqual(r.bad, ['nope', 'task:s1', 'zzz']);
});

test('post_message 卡片：各最多 8 个，非数组当没有', () => {
  const many = new Set(Array.from({ length: 12 }, (_, i) => `t${i}`));
  const r = sortCards('t1', [...many], isS, (id) => many.has(id));
  assert.equal(r.taskCards.length, 8);
  assert.deepEqual(r.cards, []);
});

test('要点：去掉 Markdown、系统前缀、小标题和长段背景，优先取问句，再找“要不要 / 请你……”', () => {
  assert.equal(gist('要你确认：**合并**到主分支吗？\n后面一大段说明'), '合并到主分支吗？');
  assert.equal(gist('背景：我们做了 A、B、C。\n\n## 问题\n- 新敌人用**近战**还是**远程**？我建议远程。'), '新敌人用近战还是远程？');
  assert.equal(gist('原因查到了。请你决定先更新电脑端还是先回滚。'), '请你决定先更新电脑端还是先回滚。');
  assert.equal(gist('就一句陈述'), '就一句陈述');
  assert.equal(askSentence('就一句陈述'), undefined);
  assert.equal(gist('```js\ncode()\n```\n代码看完了，要发布吗?'), '代码看完了，要发布吗?');
  assert.equal(gist(''), '');
});

test('锁屏写法：标题“动作 · 名字”不超过 16 字、动作在前；正文不超过 40 字、第一句说要你做什么', () => {
  assert.equal(pushTitle('回答问题', '下一个新敌人'), '回答问题 · 下一个新敌人');
  // 名字太长：截名字，不截动作
  assert.equal(pushTitle('回答问题', '负责 AI 卡住时能自己处理或交给 Awen'), '回答问题 · 负责 AI 卡住…');
  assert.ok(pushTitle('确认合并上线', '一个非常非常非常长的事项标题').startsWith('确认合并上线 · '));
  for (const t of [
    task('X', { title: '负责 AI 卡住时能自己处理或交给 Awen', awaiting: aw('原因查到了，是我这次修复的缺口。新的处理办法有一部分在电脑端程序里，服务器却没有更新。') }),
    task('X', { title: '下一个新敌人', confirm: ship('按选定方案做特效、组装、跑斗兽场和相关测试，全部通过。可以上线了。') }),
  ]) {
    const b = taskAskBrief(t)!;
    assert.ok(b.title.length <= 16, b.title);
    assert.ok(b.body.length <= 40, b.body);
    assert.ok(!/要你确认|等你回答/.test(b.body), b.body); // 不和标题重复写“要你确认”
    assert.ok(!/工人「/.test(b.body), b.body); // 不塞工人任务全名
  }
});

test('锁屏写法：标题写要你做什么 + 对象；有 brief 用它，旧版电脑端没有时退回成通顺的话', () => {
  // 截图里的两个例子
  const c1 = taskAskBrief(task('X', { title: '下一个新敌人', confirm: { ...ship('按选定方案做特效、组装、跑斗兽场和相关测试，全部通过。', '新敌人特效')!, impact: '上线后玩家能在斗兽场遇到新敌人' } }))!;
  assert.equal(c1.title, '合并新敌人特效？');
  assert.equal(c1.body, '上线后玩家能在斗兽场遇到新敌人 · 下一个新敌人');
  // 没有 brief / impact（旧版电脑端）：“合并「事项名」的改动？” + 这个操作的结果
  const c1old = taskAskBrief(task('X', { title: '下一个新敌人', confirm: ship('按选定方案做特效、组装、跑斗兽场和相关测试，全部通过。') }))!;
  assert.equal(c1old.title, '合并「下一个新敌人」的改动？');
  assert.equal(c1old.body, '合进主分支并推送到远端');
  const dep = taskAskBrief(task('X', { title: '负责 AI 卡住时能自己处理或交给 Awen', confirm: { id: 'c', action: 'deploy', sessionId: 'w', text: 'x', brief: '重启误报修复', at: now } as TaskInfo['confirm'] }))!;
  assert.equal(dep.title, '部署重启误报修复？');
  assert.equal(dep.body, '按项目的部署方式部署到线上 · 负责 AI 卡住时…');
  // 提问：问句放得下就当标题，正文放建议 + 事项名
  const c2 = taskAskBrief(task('X', { title: '负责 AI 卡住时能自己处理或交给 Awen', awaiting: { ...aw('原因查到了，是我这次修复的缺口。…'), brief: '先更新电脑端再重试？我建议先更新' } as TaskInfo['awaiting'] }))!;
  assert.equal(c2.title, '先更新电脑端再重试？');
  assert.equal(c2.body, '我建议先更新 · 负责 AI 卡住时…');
  // 没有 brief、也没有问句：退回“回答「名字」的问题”，正文说点开看它问了什么
  const c3 = taskAskBrief(task('X', { title: '负责 AI 卡住时能自己处理或交给 Awen', awaiting: aw('原因查到了，是我这次修复的缺口。新的处理办法在电脑端。') }))!;
  assert.equal(c3.title, '回答「负责 AI 卡住…」的问题');
  assert.ok(c3.body.startsWith('点开看它问了什么：'), c3.body);
  // 问句太长放不进标题：退回标题，问句放正文
  const c4 = taskAskBrief(task('X', { title: '短', awaiting: aw('背景。新敌人到底是用近战还是远程还是两种都做一个版本？') }))!;
  assert.equal(c4.title, '回答「短」的问题');
  assert.equal(c4.body, '新敌人到底是用近战还是远程还是两种都做一个版本？');
  // 工人
  const w = workerAsk('修登录页 bug\n细节', { kind: 'blocked', text: '数据库连不上。要不要我换成本地库？' });
  assert.equal(w.title, '「修登录页 bug」要你动手');
  assert.equal(w.body, '要不要我换成本地库？');
  assert.equal(workerAsk('x', { kind: 'unreported', text: '做完了。' }).title, '看看「x」的结果');
});

test('锁屏写法：名字再长，标题也不超过 16 字、不会把“的问题”这类结尾截掉', () => {
  const long = '一个非常非常非常非常非常非常非常长的事项标题';
  const ts = [
    task('X', { title: long, awaiting: aw('背景说明。') }),
    task('X', { title: long, confirm: ship('x') }),
    task('X', { title: long, confirm: { id: 'c', action: 'pr', sessionId: 'w', text: 'x', at: now } as TaskInfo['confirm'] }),
  ];
  for (const t of ts) {
    const b = taskAskBrief(t)!;
    assert.ok(b.title.length <= 16, b.title);
    assert.ok(!b.title.endsWith('…'), b.title);
    assert.ok(b.body.length <= 40, b.body);
  }
  for (const kind of ['decision', 'blocked', 'failed', 'unreported'] as const) {
    const w = workerAsk(long, { kind, text: '一段很长的说明，没有问句' });
    assert.ok(w.title.length <= 16 && !w.title.endsWith('…'), w.title);
  }
});

test('先放着：不提醒；负责 AI 换了新问题自动不算放着；提醒里记下是哪个问题', () => {
  const A = task('A', { awaiting: aw('问题1', now) });
  assert.equal(taskParked(A), false);
  const P = { ...A, parked: { since: now, at: now + 1 } };
  assert.equal(taskParked(P), true);
  assert.equal(taskRemindItem(P), undefined, '放着的不提醒');
  const N = { ...P, awaiting: aw('新问题', now + 60_000) };
  assert.equal(taskParked(N), false, '换了新问题就不算放着了');
  assert.equal(taskRemindItem(N)?.id, 't:A');
  assert.deepEqual(askNotice(A)?.asks, { A: now });
  const B = task('B', { awaiting: aw('问题B', now + 5) });
  const ev = combineReminds([taskRemind(A)!, taskRemind(B)!], true)!;
  assert.deepEqual(ev.asks, { A: now, B: now + 5 });
});
