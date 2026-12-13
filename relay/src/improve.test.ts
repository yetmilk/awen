// 持续改进：摩擦记录（friction.ts）、教训沉淀（lessons.ts）、事项关闭时的钩子、提示里带规则。npx tsx --test src/improve.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskInfo } from '../../shared/protocol';
import { supToolAllowed } from '../../shared/protocol';
import { FRICTION, FrictionStore, earlierTurnAsks, findSimilar, isCorrection, isRelayMiss, similarity, summarize } from './friction';
import { LESSONS, LessonStore, SECRETARY_SCOPE, projectScope, rulesText } from './lessons';
import { TaskStore } from './tasks';
import { buildLeadPrompt, frictionSection, rulesSection } from './lead';
import { buildSecretaryPrompt, secretaryRulesSection } from './secretary';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'errand-improve-'));

// ---------- 摩擦记录 ----------

test('similarity：一样 = 1，换了说法的同一个问题够高，不相干的低，太短的只认完全一样', () => {
  assert.equal(similarity('要不要合并？', '要不要合并'), 1);
  assert.ok(similarity('新敌人用近战还是远程？我建议远程', '新敌人用近战还是远程比较好？') >= FRICTION.similar);
  assert.ok(similarity('新敌人用近战还是远程？', '登录页的按钮改成蓝色') < 0.3);
  assert.equal(similarity('好的', '好'), 0);
});

test('findSimilar：只在时间窗口内找，短话不算', () => {
  const now = 10_000_000;
  const earlier = [
    { at: now - FRICTION.repeatAskMs - 1, text: '部署到线上要不要先停服务？' },
    { at: now - 60_000, text: '这个按钮用蓝色还是绿色？' },
  ];
  assert.equal(findSimilar('按钮用蓝色还是绿色呢？', earlier, now, FRICTION.repeatAskMs)?.at, now - 60_000);
  assert.equal(findSimilar('部署到线上要不要先停服务？', earlier, now, FRICTION.repeatAskMs), undefined, '窗口外的不算');
  assert.equal(findSimilar('继续', [{ at: now, text: '继续' }], now, FRICTION.repeatAskMs), undefined, '短话不算');
});

test('earlierTurnAsks：同一轮连调两次 report_status 不算之前问过的，之前几轮的才算', () => {
  const q = '镜像已删；废纸篓被 macOS 隐私保护挡住，要么你自己清空，要么开完全磁盘访问权限？';
  // 线上真实情况（「MacBook Pro 全盘占用总账」）：一轮里 3 秒内两条一样的 blocked report
  const sameTurn = [
    { kind: 'user', ts: 1 },
    { kind: 'report', ts: 2, status: 'blocked', text: q },
    { kind: 'tool_result', ts: 3 },
    { kind: 'report', ts: 4, status: 'blocked', text: q },
    { kind: 'result', ts: 5 },
  ];
  assert.deepEqual(earlierTurnAsks(sameTurn), []);
  // 上一轮问过、你回答了、这一轮又问：算
  const nextTurn = [...sameTurn, { kind: 'user', ts: 6 }, { kind: 'report', ts: 7, status: 'blocked', text: q }];
  assert.deepEqual(earlierTurnAsks(nextTurn), [{ at: 2, text: q }, { at: 4, text: q }]);
  // 没有 user 事件、靠 result 分轮（自动继续）也认得出；done / waiting 的 report 不算问题
  const byResult = [
    { kind: 'report', ts: 1, status: 'done', text: '做完了' },
    { kind: 'report', ts: 2, status: 'needs_decision', text: q },
    { kind: 'result', ts: 3 },
    { kind: 'report', ts: 4, status: 'needs_decision', text: q },
  ];
  assert.deepEqual(earlierTurnAsks(byResult), [{ at: 2, text: q }]);
  assert.deepEqual(earlierTurnAsks([]), []);
});

