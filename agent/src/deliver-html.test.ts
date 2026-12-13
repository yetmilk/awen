// 工人交交互稿（单文件 HTML）：npx tsx --test src/deliver-html.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HTML_MAX, checkDeliverable, prepareDeliverables } from './deliver';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deliver-html-')));

test('.html 当交互稿收：内容直接带上，标题、说明照写；太大的不收', async () => {
  const ws = tmp();
  fs.mkdirSync(path.join(ws, 'out'));
  const html = '<!doctype html><title>记账首页</title><button onclick="x()">记一笔</button>';
  fs.writeFileSync(path.join(ws, 'out/proto.html'), html);
  fs.writeFileSync(path.join(ws, 'out/big.htm'), 'x'.repeat(HTML_MAX + 1));
  assert.equal(checkDeliverable(ws, 'out/proto.html').kind, 'html');
  assert.throws(() => checkDeliverable(ws, 'out/big.htm'), /HTML 太大/);
  assert.throws(() => checkDeliverable(ws, '../x.html'), /工作目录/);

  const r = await prepareDeliverables(ws, `html-${process.pid}`, [
    { path: 'out/proto.html', title: ' 记账首页 ', caption: '加了预算条' },
    { path: 'out/proto.html' }, // 同一内容只算一次
    { path: 'out/big.htm' },
  ]);
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.kind, 'html');
  assert.equal(it.name, 'out/proto.html');
  assert.equal(it.title, '记账首页');
  assert.equal(it.caption, '加了预算条');
  assert.equal(it.html, html);
  assert.equal(it.path, undefined, '交互稿不用快照路径');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /big\.htm：HTML 太大/);
});

test('.tsx / .jsx 当 React 交互稿收：源码带上、标明 src，由 relay 编译', async () => {
  const ws = tmp();
  fs.mkdirSync(path.join(ws, 'out'));
  const tsx = "import { useState } from 'react';\nexport default function App() { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{n}</button>; }\n";
  fs.writeFileSync(path.join(ws, 'out/App.tsx'), tsx);
  fs.writeFileSync(path.join(ws, 'out/Card.JSX'), 'export default () => <div/>;');
  assert.deepEqual(checkDeliverable(ws, 'out/App.tsx').src, 'tsx');
  assert.deepEqual(checkDeliverable(ws, 'out/Card.JSX').src, 'jsx');
  assert.equal(checkDeliverable(ws, 'out/App.tsx').kind, 'html');
  const r = await prepareDeliverables(ws, `tsx-${process.pid}`, [{ path: 'out/App.tsx', title: '计数器' }, { path: 'out/Card.JSX' }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.items[0].src, 'tsx');
  assert.equal(r.items[0].html, tsx);
  assert.equal(r.items[0].title, '计数器');
  assert.equal(r.items[1].src, 'jsx');
});
