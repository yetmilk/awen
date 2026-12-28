// Awen 聊天分轻重（public/chatweight.js，用户 12-18 选的方案 A）：系统动作并成一行、结果只露结论、长回复先收着
// 例子用 12-18 13:01–13:40 聊天里的真实消息
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/chatweight.js'), 'utf8'), ctx);
const W = ctx.AwenWeight;
const md = (s: string) => `<p>${s}</p>`;

test('系统动作的回执算一行灰字；Awen 说的话、带卡片 / 按钮的不算', () => {
  assert.equal(W.isSysAct({ kind: 'sup_msg', title: '更新电脑端', text: '自动执行：更新 「MacBook Pro」 上的 Awen（拉最新代码，立即重启）' }), true);
  assert.equal(W.isSysAct({ kind: 'sup_msg', text: '✓ MacBook Pro 原来在等空闲后重启，改成立即重启了' }), true);
  assert.equal(W.isSysAct({ kind: 'sup_msg', title: '两件都办了', text: '✓ 这是 Awen 自己写的\n\n第二段' }), false);
  assert.equal(W.isSysAct({ kind: 'sup_msg', title: 'x', text: '✓ 有标题的不算' }), false);
  assert.equal(W.isSysAct({ kind: 'sup_msg', text: '自动执行：更新', options: [{ label: '好' }] }), false);
  assert.equal(W.isSysAct({ kind: 'sup_msg', text: '自动执行：更新', taskCards: ['t1'] }), false);
  assert.equal(W.isSysAct({ kind: 'notice', text: '自动执行：更新' }), false);
  assert.equal(W.sysActText({ text: '自动执行：更新 「MacBook Pro」 上的 Awen' }), '更新 「MacBook Pro」 上的 Awen');
  assert.match(W.sysActHtml({ seq: 3772, text: '自动执行：更新' }, '13:01'), /cw-sys[\s\S]*13:01[\s\S]*更新/);
});

test('事项结果：第一段是结论，后面折起来；第一段太空就多带一段', () => {
  const r = W.splitResult('「优化发版平台的发版速度」这件做完了。\n\n#1694 是走发版平台自己的流程合进 release 的，MR 是 !297，提交号 8b64e3f3，release 头上确认包含这次改动。之后正式包 544568 也跑过了。以上是 13:33 的结果。\n\n效果之前跟你说过：真实 CI 上每次省 21～34 秒。');
  assert.match(r.gist, /做完了[\s\S]*544568/);
  assert.match(r.rest, /^效果之前/);
  const r2 = W.splitResult('「用户状态记得更细」那个事项上线了（13:39 核对）。你定的 6 样都接进了 265 原来那条通道，交给我判断。线上和电脑端的新进程都是 894a572，测试全过。\n\n有两点你留意下：一是安卓 App 要更新到 versionCode 7。');
  assert.doesNotMatch(r2.gist, /留意/);
  assert.match(r2.rest, /留意/);
  // 第二段是列表就不带进结论
  const r3 = W.splitResult('266 做完了。\n\n- 改了 A\n- 改了 B');
  assert.equal(r3.gist, '266 做完了。');
  assert.equal(W.splitResult('就一段').rest, '');
  const html = W.resultBodyHtml({ seq: 3808 }, '这件做完了。\n\n第二段很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长。\n\n第三段', md);
  assert.match(html, /cw-gist[\s\S]*第二段[\s\S]*<details class="cw-full"[\s\S]*完整汇报[\s\S]*第三段/);
});

test('Awen 的长回复不再折叠（不提供收起 / 展开全文）', () => {
  assert.equal(W.isLong, undefined);
  assert.equal(W.clampBodyHtml, undefined);
});

test('提到的会话在等你选：选项放在卡片上；没在等了就空着', () => {
  const h = W.pendOptsHtml('s1', { pending: { kind: 'decision', text: '选哪版', options: ['A', 'B', 'C'], since: 1 } });
  assert.match(h, /data-action="pending-opt" data-sid="s1" data-opt="0">A</);
  assert.match(h, /data-opt="2">C</);
  assert.match(W.pendOptsHtml('s1', { pending: undefined }), /hidden/);
  assert.match(W.pendOptsHtml('s1', { archivedAt: 1, pending: { options: ['A'] } }), /hidden/);
});

test('没验证的、要你留意的、带按钮时最后那段问话，不折进完整汇报', () => {
  const p = W.pickMust('改了三处。\n\n没验证的：\n\n- 没真跑一个 Codex 事项\n\n细节一堆。\n\n要不要接着修？', true);
  assert.equal(p.keep, '没验证的：\n\n- 没真跑一个 Codex 事项\n\n要不要接着修？');
  assert.equal(p.rest, '改了三处。\n\n细节一堆。');
  assert.equal(W.pickMust('普通一段。\n\n又一段。', false).keep, '');
});
