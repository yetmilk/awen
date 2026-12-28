// 交互稿存储：npx tsx --test src/artifacts.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARTIFACT_LIMITS, ArtifactStore, artifactUrl, artifactView, htmlTitle, verifyArtifact } from './artifacts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'art-'));

test('同事项同标题再交是新版本；内容没变不加版本；旧版本不变；换事项 / 换标题是另一份', () => {
  const dir = tmp();
  const s = new ArtifactStore(dir);
  const a1 = s.add({ acc: 'u', taskId: 't1', sessionId: 'w1', title: '记账首页', html: '<p>v1</p>', caption: '第一版', now: 1000 });
  assert.equal(a1.version.v, 1);
  assert.ok(a1.fresh);
  const a2 = s.add({ acc: 'u', taskId: 't1', sessionId: 'w2', title: ' 记账首页 ', html: '<p>v2</p>', now: 2000 });
  assert.equal(a2.rec.id, a1.rec.id, '同标题（不计首尾空白）是同一份稿');
  assert.equal(a2.version.v, 2);
  assert.equal(a2.version.sessionId, 'w2', '别的工人也能接着交新版本');
  const same = s.add({ acc: 'u', taskId: 't1', sessionId: 'w2', title: '记账首页', html: '<p>v2</p>', now: 3000 });
  assert.equal(same.fresh, false);
  assert.equal(same.version.v, 2, '内容没变还是 v2');
  assert.equal(s.read(a1.rec, 1)!.toString(), '<p>v1</p>', 'v1 不被改');
  assert.equal(s.read(a1.rec, 2)!.toString(), '<p>v2</p>');
  assert.equal(s.read(a1.rec, 3), null);
  assert.notEqual(s.add({ acc: 'u', taskId: 't2', sessionId: 'w3', title: '记账首页', html: '<p>x</p>' }).rec.id, a1.rec.id, '另一个事项另算');
  assert.notEqual(s.add({ acc: 'u', taskId: 't1', sessionId: 'w1', title: '设置页', html: '<p>x</p>' }).rec.id, a1.rec.id, '另一个标题另算');
  assert.notEqual(s.add({ acc: 'v', taskId: 't1', sessionId: 'w1', title: '记账首页', html: '<p>x</p>' }).rec.id, a1.rec.id, '别的账号另算');
  // 不属于事项的：按工人会话归
  const n1 = s.add({ acc: 'u', sessionId: 'solo', title: '草稿', html: '1' });
  assert.equal(s.add({ acc: 'u', sessionId: 'solo', title: '草稿', html: '2' }).rec.id, n1.rec.id);
  assert.notEqual(s.add({ acc: 'u', sessionId: 'other', title: '草稿', html: '2' }).rec.id, n1.rec.id);
  assert.deepEqual(s.list('u', 't1').map((r) => r.title).sort(), ['设置页', '记账首页'].sort());

  // 重启后还在
  const s2 = new ArtifactStore(dir);
  assert.equal(s2.get(a1.rec.id)!.versions.length, 2);
  assert.equal(s2.read(s2.get(a1.rec.id)!, 1)!.toString(), '<p>v1</p>');
});

test('空的、太大的不收；版本数有上限', () => {
  const s = new ArtifactStore(tmp());
  assert.throws(() => s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: 'x', html: '' }), /空/);
  assert.throws(() => s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: 'x', html: 'x'.repeat(ARTIFACT_LIMITS.htmlMax + 1) }), /太大/);
  const max = ARTIFACT_LIMITS.versionsMax;
  ARTIFACT_LIMITS.versionsMax = 2;
  try {
    s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: 'y', html: '1' });
    s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: 'y', html: '2' });
    assert.throws(() => s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: 'y', html: '3' }), /换个标题/);
  } finally {
    ARTIFACT_LIMITS.versionsMax = max;
  }
});

