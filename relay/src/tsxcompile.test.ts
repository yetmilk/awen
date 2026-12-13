// React / TSX 交互稿编译：npx tsx --test src/tsxcompile.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanItem } from './deliver';
import { compileDeliver, compileFailText, compileTsx, FEEDBACK_MAX_PER_HOUR, hasTsx, takeFeedbackSlot, TsxError } from './tsxcompile';

const FIXTURE = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/ledger.tsx'), 'utf8');

test('真实示例稿（React + lucide + recharts + Tailwind）编成单文件 HTML', async () => {
  const html = await compileTsx(FIXTURE, { name: 'out/ledger.tsx', title: '记账首页' });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<title>记账首页<\/title>/);
  assert.match(html, /<div id="root"><\/div>/);
  // Tailwind：只生成用到的 class（含 preflight）
  assert.match(html, /\.bg-slate-50\{/);
  assert.match(html, /\.rounded-2xl\{/);
  assert.match(html, /\.bg-white\\\/25\{/);
  assert.doesNotMatch(html, /\.bg-pink-900\{/);
  // 不引外部脚本 / 样式（全内联）
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  assert.doesNotMatch(html, /@import/);
  // 脚本里没有提前结束 <script> 的字样
  assert.equal((html.match(/<\/script/gi) ?? []).length, 2);
  assert.ok(html.endsWith('</script></body></html>'));
  assert.ok(Buffer.byteLength(html) < 2 * 1024 * 1024, `太大：${Buffer.byteLength(html)}`);
  // 生产版 React（不带开发版的警告代码）
  assert.doesNotMatch(html, /react\.development/);
});

test('只许 import 白名单里的库：别的库、别的文件、网址都报错（带文件名和行号）', async () => {
  const cases: [string, RegExp][] = [
    [`import axios from 'axios';\nexport default function App(){return <div>{String(axios)}</div>}`, /不能 import "axios"：只能用 react、react-dom、lucide-react、recharts/],
    [`import x from './data';\nexport default function App(){return <div>{x}</div>}`, /不能 import 别的文件/],
    [`import x from 'https://esm.sh/react';\nexport default function App(){return <div>{String(x)}</div>}`, /不能从网上 import/],
    [`import fs from 'node:fs';\nexport default function App(){return <div>{String(fs)}</div>}`, /不能 import "node:fs"/],
  ];
  for (const [src, re] of cases) {
    await assert.rejects(compileTsx(src, { name: 'out/a.tsx' }), (e: Error) => {
      assert.ok(e instanceof TsxError);
      assert.match(e.message, re);
      assert.match(e.message, /out\/a\.tsx 第 1 行/);
      return true;
    });
  }
  // 白名单库的子路径可以
  await compileTsx(`import { useState } from 'react';\nimport { Plus } from 'lucide-react';\nexport default function App(){const [n]=useState(1);return <div className="p-4"><Plus/>{n}</div>}`);
});

test('语法错、类型标注、没有默认导出', async () => {
  await assert.rejects(compileTsx(`export default function App() {\n  return <div>\n}\n`, { name: 'App.tsx' }), (e: Error) => {
    assert.match(e.message, /App\.tsx 第 \d+ 行第 \d+ 列/);
    return true;
  });
  await assert.rejects(compileTsx(`export function Foo(){return <div/>}`), /没有默认导出的组件/);
  // TS 类型只擦掉不检查（像 Artifact 一样）：类型不对也照样编
  await compileTsx(`const n: number = 'x' as any;\nexport default function App(){return <div>{n}</div>}`);
  // .jsx
  await compileTsx(`export default function App(){return <div className="text-red-500">hi</div>}`, { jsx: true });
});

test('compileDeliver：TSX 稿换成 HTML 稿（去掉 src、补标题），编不过的拿出来；别的成品原样留', async () => {
  const img = { kind: 'image', name: 'a.png', path: '/x/a.png' };
  const good = { kind: 'html', name: 'out/ledger.tsx', html: FIXTURE, src: 'tsx', caption: 'React 版' };
  const bad = { kind: 'html', name: 'out/bad.tsx', title: '坏稿', html: `import _ from 'lodash';\nexport default function App(){return <div>{String(_)}</div>}`, src: 'tsx' };
  const plain = { kind: 'html', name: 'p.html', html: '<p>hi</p>' };
  assert.ok(hasTsx([img, good]));
  assert.ok(!hasTsx([img, plain]));
  assert.equal(cleanItem(good)!.src, 'tsx');
  assert.equal(cleanItem({ ...good, src: 'vue' })!.src, undefined);

  const t0 = Date.now();
  const { items, failed } = await compileDeliver([img, good, bad, plain]);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], img);
  assert.deepEqual(items[2], plain);
  const out = items[1] as Record<string, unknown>;
  assert.equal(out.kind, 'html');
  assert.equal(out.src, undefined);
  assert.equal(out.title, 'ledger');
  assert.equal(out.caption, 'React 版');
  assert.match(String(out.html), /<div id="root">/);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].name, 'out/bad.tsx');
  assert.match(failed[0].error, /lodash/);
  // 同样的源码第二次直接用缓存
  const t1 = Date.now();
  await compileDeliver([good]);
  assert.ok(Date.now() - t1 < Math.max(50, (t1 - t0) / 2), '第二次应该走缓存');

  const text = compileFailText(failed);
  assert.match(text, /编译失败，没有显示给用户/);
  assert.match(text, /out\/bad\.tsx（「坏稿」）/);
  assert.match(text, /lodash/);
  assert.match(text, /同一个 title/);
});

test('编译错误自动发回：同一会话一小时内最多几次', () => {
  const now = 1_000_000_000;
  for (let i = 0; i < FEEDBACK_MAX_PER_HOUR; i++) assert.ok(takeFeedbackSlot('s1', now + i));
  assert.ok(!takeFeedbackSlot('s1', now + 10));
  assert.ok(takeFeedbackSlot('s2', now + 10));
  assert.ok(takeFeedbackSlot('s1', now + 3600_000 + 1));
});