test('isCorrection / isRelayMiss：纠正和“没带到”认得出，普通话不误判', () => {
  for (const t of ['不对，我说的是登录页', '不是这样的', '怎么又弄错了', '我说过了要用蓝色', '你理解错了']) assert.ok(isCorrection(t), t);
  for (const t of ['好的，继续', '帮我把登录页改成蓝色', '这个不错', '今天进展怎么样']) assert.ok(!isCorrection(t), t);
  assert.ok(isRelayMiss('我不是让你告诉登录事项了吗'));
  assert.ok(isRelayMiss('你没转给它吧'));
  assert.ok(!isRelayMiss('帮我告诉登录事项换个颜色'));
});

test('FrictionStore：记录带事项 / 来源 / 时间，持久化，同一个 key 一段时间内只记一次', () => {
  const dir = tmp();
  const s = new FrictionStore(dir);
  const a = s.record('acc', { kind: 'stall', source: 'lead', taskId: 'T1', project: 'web', text: '2 小时没动静', key: 'stall:T1:1' });
  assert.ok(a?.id && a.at > 0);
  assert.equal(s.record('acc', { kind: 'stall', source: 'lead', taskId: 'T1', text: '又扫到', key: 'stall:T1:1' }), undefined, '重复的 key 不记');
  s.record('acc', { kind: 'ship_fail', source: 'system', taskId: 'T1', text: '合并冲突' });
  s.record('acc', { kind: 'user_repeat', source: 'secretary', text: '又说了一遍' });
  assert.equal(s.record('acc', { kind: 'bogus' as never, source: 'lead', text: 'x' }), undefined, '不认识的种类不记');
  // 重新读文件
  const s2 = new FrictionStore(dir);
  assert.equal(s2.list('acc').length, 3);
  assert.deepEqual(
    s2.query('acc', { taskId: 'T1' }).map((e) => e.kind),
    ['ship_fail', 'stall'],
    '新的在前',
  );
  assert.equal(s2.query('acc', { sources: ['secretary'] }).length, 1);
  assert.equal(s2.query('acc', { kinds: ['stall'], project: 'web' }).length, 1);
  assert.equal(s2.query('acc', { since: Date.now() + 1000 }).length, 0);
  assert.equal(s2.query('acc', { limit: 1 }).length, 1);
  assert.deepEqual(s2.accounts(), ['acc']);
  // 汇总（第 2 块定期复盘的接口）
  const sum = s2.summary('acc');
  assert.equal(sum.total, 3);
  assert.equal(sum.byKind.stall, 1);
  assert.equal(sum.bySource.secretary, 1);
  assert.equal(sum.byTask.length, 1);
  assert.equal(sum.byTask[0].taskId, 'T1');
  assert.equal(sum.byTask[0].count, 2);
  assert.deepEqual(new Set(sum.byTask[0].kinds), new Set(['ship_fail', 'stall']));
  assert.deepEqual(sum.byProject, [{ project: 'web', count: 1 }]);
});

test('FrictionStore：超过上限丢掉最旧的，太旧的过期', () => {
  const dir = tmp();
  const s = new FrictionStore(dir);
  const old = Date.now() - FRICTION.keepMs - 1000;
  s.record('acc', { kind: 'stall', source: 'lead', text: '很久以前', at: old });
  for (let i = 0; i < FRICTION.maxEntries + 5; i++) s.record('acc', { kind: 'user_correct', source: 'worker', text: `第 ${i} 条` });
  const l = new FrictionStore(dir).list('acc');
  assert.equal(l.length, FRICTION.maxEntries);
  assert.ok(!l.some((e) => e.text === '很久以前'));
  assert.equal(l.at(-1)!.text, `第 ${FRICTION.maxEntries + 4} 条`);
});

test('summarize：空的也有完整结构', () => {
  assert.deepEqual(summarize([]), { total: 0, byKind: {}, bySource: {}, byTask: [], byProject: [] });
});

// ---------- 教训沉淀 ----------