test('事项关闭 30 天后删；总量超了先删最旧的稿', () => {
  const dir = tmp();
  const s = new ArtifactStore(dir);
  const now = 1_800_000_000_000;
  const a = s.add({ acc: 'u', taskId: 'closed', sessionId: 'w', title: 'a', html: 'aaaa', now });
  const b = s.add({ acc: 'u', taskId: 'open', sessionId: 'w', title: 'b', html: 'bbbb', now });
  assert.equal(s.prune((_acc, t) => (t === 'closed' ? now : undefined), now + 31 * 86400_000), 1);
  assert.equal(s.get(a.rec.id), undefined);
  assert.ok(s.get(b.rec.id));
  assert.ok(!fs.readdirSync(path.join(dir, 'artifacts', 'files')).some((f) => f.startsWith(a.rec.id)), '文件也删了');

  const max = ARTIFACT_LIMITS.totalMax;
  ARTIFACT_LIMITS.totalMax = 10;
  try {
    const c = s.add({ acc: 'u', taskId: 'open', sessionId: 'w', title: 'c', html: 'cccccccc', now: now + 1 });
    assert.equal(s.get(b.rec.id), undefined, '最旧的 b 被删');
    assert.ok(s.get(c.rec.id), '正在交的这份留着');
  } finally {
    ARTIFACT_LIMITS.totalMax = max;
  }
});

test('看稿链接：只对这一版、这个账号，过期失效；网页拿到的版本列表带链接', () => {
  const r = { acc: 'u', id: 'abcdefgh12' };
  const now = 1_800_000_000_000;
  const sig = new URL(artifactUrl('k'.repeat(32), r, 2, now), 'http://x').searchParams.get('s')!;
  assert.ok(verifyArtifact('k'.repeat(32), r, 2, sig, now + 1000));
  assert.ok(!verifyArtifact('k'.repeat(32), r, 1, sig, now + 1000), '别的版本不行');
  assert.ok(!verifyArtifact('k'.repeat(32), { ...r, acc: 'v' }, 2, sig, now + 1000), '别的账号不行');
  assert.ok(!verifyArtifact('j'.repeat(32), r, 2, sig, now + 1000), '别的密钥不行');
  assert.ok(verifyArtifact('k'.repeat(32), r, 2, sig, now + ARTIFACT_LIMITS.linkMs - 1), '至少 24 小时有效');
  assert.ok(!verifyArtifact('k'.repeat(32), r, 2, sig, now + ARTIFACT_LIMITS.linkMs + ARTIFACT_LIMITS.linkStepMs + 1), '过期不行');
  assert.ok(!verifyArtifact('k'.repeat(32), r, 2, 'garbage', now));

  const s = new ArtifactStore(tmp());
  const a = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '稿', html: '1', caption: '初稿' });
  s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '稿', html: '2' });
  const view = artifactView('k'.repeat(32), a.rec);
  assert.equal(view.title, '稿');
  assert.deepEqual(view.versions.map((x) => x.v), [1, 2]);
  assert.equal(view.versions[0].caption, '初稿');
  assert.match(view.versions[1].url, new RegExp(`^/api/artifact/${a.rec.id}/2\\?s=\\d+\\.`));
  assert.ok(!JSON.stringify(view).includes('"hash"'), '不把内部字段发给网页');
});

test('从 HTML 取标题', () => {
  assert.equal(htmlTitle('<html><head><title> 记账 &amp; 预算 </title>'), '记账 & 预算');
  assert.equal(htmlTitle('<p>没有标题</p>'), '');
});

test('稿子页面注入点选标注脚本：放在 </body> 前；没有 </body> 放最后；原文不变', async () => {
  const { withBridge } = await import('./artifacts');
  const a = withBridge(Buffer.from('<html><body><p>中文</p></BODY></html>')).toString();
  assert.match(a, /<p>中文<\/p>\n<script data-errand="bridge">[\s\S]*__errand[\s\S]*<\/script>\n<\/BODY><\/html>$/);
  assert.equal((a.match(/<\/script>/g) ?? []).length, 2, '脚本里没有提前结束的 </script>（保底 + 标注两段）');
  const b = withBridge(Buffer.from('<p>x</p>')).toString();
  assert.ok(b.startsWith('<script data-errand="guard">') && b.includes('</script><p>x</p>\n<script data-errand="bridge">') && b.endsWith('</script>\n'));
});

