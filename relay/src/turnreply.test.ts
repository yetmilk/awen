// 一轮只显示一段回复（public/turnreply.js）：声明和它前后的文字留哪一段
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/turnreply.js'), 'utf8'), ctx);
const R = ctx.AwenReply;
const text = (t: string) => ({ kind: 'text', text: t });
const report = (status: string, t: string) => ({ kind: 'report', status, text: t });
const tool = { kind: 'tool', name: 'Bash' };

// 2026-12-16 20:50「可以了吗」那一轮的原文
const PRE = '可以，现在就能关：右上角“⋯” → “关闭事项”。这边没有任何东西在跑，也没有要等的。\n\n如果你已经点过但没关上，或者菜单里找不到这一项，把当时的提示或截图发给我，我来查原因。';
const REP = '可以关闭了，工作全部完成，没有在跑或在等的东西。点右上角“⋯”→“关闭事项”；如果点了关不上，发截图给我查';
const POST = '可以，现在就能关：点右上角“⋯”，选“关闭事项”。\n\n如果点了没关上，或者菜单里没有这一项，截个图发给我，我来查。';

test('声明 done：后面有像样的回复就用它；没有、是占位、或空洞得多就用声明', () => {
  assert.equal(R.pick([text(PRE), report('done', REP), text(POST)]), 2);
  assert.equal(R.pick([text(PRE), report('done', REP)]), 1);
  assert.equal(R.pick([report('done', REP), text('先别关！')]), 1);
  assert.equal(R.pick([report('done', '已上线'), text('已记录。')]), 0);
  for (const t of ['<br>', '​', 'Done.', '(已记录本轮状态)', 'All done; the summary above covers it.'])
    assert.equal(R.pick([text(PRE), report('done', REP), text(t)]), 1, t);
});

test('要你决定 / 卡住：声明单独显示，配之后的正文；太空洞就配之前那段；都没有就只有声明', () => {
  assert.equal(R.pick([text(PRE), report('blocked', REP), text(POST)]), 2);
  assert.equal(R.pick([text(PRE), report('needs_decision', '选哪个方案？要你定一下再继续做'), text("I'll wait.")]), 0);
  assert.equal(R.pick([report('needs_decision', '选哪个方案？要你定一下再继续做'), text('等你选。')]), 1);
  assert.equal(R.pick([text(PRE), report('needs_decision', '选哪个？')]), -1);
});

test('没有声明，或者先声明在等、之后又接着干活：最后一段文字', () => {
  assert.equal(R.pick([text('先看看'), tool, text('好了')]), 2);
  assert.equal(R.pick([report('waiting', '等内存够了再跑，每五分钟查一次'), tool, text('好了')]), 2);
  assert.equal(R.pick([tool]), -1);
});

test('“和它聊”小窗：结束的轮次一段回复，要你决定的声明保留，还在跑的原样；插话两边各算一轮', () => {
  const user = (t: string) => ({ kind: 'user', text: t });
  const got = R.condense([
    user('1'), text(PRE), report('done', REP), text(POST), { kind: 'result', ok: true },
    user('2'), text(PRE), report('blocked', REP), text(POST), { kind: 'result', ok: true },
    user('3'), text('第一件的结论'), user('插话'), text('改好了'), { kind: 'result', ok: true },
    user('4'), text('a'), tool, text('b'),
  ]).map((e: any) => (e.kind === 'report' ? e.status : e.text));
  assert.deepEqual([...got], ['1', POST, '2', 'blocked', POST, '3', '第一件的结论', '插话', '改好了', '4', 'a', 'b']);
});