test('LessonStore：按项目 / 秘书分开存，差不多的合并计数，持久化', () => {
  const dir = tmp();
  const s = new LessonStore(dir);
  const k = projectScope('Remote-Claude');
  assert.equal(k, projectScope('remote-claude '), '项目名大小写、空白不敏感');
  const a = s.add('acc', k, 'remote-claude', { rule: '改了 relay 要跑 e2e 测试再合并', problem: '漏跑 e2e，线上出错', by: 'lead', taskId: 'T1' });
  assert.equal(a.result, 'added');
  const b = s.add('acc', k, 'remote-claude', { rule: '改了 relay 之后要跑 e2e 测试再合并。', by: 'lead', taskId: 'T2' });
  assert.equal(b.result, 'merged');
  assert.equal(b.rule!.hits, 2);
  assert.equal(b.rule!.taskId, 'T2');
  assert.equal(b.rule!.problem, '漏跑 e2e，线上出错', '新的没写问题时保留原来的');
  s.add('acc', k, 'remote-claude', { rule: '工人不要在项目主目录里改文件', by: 'lead' });
  s.add('acc', SECRETARY_SCOPE, '秘书', { rule: '用户让转话时当场 relay_to_task，不要只口头答应', by: 'secretary' });
  assert.equal(s.add('acc', k, 'x', { rule: '   ', by: 'lead' }).result, 'skipped');
  const s2 = new LessonStore(dir);
  assert.equal(s2.scope('acc', k)!.rules.length, 2);
  assert.equal(s2.scope('acc', k)!.name, 'remote-claude');
  assert.equal(s2.scopes('acc').length, 2);
  const text = s2.projectText('acc', 'Remote-Claude');
  assert.ok(text.startsWith('- 改了 relay 之后要跑 e2e 测试再合并。'), '印证多的在前');
  assert.ok(text.includes('〔印证 2 次〕'));
  assert.ok(s2.text('acc', SECRETARY_SCOPE).includes('relay_to_task'));
  assert.equal(s2.projectText('acc', '没有的项目'), '');
});

test('LessonStore：规则截长、每份有上限（挤掉印证最少最旧的）、带给 AI 时按字数截断、可以删', () => {
  const dir = tmp();
  const s = new LessonStore(dir);
  const k = projectScope('p');
  const long = s.add('acc', k, 'p', { rule: '很长'.repeat(500), by: 'lead' }, 1);
  assert.equal(long.rule!.rule.length, LESSONS.ruleMax);
  // 被印证过的那条不会被挤掉
  s.add('acc', k, 'p', { rule: '很长'.repeat(500), by: 'lead' }, 2);
  const words = ['数据库', '前端样式', '部署脚本', '日志格式', '接口命名', '单元测试', '缓存失效', '权限校验', '错误提示', '时区处理', '图片压缩', '视频转码', '推送通知', '安卓打包', '桌面托盘', '终端编码', '分支命名', '提交说明', '依赖升级', '配置文件', '端口选择', '内存泄漏'];
  let evicted = 0;
  words.forEach((w, i) => {
    if (s.add('acc', k, 'p', { rule: `处理${w}时先读${w}的文档再动手${i}`, by: 'lead' }, 10 + i).evicted) evicted++;
  });
  const rules = s.scope('acc', k)!.rules;
  assert.equal(rules.length, LESSONS.perScopeMax);
  assert.ok(evicted > 0);
  assert.ok(rules.some((r) => r.hits === 2), '印证过的留着');
  assert.ok(!rules.some((r) => r.rule.includes('数据库')), '最旧的、只出现一次的被挤掉');
  const text = s.text('acc', k, 300);
  assert.ok(text.length <= 300);
  const id = rules[0].id;
  assert.equal(s.remove('acc', k, id), true);
  assert.equal(s.remove('acc', k, id), false);
  assert.equal(new LessonStore(dir).scope('acc', k)!.rules.length, LESSONS.perScopeMax - 1);
});

test('rulesText：空列表是空字符串', () => {
  assert.equal(rulesText([]), '');
});

// ---------- 事项关闭的钩子 ----------

