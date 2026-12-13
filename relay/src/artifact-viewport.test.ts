// 交互稿声明的屏幕（手机竖屏 / 电脑端宽屏）：npx tsx --test src/artifact-viewport.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactStore, artifactForm, artifactView, htmlViewport } from './artifacts';
import { compileTsx, tsxViewport } from './tsxcompile';

test('htmlViewport：errand-viewport 声明、写死的宽 viewport、默认手机', () => {
  assert.equal(htmlViewport('<p>x</p>'), 'phone');
  assert.equal(htmlViewport('<head><meta name="viewport" content="width=device-width,initial-scale=1"></head>'), 'phone');
  assert.equal(htmlViewport('<head><meta name="errand-viewport" content="desktop"></head>'), 'desktop');
  assert.equal(htmlViewport(`<meta content='desktop' name='errand-viewport'>`), 'desktop', '属性顺序、单引号');
  assert.equal(htmlViewport('<META NAME=errand-viewport CONTENT=Desktop>'), 'desktop', '大小写、不带引号');
  assert.equal(htmlViewport('<meta name="errand-viewport" content="phone"><meta name="viewport" content="width=1280">'), 'phone', '明确声明手机优先');
  assert.equal(htmlViewport('<meta name="viewport" content="width=1280, initial-scale=1">'), 'desktop', '写死 1280 宽');
  assert.equal(htmlViewport('<meta name="viewport" content="width=600">'), 'phone');
  assert.equal(htmlViewport('<body><p>&lt;meta name="errand-viewport" content="desktop"&gt;</p></body>'), 'phone', '正文里转义的文字不算');
  const skel = fs.readFileSync(new URL('../../docs/artifact-desktop-skeleton.html', import.meta.url), 'utf8');
  assert.equal(htmlViewport(skel), 'desktop', 'docs 里的电脑端骨架是电脑端稿');
});

test('存版本时记下电脑端；看稿接口带 viewport（旧版本 / 手机稿是 phone）', () => {
  const s = new ArtifactStore(fs.mkdtempSync(path.join(os.tmpdir(), 'artvp-')));
  const a = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '首页', html: '<p>phone</p>' });
  const b = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '首页', html: '<meta name="errand-viewport" content="desktop"><p>desk</p>' });
  assert.equal(a.version.viewport, undefined);
  assert.equal(b.version.viewport, 'desktop');
  const v = artifactView('x'.repeat(40), b.rec);
  assert.deepEqual(v.versions.map((x) => x.viewport), ['phone', 'desktop']);
});

test('React 稿：源码注释 errand-viewport: desktop → 编出来的 HTML 带声明', async () => {
  assert.equal(tsxViewport('// errand-viewport: desktop\nexport default () => null'), 'desktop');
  assert.equal(tsxViewport("export const errandViewport = 'desktop';"), 'desktop');
  assert.equal(tsxViewport('export default () => null'), 'phone');
  const src = '// errand-viewport: desktop\nexport default function App() { return <div className="p-4">宽屏</div>; }';
  const html = await compileTsx(src, { name: 'out/desk.tsx', title: '宽屏' });
  assert.equal(htmlViewport(html), 'desktop');
  const phone = await compileTsx('export default function App() { return <div>手机</div>; }', { name: 'out/p.tsx', title: '手机' });
  assert.equal(htmlViewport(phone), 'phone');
});

test('手机版 / 电脑版配对：标题末尾的形态标注，没标按声明；只在同事项里配', () => {
  const f = (title: string, viewport?: 'desktop') => artifactForm({ title, versions: [{ v: 1, at: 0, size: 1, hash: '', sessionId: '', ...(viewport ? { viewport } : {}) }] });
  assert.deepEqual(f('事项页·手机'), { base: '事项页', form: 'phone' });
  assert.deepEqual(f('事项页·电脑'), { base: '事项页', form: 'desktop' });
  assert.deepEqual(f('事项页（电脑端）'), { base: '事项页', form: 'desktop' });
  assert.deepEqual(f('事项页 - 桌面版'), { base: '事项页', form: 'desktop' });
  assert.deepEqual(f('事项页', 'desktop'), { base: '事项页', form: 'desktop' }, '没标形态按声明');
  assert.deepEqual(f('手机'), { base: '手机', form: 'phone' }, '整个标题就是“手机”不当后缀');

  const s = new ArtifactStore(fs.mkdtempSync(path.join(os.tmpdir(), 'artpair-')));
  const D = '<meta name="errand-viewport" content="desktop">';
  const ph = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '事项页·手机', html: '<p>p</p>' }).rec;
  const pc = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '事项页·电脑', html: D + '<p>d</p>' }).rec;
  const other = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '设置页·手机', html: '<p>x</p>' }).rec;
  s.add({ acc: 'u', taskId: 't2', sessionId: 'w', title: '设置页·电脑', html: D }); // 别的事项：不配
  assert.equal(s.pairOf(ph)?.id, pc.id);
  assert.equal(s.pairOf(pc)?.id, ph.id);
  assert.equal(s.pairOf(other), undefined);
  const v = artifactView('x'.repeat(40), pc, Date.now(), s);
  assert.equal(v.form, 'desktop');
  assert.deepEqual(v.pair, { id: ph.id, title: '事项页·手机', form: 'phone' });
  assert.equal(artifactView('x'.repeat(40), other, Date.now(), s).pair, undefined);
});
