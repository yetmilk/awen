// 标在旧版交互稿上的意见对应到最新一版：npx tsx --test src/notesonto.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ArtifactStore, handleArtifactApi, implementFor } from './artifacts';

function setup(versions = 3) {
  const s = new ArtifactStore(fs.mkdtempSync(path.join(os.tmpdir(), 'onto-')));
  let rec!: ReturnType<ArtifactStore['add']>['rec'];
  for (let i = 1; i <= versions; i++) rec = s.add({ acc: 'u', taskId: 't', sessionId: 'w', title: '首页', html: `${i}`, caption: `说明${i}` }).rec;
  const post = async (action: string, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: {} }) as never;
    let out: any;
    await handleArtifactApi(req, {} as never, new URL(`http://x/api/artifacts/${rec.id}/${action}`), 'u', s, 'k', (_r, _s, b) => (out = b), 'https://awen.example');
    return out;
  };
  return { s, rec, post };
}

test('标在 v1、最新是 v3：以 v3 为底稿、保留 v2 v3 改好的、逐条写明落到哪里、带 v3 的页面', async () => {
  const { rec, post } = setup();
  const r = await post('notes', { v: 1, onto: 3, items: [
    { note: '大一点', selector: '#a', text: '买', kind: '按钮', to: { state: 'same', selector: 'main > #a' } },
    { note: '换成橙色', selector: '#b', to: { state: 'changed', selector: '#b2', text: '立即购买', ok: true } },
    { note: '去掉', selector: '#c', to: { state: 'missing', ok: true } },
    { note: '居中', selector: '#d', to: { state: 'unseen' } },
    { note: '没核对的', selector: '#e' },
  ] });
  assert.equal(r.notes.onto, 3);
  const t: string = r.text;
  assert.match(t, /^我对交互稿「首页」v1 标了 5 处意见（最新稿是 v3，都改在 v3 上）：/);
  assert.match(t, /对应到 v3：选择器 main > #a\n/);
  assert.match(t, /对应到 v3：选择器 #b2（v3 里这一处已经改过，现在是「立即购买」；我看过了，仍按这条改）/);
  assert.match(t, /v3 里没找到这一处（可能删了或大改过；我看过了，仍按这条改）/);
  assert.equal(t.match(/v3 里的位置没核对上/g)!.length, 2);
  assert.match(t, /以最新的 v3 为底稿改.*v2、v3 已经改好的内容都保留，不要退回旧版。（v2 说明2；v3 说明3）/);
  assert.match(t, new RegExp(`https://awen\\.example/api/artifact/${rec.id}/3\\?s=[\\w.-]+&raw=1`));
  assert.match(t, /就是新版本 v4）/);
});

test('标在最新一版：和以前一样，不多说；网页发来的对应结果不用', async () => {
  const { post } = setup();
  const r = await post('notes', { v: 3, onto: 3, items: [{ note: 'x', selector: '#a', to: { state: 'same', selector: '#zz' } }] });
  assert.equal(r.notes.onto, undefined);
  assert.ok(!/底稿|对应到|#zz/.test(r.text), r.text);
});

test('网页对应的是 v2，发到时已经有 v3：对应结果作废，还是以 v3 为底稿', async () => {
  const { post } = setup();
  const r = await post('notes', { v: 1, onto: 2, items: [{ note: 'x', selector: '#a', to: { state: 'same', selector: '#zz' } }] });
  assert.equal(r.notes.onto, 3);
  assert.ok(!r.text.includes('#zz') && /v3 里的位置没核对上/.test(r.text), r.text);
});

test('几版的意见合成一批：写明各自标在哪版；同一处的两条互相点名；没有的版本不收', async () => {
  const { s, rec, post } = setup();
  const r = await post('notes', { v: 3, onto: 3, items: [
    { note: '改小', selector: '#old', text: '标题', v: 1, to: { state: 'same', selector: '#h' } },
    { note: '改大', selector: '#h', text: '标题' },
  ] });
  assert.match(r.text, /「首页」v1、v3 标了 2 处意见/);
  assert.match(r.text, /1\. 改小\n   位置：v1 的「标题」（选择器 #old）\n   对应到 v3：选择器 #h；和第 2 条说的是同一处/);
  await assert.rejects(post('notes', { v: 3, items: [{ note: 'x', selector: '#a', v: 8 }] }), /没有 v8/);
  // 按 v3 实现：两条都带，v1 那条换成 v3 里的选择器；按 v1 实现：只带标在 v1 的，选择器还是 v1 的；v2 没有
  const at = (v: number) => implementFor(s, 'k', rec, v, '', true);
  assert.equal(at(3).count, 2);
  assert.match(at(3).text, /改小（原来标在 v1 上）\n   位置：「标题」（选择器 #h）/);
  assert.equal(at(1).count, 1);
  assert.match(at(1).text, /选择器 #old/);
  assert.equal(at(2).count, 0);
});

test('整体意见分版记：只有旧版写了整体意见也算标在旧版；按哪版实现带哪版的', async () => {
  const { s, rec, post } = setup();
  const r = await post('notes', { v: 3, onto: 3, overalls: [{ v: 1, text: '太挤' }, { v: 3, text: '颜色好' }], items: [{ note: 'x', selector: '#a' }] });
  assert.equal(r.notes.onto, 3);
  assert.match(r.text, /「首页」v1、v3 标了/);
  assert.match(r.text, /整体：对 v1：太挤；对 v3：颜色好/);
  const at = (v: number) => implementFor(s, 'k', rec, v, '', true).text;
  assert.match(at(1), /整体意见：太挤/);
  assert.ok(!at(1).includes('颜色好') && !/太挤|颜色好/.test(at(2)));
  assert.match(at(3), /整体意见：太挤（原来对 v1 说的）；颜色好/);
});

test('太长会被聊天截掉结尾：不收、也不存，让用户分两次发', async () => {
  const { rec, post } = setup();
  await assert.rejects(post('notes', { v: 1, items: Array.from({ length: 60 }, () => ({ note: '长'.repeat(400), selector: '#a' })) }), /分两次发/);
  assert.equal(rec.notes, undefined);
});