test('标注意见：检查、存、取、给 AI 的文字（版本、意见、选择器）；版本不存在不收', async () => {
  const { cleanNotes, notesText } = await import('./artifacts');
  const s = new ArtifactStore(tmp());
  const { rec } = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '记账首页', html: '1' });
  s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '记账首页', html: '2' });
  assert.throws(() => cleanNotes({ v: 0, items: [{ note: 'x' }] }), /版本/);
  assert.throws(() => cleanNotes({ v: 1, items: [{ note: '  ' }] }), /没有意见/);
  const data = cleanNotes({
    v: 2,
    overall: '整体再紧凑一点',
    items: [
      { note: '数字再大一点', selector: '#total', text: '¥265', kind: '这段文字', preview: { html: '<div style="font-size:32px">¥265</div>', w: 120, h: 40, bg: 'rgb(28, 25, 23)' } },
      { note: '加号放右下角', selector: '#add', text: '记一笔', kind: '按钮', preview: { html: 'x'.repeat(200 * 1024), w: 10, h: 10, bg: 'red;}</style><script>' } },
      { note: '', selector: '#nothing' },
    ],
  });
  assert.equal(data.items.length, 2, '空意见丢掉');
  assert.equal(data.items[0].preview!.bg, 'rgb(28, 25, 23)');
  assert.equal(data.items[1].preview, undefined, '太大的缩略图丢掉（意见留着）');
  assert.throws(() => s.addNotes(rec, { ...data, v: 9 }), /没有 v9/);
  const n = s.addNotes(rec, data);
  assert.deepEqual(new ArtifactStore(s['dir'].replace(/[\\/]files$/, '').replace(/[\\/]artifacts$/, '')).readNotes(rec, n.id)?.items.length, 2, '重启后还在');
  assert.equal(s.readNotes(rec, 'nope'), null);
  const text = notesText(rec, n);
  assert.match(text, /^我对交互稿「记账首页」v2 标了 2 处意见：/);
  assert.match(text, /1\. 数字再大一点\n   位置：「¥265」这段文字（选择器 #total）/);
  assert.match(text, /2\. 加号放右下角\n   位置：「记一笔」按钮（选择器 #add）/);
  assert.match(text, /整体：整体再紧凑一点/);
  assert.match(text, /同一个标题「记账首页」再交，就是新版本 v3/);
  assert.ok(text.endsWith(`[[交互稿标注 ${rec.id}/${n.id}]]`), '最后一行是给网页认的标记');
  assert.ok(!text.includes('<div'), '缩略图不进给 AI 的文字');
});

