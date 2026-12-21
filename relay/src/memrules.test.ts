// 我的规矩一条一行地改（public/memrules.js，用户 12-18 选的方案 B）：按行改原文，认不出的行原样保留
// 例子用用户 12-18 的真实规矩（节选）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { MemoryStore, USER_MERGE_MS } from './memory';
import os from 'node:os';

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/memrules.js'), 'utf8'), ctx);
const M = ctx.MemRules;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)); // vm 里的数组和这边不是一个 Array

const DOC = `# 通用

关于我
- 我是刘在成，主要在手机上用 Awen。
- 产品叫 Awen，跟我说话、开事项都用这个名字。

汇报
- 先说结论，简单版控制在 300 字左右。
- 跟我说话要口语化，像日常聊天。（12-18）
- 事项做完一定要跟我说一声。（12-18）（12-18）

# 项目：errand
- 默认终点：上线
- 部署只用 deploy/deploy.sh。
- 改界面先给我看截图（Awen 记）`;
const lineOf = (doc: string, s: string) => doc.split('\n').findIndex((l) => l.includes(s));

test('按节、小标题分卡片；Awen 记的（日期 / 标记）认出来；默认终点', () => {
  const secs = M.parse(DOC);
  assert.deepEqual(plain(secs.map((s: any) => M.secLabel(s.title))), ['通用', '项目 errand']);
  assert.deepEqual(plain(secs[0].groups.map((g: any) => g.title)), ['关于我', '汇报']);
  assert.equal(secs[1].groups[0].title, '');
  assert.equal(secs[1].endpoint, '上线');
  const rep = secs[0].groups[1].items;
  assert.deepEqual(plain(rep.map((x: any) => [x.text, x.aw, x.date])), [
    ['先说结论，简单版控制在 300 字左右。', false, ''],
    ['跟我说话要口语化，像日常聊天。', true, '12-18'],
    ['事项做完一定要跟我说一声。', true, '12-18'],
  ]);
  const tag = secs[1].groups[0].items[2];
  assert.equal(tag.text, '改界面先给我看截图');
  assert.equal(tag.aw, true);
  assert.equal(M.awCount(secs), 3);
});

test('没有标题、只有段落的也能显示；段落行算一条（不带“- ”）', () => {
  const secs = M.parse('先说结论\n- 别太长\n\n# 项目：x\n随便写的一段话');
  assert.equal(M.secLabel(secs[0].title), '通用');
  assert.equal(secs[0].groups[0].title, '先说结论');
  assert.equal(secs[1].groups[0].items[0].text, '随便写的一段话');
  assert.equal(secs[1].groups[0].items[0].pre, '');
});

test('改一条：只动那一行，你改过的就算你写的（去掉日期）', () => {
  const ln = lineOf(DOC, '口语化');
  const out = M.editItem(DOC, ln, '跟我说话要口语化，\n别长篇大论。');
  assert.equal(out.split('\n')[ln], '- 跟我说话要口语化， 别长篇大论。');
  assert.equal(out.split('\n').length, DOC.split('\n').length);
  assert.equal(out.replace(/.*口语化.*\n/, ''), DOC.replace(/.*口语化.*\n/, ''));
});

test('删一条不留多余空行；改成空的也算删', () => {
  const ln = lineOf(DOC, '我是刘在成');
  const out = M.deleteItem(DOC, ln);
  assert.ok(!out.includes('我是刘在成'));
  assert.ok(!/\n\n\n/.test(out));
  assert.equal(M.editItem(DOC, ln, '   '), out);
});

test('“算我的”：只去掉日期和标记', () => {
  let out = M.confirmItem(DOC, lineOf(DOC, '做完一定'));
  assert.ok(out.includes('\n- 事项做完一定要跟我说一声。\n'));
  out = M.confirmItem(out, lineOf(out, '截图'));
  assert.ok(out.endsWith('\n- 改界面先给我看截图'));
  assert.equal(M.awCount(M.parse(out)), 1);
});

test('加一条：放到那张卡片最后；没有小标题的项目节也行', () => {
  let out = M.addItem(DOC, 0, 1, '报数字时注明几点的数据');
  assert.equal(out.split('\n')[lineOf(out, '做完一定') + 1], '- 报数字时注明几点的数据');
  out = M.addItem(DOC, 1, 0, '先合 origin/main 再推');
  assert.ok(out.endsWith('\n- 先合 origin/main 再推'));
  assert.equal(M.addItem(DOC, 0, 0, '  '), DOC);
  // 空的节（只有标题）也能加
  assert.equal(M.addItem('# 项目：空\n', 0, 0, '默认终点：提 MR'), '# 项目：空\n- 默认终点：提 MR');
});

test('挪一条：放到另一条前面 / 换到别的节最后，日期跟着走', () => {
  const ln = lineOf(DOC, '口语化');
  let out = M.moveItem(DOC, ln, { before: lineOf(DOC, '我是刘在成') });
  assert.deepEqual(plain(M.parse(out)[0].groups[0].items.map((x: any) => x.text.slice(0, 4))), ['跟我说话', '我是刘在', '产品叫 ']);
  out = M.moveItem(DOC, ln, { si: 1, gi: 0 });
  assert.ok(out.endsWith('\n- 跟我说话要口语化，像日常聊天。（12-18）'));
  assert.equal(M.parse(out)[0].groups[1].items.length, 2);
  // 挪到自己原来的位置：不变
  assert.equal(M.moveItem(DOC, ln, { before: ln + 1 }), DOC);
});

test('连续手动改并进一个版本（10 分钟内），Awen 记的、恢复的照样单独一个版本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
  const mem = new MemoryStore(dir);
  const realNow = Date.now;
  let t = 1_800_000_000_000;
  Date.now = () => t;
  try {
    mem.set('a', '# 通用\n- 一', 'user');
    t += 1000; mem.set('a', '# 通用\n- 一\n- 二', 'user');
    const n1 = mem.info('a').versions.length;
    t += 60_000; mem.set('a', '# 通用\n- 一\n- 二\n- 三', 'user');
    assert.equal(mem.info('a').versions.length, n1, '一分钟后接着改：并进上一个版本');
    assert.equal(mem.text('a'), '# 通用\n- 一\n- 二\n- 三');
    assert.equal(mem.version('a', mem.info('a').versions[0].id), '# 通用\n- 一\n- 二\n- 三');
    t += USER_MERGE_MS + 1; mem.set('a', '# 通用\n- 四', 'user');
    assert.equal(mem.info('a').versions.length, n1 + 1, '隔了 10 分钟：新版本');
    t += 1000; mem.set('a', '# 通用\n- 四\n- 五（12-18）', 'supervisor');
    t += 1000; mem.set('a', '# 通用\n- 四', 'user');
    assert.equal(mem.info('a').versions.length, n1 + 3, 'Awen 记的之后你再改：新版本');
  } finally {
    Date.now = realNow;
  }
});
