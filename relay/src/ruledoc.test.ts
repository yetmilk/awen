import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendRule, defaultEndpoint, parseEndpoint, projectSection, rememberCommand, sections, startingDoc, workerDoc, consolidateProblem } from './ruledoc';

const DOC = `# 我的规矩

# 通用
- 先说结论

# 项目：errand
- 默认终点：上线并验证
- 改安卓要加 versionCode

# 项目：DemoApp
- Hub 改动带开关
`;

test('分出通用和项目', () => {
  const s = sections(DOC);
  assert.equal(s.general, '- 先说结论');
  assert.deepEqual(s.projects.map(p => p.name), ['errand', 'DemoApp']);
  assert.match(projectSection(DOC, 'demoapp'), /Hub/);
  assert.match(projectSection(DOC, 'Awen', ['errand']), /versionCode/);
});

test('没有标题的内容算通用', () => {
  assert.equal(sections('- a\n- b').general, '- a\n- b');
});

test('默认终点', () => {
  assert.equal(defaultEndpoint(DOC, 'errand', true), 'deploy');
  assert.equal(defaultEndpoint(DOC, 'DemoApp', false), 'self');
  assert.equal(defaultEndpoint('', 'errand', true), 'deploy');
  assert.equal(defaultEndpoint('# 项目：x\n默认终点：只提 MR', 'x', true), 'self');
  assert.equal(parseEndpoint('合进 main 就行'), 'main');
  assert.equal(parseEndpoint('只在本地，不提交'), 'local');
  assert.equal(parseEndpoint('部署上线'), 'deploy');
});

test('给执行会话的那一份', () => {
  const w = workerDoc(DOC, 'errand');
  assert.match(w, /先说结论/);
  assert.match(w, /versionCode/);
  assert.doesNotMatch(w, /Hub/);
  assert.equal(workerDoc('', 'x'), '');
});