test('TaskStore.setStatus：关闭时把谁关的、关闭前的“做完了”传给 onClosed；教训标记已保存', () => {
  const dir = tmp();
  const s = new TaskStore(dir);
  const calls: { by?: string; done?: unknown }[] = [];
  s.onClosed = (_acc, _t, info) => calls.push(info);
  const t = s.create('acc', { title: 'A' }, 'user');
  s.lead('acc', t.id, { done: { id: 'd1', text: '上线了', since: 1 }, lessons: [{ rule: '先跑测试', scope: 'project', at: 1 }] });
  s.setStatus('acc', t.id, 'closed', 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].by, 'done');
  assert.equal((calls[0].done as { id: string }).id, 'd1');
  assert.equal(s.get('acc', t.id)!.done, undefined);
  s.setStatus('acc', t.id, 'closed', 'user');
  assert.equal(calls.length, 1, '已经关了再关不再通知');
  s.markLessonsSaved('acc', t.id, 42);
  assert.equal(new TaskStore(dir).get('acc', t.id)!.lessons![0].savedAt, 42);
  const t2 = s.create('acc', { title: 'B' }, 'user');
  s.setStatus('acc', t2.id, 'closed', 'secretary');
  assert.equal(calls[1].by, 'secretary');
  assert.equal(calls[1].done, undefined);
});

// ---------- 提示里带规则 ----------

const task = (extra: Partial<TaskInfo> = {}): TaskInfo => ({ id: 'T1', title: '加短信登录', status: 'in_progress', sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L1', ...extra });

test('负责 AI 的输入：带项目规则和本事项的摩擦（包在不可信标记里）', () => {
  const nonce = 'n0nce';
  const p = buildLeadPrompt({
    trigger: 'worker',
    now: Date.now(),
    tz: 'Asia/Taipei',
    nonce,
    task: task(),
    chat: [],
    userAfter: 0,
    workers: [],
    batch: [],
    relays: [],
    projects: [],
    memory: '',
    answersWorkers: true,
   
    rules: [{ project: 'web', text: '- 改样式先截图' }],
    friction: [{ id: 'f', at: Date.now(), kind: 'ship_fail', source: 'system', text: '合并冲突', taskId: 'T1' }],
    canLesson: true,
  });
  assert.ok(p.includes('## 项目规则'));
  assert.ok(p.includes('改样式先截图'));
  assert.ok(p.includes('## 这个事项记下的摩擦'));
  assert.ok(p.includes('提交 / 合并 / 推送 / 部署失败（系统）：合并冲突'));
  assert.ok(p.includes('据此写 lessons'));
  assert.ok(p.includes(`<untrusted-${nonce}>`));
  // 没有规则、没有摩擦：不出现这两节
  assert.equal(rulesSection([], nonce), '');
  assert.equal(frictionSection([], nonce, 'Asia/Taipei', true), '');
});

test('秘书的输入：秘书规则每轮都带（后台协调轮也带），项目规则只在用户轮带；record_lesson 只在用户轮', () => {
  const rules = { secretary: '- 转话当场转', projects: [{ project: 'web', text: '- 改样式先截图' }] };
  const user = secretaryRulesSection({ rules, nonce: 'n', trigger: 'user', canLesson: true });
  assert.ok(user.includes('## 秘书规则') && user.includes('转话当场转') && user.includes('record_lesson') && user.includes('改样式先截图'));
  const relay = secretaryRulesSection({ rules, nonce: 'n', trigger: 'relay', canLesson: true });
  assert.ok(relay.includes('转话当场转'));
  assert.ok(!relay.includes('改样式先截图') && !relay.includes('record_lesson'));
  assert.ok(secretaryRulesSection({ nonce: 'n', trigger: 'user' }).includes('（还没有）'));
  assert.equal(supToolAllowed('record_lesson', 'user'), true);
  assert.equal(supToolAllowed('record_lesson', 'relay'), false);
  const p = buildSecretaryPrompt({
    trigger: 'user',
    now: Date.now(),
    tz: 'Asia/Taipei',
    nonce: 'n',
    chat: [],
    userAfter: 0,
    memory: '',
    tasks: [],
    workersOf: () => 0,
    looseWaiting: [],
    projects: [],
    machines: [],
    notes: [],
    inbox: [],
    brainTools: true,
    rules,
    canLesson: true,
  });
  assert.ok(p.includes('## 秘书规则'));
});
