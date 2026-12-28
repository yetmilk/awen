import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KEEP_RELEASES, ReleaseNotes, readNoteFiles } from './releasenotes';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn-'));
const note = (dir: string, id: string, group: string, items: string[]) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ group, items }));

test('读改动目录：按文件名排序，坏文件和空条目跳过', () => {
  const d = tmp();
  note(d, 'b', '电脑端', ['二']);
  note(d, 'a', '', ['一', '  ']);
  fs.writeFileSync(path.join(d, 'c.json'), '{坏');
  fs.writeFileSync(path.join(d, 'readme.md'), 'x');
  assert.deepEqual(readNoteFiles(d), [
    { id: 'a', items: [{ group: '其他', text: '一' }] },
    { id: 'b', items: [{ group: '电脑端', text: '二' }] },
  ]);
  assert.deepEqual(readNoteFiles(path.join(d, 'nope')), []);
});

test('每次启动把新加的改动归成一次更新；没有新改动不产生更新', () => {
  const data = tmp(), notes = tmp();
  note(notes, '1-a', '少打扰你', ['A']);
  let rn = new ReleaseNotes(data, notes, { version: '2026.12.18.1', commit: 'a'.repeat(40), deployedAt: 1000 });
  assert.equal(rn.latest(), 1);
  rn = new ReleaseNotes(data, notes, { version: '2026.12.18.2', deployedAt: 2000 });
  assert.equal(rn.latest(), 1, '同样的文件再部署一次不算新更新');
  note(notes, '2-b', '跨账号协作', ['B1', 'B2']);
  rn = new ReleaseNotes(data, notes, { version: '2026.12.18.3', deployedAt: 3000 });
  const v = rn.view('u1');
  assert.equal(v.latest, 2);
  assert.deepEqual(v.releases.map((r) => [r.seq, r.version, r.at, r.items.length]), [[2, '2026.12.18.3', 3000, 2], [1, '2026.12.18.1', 1000, 1]]);
  assert.equal(v.releases[1].commit, 'a'.repeat(12));
});

test('看过记在账号上；没记过的账号只差最新一次；攒了几次就都算没看', () => {
  const data = tmp(), notes = tmp();
  const at = (n: number) => ({ version: `2026.12.18.${n}`, deployedAt: n });
  note(notes, '1', 'g', ['x']);
  new ReleaseNotes(data, notes, at(1));
  note(notes, '2', 'g', ['y']);
  let rn = new ReleaseNotes(data, notes, at(2));
  assert.equal(rn.view('u1').seen, 1, '新账号只弹最新一次');
  rn.markSeen('u1', 2);
  assert.equal(rn.view('u1').seen, 2);
  note(notes, '3', 'g', ['z']);
  new ReleaseNotes(data, notes, at(3));
  note(notes, '4', 'g', ['w']);
  rn = new ReleaseNotes(data, notes, at(4));
  const v = rn.view('u1');
  assert.equal(v.seen, 2);
  assert.deepEqual(v.releases.filter((r) => r.seq > v.seen).map((r) => r.seq), [4, 3], '两次没看的都在');
  rn.markSeen('u1', 99);
  assert.equal(rn.view('u1').seen, 4, '不超过最新一次');
  rn.markSeen('u1', 1);
  assert.equal(rn.view('u1').seen, 4, '不会往回退');
  assert.equal(rn.view('u2').seen, 3, '别的账号不受影响');
});

test('关掉弹窗：存在账号上，重启后照样', () => {
  const data = tmp(), notes = tmp();
  note(notes, '1', 'g', ['x']);
  let rn = new ReleaseNotes(data, notes, {});
  assert.equal(rn.view('u1').popup, true);
  rn.setPopup('u1', false);
  rn = new ReleaseNotes(data, notes, {});
  assert.equal(rn.view('u1').popup, false);
  assert.equal(rn.view('u2').popup, true);
  rn.setPopup('u1', true);
  assert.equal(rn.view('u1').popup, true);
});

test('仓库里的改动文件都能读出来', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), 'release-notes');
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  assert.equal(readNoteFiles(dir).length, files.length, '每个文件都是合法的 { group, items }');
});

test('本地开发 / 测试（没有版本号）启动的：记进历史但不弹', () => {
  const data = tmp(), notes = tmp();
  note(notes, '1', 'g', ['x']);
  const rn = new ReleaseNotes(data, notes, {});
  const v = rn.view('u1');
  assert.equal(v.releases.length, 1);
  assert.equal(v.seen, 1, '当作看过');
});

test('历史满了以后重启，不把移出的旧文件重新发成最新公告', () => {
  const data = tmp(), notes = tmp();
  note(notes, 'old', '旧', ['旧内容']);
  note(notes, 'new', '新', ['新内容']);
  const releases = Array.from({ length: KEEP_RELEASES }, (_, i) => ({
    seq: i + 1, at: i, ids: [i ? String(i) : 'old'], items: [],
  }));
  fs.writeFileSync(path.join(data, 'release-notes.json'), JSON.stringify({ releases }));
  const rel = { version: '2026.12.28.1' };
  new ReleaseNotes(data, notes, rel);
  const view = new ReleaseNotes(data, notes, rel).view('u');
  assert.equal(view.releases.length, KEEP_RELEASES);
  assert.equal(view.latest, KEEP_RELEASES + 1);
  assert.equal(view.releases[0].items[0].text, '新内容');
});