test('记一条规矩', () => {
  const a = appendRule(DOC, '汇报带时间', undefined);
  assert.match(a, /- 先说结论\n- 汇报带时间\n\n# 项目：errand/);
  const b = appendRule(DOC, '部署前看锁', 'errand');
  assert.match(b, /versionCode\n- 部署前看锁\n\n# 项目：DemoApp/);
  const c = appendRule(DOC, 'x', 'mygame');
  assert.match(c, /# 项目：mygame\n- x\n$/);
  assert.equal(appendRule('', '先说结论'), '- 先说结论\n');
  assert.equal(appendRule('- a\n\n# 项目：p\n- b\n', 'c'), '- a\n- c\n\n# 项目：p\n- b\n');
});

test('rememberCommand：只认“记住 / 记下”开头；说了所有项目的记成通用', () => {
  assert.deepEqual(rememberCommand('记住：改完样式都要截图给我看'), { text: '改完样式都要截图给我看', global: false });
  assert.deepEqual(rememberCommand('记住，汇报先说结论，所有项目都这样'), { text: '汇报先说结论', global: true });
  assert.equal(rememberCommand('你记住了吗？'), undefined);
  assert.equal(rememberCommand('之前让你记住的那个'), undefined);
});

test('startingDoc：有整理好的起始稿用起始稿，没有就搬已确认的通用偏好；什么都没有是空的', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruledoc-'));
  const prefs = [{ text: '先说结论', status: 'confirmed' }, { text: '项目里的', status: 'confirmed', projectId: 'm/p' }, { text: '没确认', status: 'pending' }];
  assert.equal(startingDoc(dir, 'a', prefs), '# 通用\n- 先说结论\n');
  assert.equal(startingDoc(dir, 'a', []), '');
  fs.mkdirSync(path.join(dir, 'ruledoc-seed'));
  fs.writeFileSync(path.join(dir, 'ruledoc-seed', 'a.md'), '# 通用\n- 整理好的\n');
  assert.equal(startingDoc(dir, 'a', prefs), '# 通用\n- 整理好的\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseEndpoint：否定的半句不算，取提到的最窄的；默认终点后写的算数，项目没写看通用', () => {
  assert.equal(parseEndpoint('合进主分支，先别上线'), 'main');
  assert.equal(parseEndpoint('合进主分支，不部署'), 'main');
  assert.equal(parseEndpoint('先不提交'), 'local');
  assert.equal(parseEndpoint('提 MR，不要上线'), 'self');
  assert.equal(parseEndpoint('上线'), 'deploy');
  assert.equal(defaultEndpoint('# 项目：p\n- 默认终点：上线\n- 默认终点：只在本地\n', 'p', true), 'local');
  assert.equal(defaultEndpoint('# 通用\n- 默认终点：合进主分支\n\n# 项目：p\n- x\n', 'p', true), 'main');
  assert.equal(defaultEndpoint('# 项目：q\n- x\n', 'p', true), 'deploy');
  assert.equal(rememberCommand('记住：bug 是缓存导致的，帮我修一下'), undefined);
  assert.equal(rememberCommand('记住：第一行\n第二行要现在做'), undefined);
});

test('Awen 自己记规矩：哪一轮都能记，记什么由她判断；执行 AI 要你亲口说过', async () => {
  const { rememberGate, hasRule, consolidateProblem } = await import('./ruledoc');
  assert.equal(rememberGate('以后改完样式都要截图给我看', '以后改完样式都要截图给我看'), undefined);
  assert.equal(rememberGate('改完样式都要截图', ''), undefined, '定时、后台轮也能记');
  assert.match(rememberGate('改完样式都要截图', '', 'worker')!, /亲口/);
  assert.ok(hasRule('# 通用\n- 先说结论（12-17）\n', '先说结论'));
  assert.ok(!hasRule('# 通用\n- 周五不要上线（12-17）\n', '不要上线'), '一句话是另一句的一部分不算重复');
  const doc = '# 通用\n- a（12-01）\n- b（12-01）\n- c（12-01）\n- d（12-01）\n\n# 项目：p\n- 默认终点：提 MR\n- e（12-01）\n';
  assert.match(consolidateProblem(doc, doc.replace('提 MR', '上线'))!, /默认终点/);
  assert.match(consolidateProblem(doc, '# 通用\n- a（12-01）\n- b（12-01）\n- c（12-01）\n- d（12-01）\n')!, /删掉/);
  assert.match(consolidateProblem(doc, '# 通用\n1. abcd（12-01）\n\n# 项目：p\n- 默认终点：提 MR\n')!, /四分之一/, '不按“-”写也算行数');
  assert.equal(consolidateProblem(doc, doc.replace('- a（12-01）\n- b（12-01）\n', '- a、b（12-17）\n')), undefined);
});

test('夜里整理：你写的也能合并改写；默认终点、分节、一次最多去掉四分之一照旧', () => {
  const before = '# 通用\n- 先说结论\n- 改界面先给截图（12-17）\n- 改界面前先截图\n\n# 项目：Awen\n- 默认终点：上线';
  assert.equal(consolidateProblem(before, before.replace('- 改界面前先截图\n', '')), undefined);
  assert.equal(consolidateProblem(before, before.replace('先说结论', '先说结论，简短')), undefined);
  assert.match(consolidateProblem(before, before.replace('上线', '只在本地'))!, /默认终点/);
});

test('默认终点：收窄随时能改；放宽、拿掉要你原话说过那个终点', async () => {
  const { endpointProblem } = await import('./ruledoc');
  const d = (e: string) => `# 通用\n- 先说结论\n\n# 项目：p\n${e}`;
  assert.equal(endpointProblem(d('- 默认终点：上线\n'), d('- 默认终点：只在本地\n'), ''), undefined);
  assert.match(endpointProblem(d('- 默认终点：只在本地\n'), d('- 默认终点：上线\n'), '')!, /原话/);
  assert.match(endpointProblem(d('- 默认终点：只在本地\n'), d(''), '随便聊聊')!, /原话/);
  assert.match(endpointProblem(d('- 默认终点：只在本地\n'), d(''), '那件事做到终点了吗')!, /原话/, '只是提到“终点”不算');
  assert.equal(endpointProblem(d('- 默认终点：只在本地\n'), d(''), '把默认终点那条删了'), undefined);
  assert.match(consolidateProblem(d('- x\n'), d('- x\n') + '\n# 项目：q\n- 默认终点：上线\n')!, /新的一节/);
  assert.match(endpointProblem(d('- x\n'), d('- x\n- 默认终点：上线\n'), undefined)!, /原话/);
  assert.equal(endpointProblem(d('- 默认终点：只在本地\n'), d('- 默认终点：上线\n'), '默认终点改成上线'), undefined);
});

test('同一个项目写在两节里：执行会话和终点都按两节合起来，新规矩写进已有的那节', () => {
  const doc = '# 项目：Remote Claude\n- 默认终点：提 MR\n\n# 项目：Awen\n- 默认终点：上线（12-17）\n';
  assert.match(projectSection(doc, 'errand', ['Awen', 'Remote Claude']), /提 MR[\s\S]*上线/);
  assert.equal(defaultEndpoint(doc, 'errand', true, ['Awen', 'Remote Claude']), 'deploy', '后写的算数');
  const d2 = appendRule('# 项目：Remote Claude\n- a\n', 'b（12-17）', 'Awen', ['Remote Claude', 'errand']);
  assert.equal((d2.match(/# 项目/g) ?? []).length, 1);
  assert.match(d2, /- a\n- b（12-17）/);
});

test('规矩写长了也整份带给执行会话：项目那一节不被截掉', () => {
  const doc = '# 通用\n' + Array.from({ length: 200 }, (_, i) => `- 第 ${i} 条：这是一条用久了慢慢攒下来的做法，写得不短`).join('\n') + '\n\n# 项目：errand\n- 上线后核对版本\n';
  assert.match(workerDoc(doc, 'errand'), /上线后核对版本/);
});
