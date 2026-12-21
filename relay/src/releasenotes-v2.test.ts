import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ReleaseNotes, readNoteFiles } from './releasenotes';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn2-'));
const put = (dir: string, id: string, v: unknown) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(v));

test('重点新功能：highlight 读成一条 major，细节进 more；图片不存在 / 名字不合法就不带图', () => {
  const notes = tmp(), img = tmp();
  fs.writeFileSync(path.join(img, 'a.png'), 'x');
  fs.writeFileSync(path.join(img, 'a-desk.png'), 'x');
  put(notes, '1-hl', { group: '待办', highlight: { title: '新增待办', text: '一句话记下', image: 'a.png', imageDesk: 'a-desk.png' }, items: ['细节一', ' '] });
  put(notes, '2-noimg', { group: '其他', highlight: { title: '没图', text: '说明', image: 'missing.png' } });
  put(notes, '3-bad', { group: '其他', highlight: { title: '路径', text: '说明', image: '../x.png' } });
  put(notes, '4-old', { group: '其他', items: ['老格式'] });
  put(notes, '5-empty-hl', { group: '其他', highlight: { title: '' }, items: ['标题空就按老格式'] });
  const r = readNoteFiles(notes, img);
  assert.deepEqual(r[0], { id: '1-hl', items: [{ group: '待办', text: '一句话记下', major: true, title: '新增待办', img: 'a.png', imgDesk: 'a-desk.png', more: ['细节一'] }] });
  assert.deepEqual(r[1].items, [{ group: '其他', text: '说明', major: true, title: '没图' }]);
  assert.equal(r[2].items[0].img, undefined);
  assert.deepEqual(r[3].items, [{ group: '其他', text: '老格式' }]);
  assert.deepEqual(r[4].items, [{ group: '其他', text: '标题空就按老格式' }]);
});

test('已存的老历史（没有 major）照常给前端；新旧混在一次更新里', () => {
  const data = tmp(), notes = tmp(), img = tmp();
  fs.writeFileSync(path.join(data, 'release-notes.json'), JSON.stringify({ seen: {}, off: {}, releases: [{ seq: 1, at: 1, ids: ['old'], items: [{ group: 'g', text: '老的' }] }] }));
  put(notes, 'old', { group: 'g', items: ['老的'] });
  put(notes, 'new', { group: '待办', highlight: { title: 'T', text: 'S' }, items: ['m'] });
  void img;
  const rn = new ReleaseNotes(data, notes, { version: 'v', deployedAt: 2 });
  const v = rn.view('u');
  assert.equal(v.latest, 2);
  assert.deepEqual(v.releases[0].items, [{ group: '待办', text: 'S', major: true, title: 'T', more: ['m'] }]);
  assert.deepEqual(v.releases[1].items, [{ group: 'g', text: '老的' }]);
});
