// 要你处理的卡片说明的排版（public/cardmd.js + app.js 的 markdown()）和纯文字版（plaintext.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { plainText } from './plaintext';

const pub = (f: string) => fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');

/** 用页面里真正那份 markdown()（从 app.js 里截出来），配上它依赖的几个脚本 */
function load() {
  const ctx: Record<string, any> = { document: { addEventListener() {}, querySelectorAll: () => [] }, addEventListener() {}, Element: class {}, console };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['taskdetail.js', 'mdview.js', 'pathref.js']) vm.runInContext(pub(f), ctx);
  const app = pub('app.js');
  const cut = app.slice(app.indexOf('/** 行内代码；像文件路径的'), app.indexOf('// ============ 事件绑定'));
  assert.ok(cut.includes('function markdown('));
  vm.runInContext(`const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); const mediaKind = () => null;\n${cut}\nwindow.markdown = markdown;`, ctx);
  vm.runInContext(pub('cardmd.js'), ctx);
  return ctx.AwenCardMd as { html(s: unknown): string; plain(s: unknown): string };
}
const M = load();

test('常用格式都能排：加粗、行内代码、小标题、列表、编号、引用、代码块、表格、链接', () => {
  const h = M.html('## 结论\n**下一张是 #1622**：\n已核实 `sdk/docs/app.md`\n\n1. 甲\n2. 乙\n\n- 丙\n> 引用\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n| 项 | 值 |\n|---|---|\n| a | b |\n\n[文档](https://example.com/a)');
  assert.match(h, /<h4>结论<\/h4>/);
  assert.match(h, /<strong>下一张是 #1622<\/strong>/);
  assert.match(h, /<code class="path-link"[^>]*>sdk\/docs\/app\.md<\/code>/);
  assert.match(h, /<ol start="1"><li>甲<\/li><li>乙<\/li><\/ol>/);
  assert.match(h, /<ul><li>丙<\/li><\/ul><blockquote>引用<\/blockquote>/);
  assert.match(h, /<table>.*<th>项<\/th>[\s\S]*<td>b<\/td>/);
  assert.match(h, /<a href="https:\/\/example\.com\/a" target="_blank" rel="noopener">文档<\/a>/);
  assert.equal(h.match(/<pre/g)?.length, 1, '代码块里的空行不拆段');
  assert.doesNotMatch(h, /\*\*|```/);
});

test('换行和空行保留：一行一段，空行分节；隔开的编号接着数', () => {
  const h = M.html('第一行\n第二行\n\n第二节\r\n\r\n2. 接着数');
  assert.equal(h.match(/class="cmd-sec"/g)?.length, 3);
  assert.match(h, /<p>第一行<\/p><p>第二行<\/p>/);
  assert.match(h, /<ol start="2">/);
});

test('不可信内容：HTML 转义、危险链接不变成链接、属性逃不出去', () => {
  const evil = [
    '<script>alert(1)</script><img src=x onerror=alert(1)>',
    '**<b onclick=alert(1)>x</b>** `<svg onload=alert(1)>`',
    '[点我](javascript:alert(1)) [x](data:text/html,<script>1</script>) [y](vbscript:a.md) [z](JaVaScRiPt:a/b.js)',
    '[a](https://example.com/"onmouseover="alert(1)) [`b`](https://example.com/`"onclick=x`)',
    '```html"><img src=x onerror=1>\n<script>alert(2)</script>\n```',
    '| <img src=x onerror=1> | b |\n|---|---|\n| <iframe src=//x> | `<i>` |',
    '# <style>*{}</style>\n> <form action=x>\n- <a href="javascript:1">q</a>',
    '\u00010\u0001 \u00000\u0000 \u0001999\u0001',
  ].join('\n\n');
  const h = M.html(evil);
  const tags = [...h.matchAll(/<([a-z][\w-]*)((?:"[^"]*"|[^">])*)>/gi)];
  const okTags = new Set(['div', 'p', 'strong', 'em', 'del', 'code', 'pre', 'span', 'button', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'ul', 'ol', 'li', 'blockquote', 'hr', 'h3', 'h4', 'h5', 'h6']);
  for (const [, tag, attrs] of tags) {
    assert.ok(okTags.has(tag), `不该出现 <${tag}>`);
    const names = [...attrs.replace(/"[^"]*"/g, '""').matchAll(/([\w-]+)=/g)].map((m) => m[1]);
    for (const n of names) assert.ok(['class', 'href', 'target', 'rel', 'data-action', 'data-path', 'role', 'tabindex', 'start', 'type'].includes(n), `不该有属性 ${n}`);
  }
  for (const [, href] of h.matchAll(/href="([^"]*)"/g)) assert.match(href, /^(https?:\/\/|javascript:void\(0\)$)/);
  assert.doesNotMatch(h, /undefined/);
  assert.doesNotMatch(M.plain(evil), /undefined/);
  // 链接地址里夹着代码：不当成链接，占位符不会漏进 href
  assert.doesNotMatch(M.html('[x](https://a.com/```js\ny```) [y](https://a.com/`b`)'), /href="[^"]*[<\u0000-\u0002]/);
});

test('链接文字里的行内代码能显示；“*.ts 和 *.js”不当成斜体', () => {
  assert.match(M.html('[`app.md`](https://example.com/x)'), /<a href="https:\/\/example\.com\/x"[^>]*><code>app\.md<\/code><\/a>/);
  assert.match(M.html('改了 *.ts 和 *.js 两类'), /改了 \*\.ts 和 \*\.js 两类/);
});

test('纯文字版去掉符号、保留文字；网页和推送两份规则一致', () => {
  const cases: [string, string][] = [
    ['**下一张是 #1622（文档小单）**：\n已核实 `sdk/docs/app.md`', '下一张是 #1622（文档小单）：\n已核实 sdk/docs/app.md'],
    ['## 结论\n- 甲\n1. 乙\n> 丙', '结论\n• 甲\n1. 乙\n丙'],
    ['看[文档](https://example.com/a)和 ~~旧的~~ *新的*', '看文档和 旧的 新的'],
    ['```js\nconst a = 1;\n```', 'const a = 1;'],
    ['| 项 | 值 |\n|---|---|\n| a | b |', '项 · 值\na · b'],
    ['改了 *.ts 和 `**/*.js`，用 snake_case_name', '改了 *.ts 和 **/*.js，用 snake_case_name'],
    ['被截断的 **重点没写完…', '被截断的 重点没写完…'],
    ['被截断的 [链接](https://example.com/…', '被截断的 链接'],
    ['2 * 3 = 6，#1299 已上线', '2 * 3 = 6，#1299 已上线'],
    ['> 30 天', '> 30 天'],
    ['', ''],
  ];
  for (const [src, want] of cases) {
    assert.equal(plainText(src), want);
    assert.equal(M.plain(src), want);
  }
});

test('推送总出口去掉符号', () => {
  const src = fs.readFileSync(new URL('./push.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export async function notify('));
  assert.ok(body.indexOf('body = plainText(body)') > 0 && body.indexOf('body = plainText(body)') < body.indexOf('sendToDevices('));
});