test('按这版实现：带看稿链接（raw）、这一版全部意见（之前发的 + 这次带上的）、补充；别的版本的意见不带；版本不对不收', async () => {
  const { handleArtifactApi, cleanImplement } = await import('./artifacts');
  const { Readable } = await import('node:stream');
  const s = new ArtifactStore(tmp());
  const { rec } = s.add({ acc: 'u', taskId: 't', sessionId: 'w1', title: '记账首页', html: '1', caption: '初稿', name: 'out/ledger.html' });
  s.add({ acc: 'u', taskId: 't', sessionId: 'w2', title: '记账首页', html: '2', caption: '换成深色', name: 'out/ledger.html' });
  s.addNotes(rec, { v: 1, items: [{ note: 'v1 的意见', selector: '#a' }] });
  s.addNotes(rec, { v: 2, overall: '整体紧凑一点', items: [{ note: '数字再大一点', selector: '#total', text: '¥265', kind: '这段文字' }] });
  const call = async (id: string, body: unknown, headers: Record<string, string> = { host: 'errand.example.com', 'x-forwarded-proto': 'https' }, pub = '') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers }) as never;
    let out: { status: number; body: any } | null = null;
    const handled = await handleArtifactApi(req, {} as never, new URL(`http://x/api/artifacts/${id}/implement`), 'u', s, 'secret', (_r, status, b) => (out = { status, body: b }), pub);
    return { handled, out: out! };
  };
  assert.throws(() => cleanImplement({ v: 'x' }), /版本/);
  assert.deepEqual(cleanImplement({ v: 2 }).notes, null, '没有标注也能交');

  const { out } = await call(rec.id, { v: 2, extra: '先只做首页', items: [{ note: '加号放右下角', selector: '#add', text: '记一笔', kind: '按钮' }] });
  assert.equal(out.status, 200);
  const text: string = out.body.text;
  assert.equal(out.body.count, 2);
  assert.match(text, /^请按交互稿「记账首页」v2 实现/);
  assert.match(text, /共 2 版，我选的是 v2）：换成深色/);
  assert.match(text, new RegExp(`https://errand\\.example\\.com/api/artifact/${rec.id}/2\\?s=[\\w.-]+&raw=1`), '带对外看稿链接，原样页面');
  assert.match(text, /交这一版的会话：w2，工作目录里的文件 out\/ledger\.html/);
  assert.match(text, /这一版的标注意见（2 条/);
  assert.match(text, /1\. 数字再大一点\n   位置：「¥265」这段文字（选择器 #total）/);
  assert.match(text, /2\. 加号放右下角\n   位置：「记一笔」按钮（选择器 #add）/);
  assert.match(text, /整体意见：整体紧凑一点/);
  assert.match(text, /补充：先只做首页/);
  assert.ok(!text.includes('v1 的意见'), '别的版本的意见不带');
  assert.ok(text.endsWith(`[[交互稿实现 ${rec.id}/2/2]]`), '最后一行是给网页认的标记');
  assert.equal(rec.notes!.length, 3, '这次带上的标注也存成一批');

  // 配了 PUBLIC_URL 用它；没有标注、没有 Host 也能交（就不带链接）
  const r2 = await call(rec.id, { v: 1 }, {}, 'https://pub.example');
  assert.match(r2.out.body.text, new RegExp(`https://pub\\.example/api/artifact/${rec.id}/1\\?`));
  assert.match(r2.out.body.text, /这一版的标注意见（1 条/);
  const r3 = await call(rec.id, { v: 1 }, {});
  assert.ok(!r3.out.body.text.includes('/api/artifact/'));
  assert.ok(r3.out.body.text.endsWith(`[[交互稿实现 ${rec.id}/1/1]]`));
  await assert.rejects(call(rec.id, { v: 7 }), /没有 v7/);
  const r4 = await call('nope-nope-nope', { v: 1 });
  assert.equal(r4.out.status, 404);
});

test('入口列表：按会话查到所属事项的全部稿，含归入事项之前交的；别的事项、别的账号的不给；单会话事项不叫它派工人', async () => {
  const { handleArtifactApi } = await import('./artifacts');
  const { Readable } = await import('node:stream');
  const s = new ArtifactStore(tmp());
  const early = s.add({ acc: 'u', sessionId: 'w1', title: '早稿', html: '1', now: 1 }).rec;
  s.add({ acc: 'u', taskId: 't', sessionId: 'w1', title: '方案·手机', html: '2', now: 2 });
  s.add({ acc: 'u', taskId: 't2', sessionId: 'w9', title: '别的事项', html: '3' });
  s.add({ acc: 'v', sessionId: 'w1', title: '别人的', html: '4' });
  const t = { id: 't', sessionIds: ['w1'], direct: true };
  const taskOf = (q: { taskId?: string; sessionId?: string }) => (q.taskId === 't' || q.sessionId === 'w1' ? t : undefined);
  const call = async (p: string, body?: unknown) => {
    let out: any;
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method: body ? 'POST' : 'GET', headers: {} }) as never;
    await handleArtifactApi(req, {} as never, new URL(`http://x/api/artifacts${p}`), 'u', s, 'k', (_r, _s, b) => (out = b), '', taskOf);
    return out;
  };
  for (const q of ['?session=w1', '?task=t']) assert.deepEqual((await call(q)).artifacts.map((a: any) => [a.title, a.taskId]), [['方案·手机', 't'], ['早稿', 't']], q);
  assert.deepEqual((await call('?session=w9')).artifacts, [], '事项里的稿不会从不相干的会话漏出来');
  assert.match((await call(`/${early.id}/implement`, { v: 1 })).text, /把这一版做进项目里。/);
});

test('htmlKind：区分交互设计稿（draft）与清单 / 报告 / 视频索引类普通 HTML（page）', async () => {
  const { artifactView, htmlKind } = await import('./artifacts');
  // 典型的清单 / 报告 / 视频索引 → page
  assert.equal(htmlKind({ name: 'out/index.html', title: '视频清单', html: '<!doctype html><title>视频清单</title><ul><li>a.mp4</li></ul>' }), 'page');
  assert.equal(htmlKind({ name: 'out/index.html', title: '狼王动捕对比', html: '<!doctype html><title>狼王动捕对比</title><table><tr><td>v1.mp4</td><td>v2.mp4</td></tr></table>' }), 'page');
  assert.equal(htmlKind({ name: 'out/view.html', title: '动作预览', html: '<!doctype html><video src="a.mp4" controls></video>' }), 'page');
  assert.equal(htmlKind({ name: 'out/qa-report.html', title: '回归结果', html: '<!doctype html><h1>回归结果</h1>' }), 'page');
  assert.equal(htmlKind({ name: 'out/index.html', title: '狼王动捕对比', html: '<!doctype html><p>1. 慢跑</p>', companionVideo: true }), 'page');
  assert.equal(htmlKind({ name: 'out/home.html', title: '首页', html: '<!doctype html><meta name="errand-kind" content="report"><h1>首页</h1>' }), 'page');

  // 真正的交互设计稿 → draft
  assert.equal(htmlKind({ name: 'out/宣传页改版.html', title: '宣传页改版', html: '<!doctype html><h1>宣传页改版</h1>' }), 'draft');
  assert.equal(htmlKind({ name: 'out/home.html', title: '记账首页', caption: '最简单的列表 + 记一笔', html: '<!doctype html><button>记一笔</button>' }), 'draft');
  assert.equal(htmlKind({ name: 'out/report-ui.html', title: '报表页面交互稿', html: '<!doctype html><h1>数据报表</h1>' }), 'draft');
  assert.equal(htmlKind({ name: 'out/report.html', title: '报表', html: '<!doctype html><meta name="errand-kind" content="draft"><h1>报表</h1>' }), 'draft');
  assert.equal(htmlKind({ name: 'out/Ledger.tsx', title: '记账首页 React', html: '<!doctype html><meta name="generator" content="errand-tsx"><div id="root"></div>', companionVideo: true }), 'draft');

  // ArtifactStore 存下 docKind 并透给 artifactView
  const s = new ArtifactStore(tmp());
  const { rec: pageRec } = s.add({ acc: 'u', taskId: 't1', sessionId: 'w1', title: '视频清单', name: 'out/index.html', html: '<!doctype html><video src="a.mp4"></video>' });
  const { rec: draftRec } = s.add({ acc: 'u', taskId: 't1', sessionId: 'w1', title: '首页改版', name: 'out/home.html', html: '<!doctype html><h1>首页</h1>' });
  assert.equal(artifactView('k', pageRec).docKind, 'page');
  assert.equal(artifactView('k', draftRec).docKind, undefined);
});
