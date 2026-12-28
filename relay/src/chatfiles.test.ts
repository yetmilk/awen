// Awen 往聊天里发文件：npx tsx --test src/chatfiles.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeliverItem } from '../../shared/protocol';
import { askFiles, audioMime, cleanFile, taskFile, downloadHeaders, fileHeaders, fileReqs, inSnapshotDir, mediaNote, namedByUser, type SendMachine } from './chatfiles';

test('用户自己写出完整路径才算 named', () => {
  assert.ok(namedByUser('把 /Users/me/a b.pdf 发我', '/Users/me/a b.pdf'));
  assert.ok(namedByUser('把`~/x.pdf`发我。', '~/x.pdf'));
  assert.ok(namedByUser('发我 /a/b.pdf.', '/a/b.pdf'));
  assert.ok(!namedByUser('看 /a/b.pdf.bak', '/a/b.pdf'));
  assert.ok(!namedByUser('看 /x/a/b.pdf', '/a/b.pdf'));
  assert.ok(namedByUser('把 ~/a.pdf 发我', '/Users/me/a.pdf'));
  assert.ok(namedByUser('发我 /a/b.pdf 谢谢', '/a/b.pdf'));
  assert.ok(!namedByUser('发我 /Users/x/key备份.txt', '/Users/x/key'));
  assert.ok(!namedByUser('发我 /Users/x/私密 报告.txt', '/Users/x/私密'));
  assert.ok(!namedByUser('发我 "/Users/x/私密 的 报告.txt"', '/Users/x/私密'));
  assert.ok(!namedByUser(undefined, '/a/b.pdf'));
  assert.deepEqual(fileReqs([{ path: '/a/b.pdf', name: 'x', named: true }], '把谱子发我'), [{ path: '/a/b.pdf', name: 'x' }]);
  assert.deepEqual(fileReqs(undefined), []);
  assert.throws(() => fileReqs([{}]), /path/);
  assert.throws(() => fileReqs(Array(10).fill('/a/b')), /最多/);
});

test('挨个问电脑：没有的问下一台；不让发的直接说原因；离线、旧版说清楚', async () => {
  const it: DeliverItem = { kind: 'image', name: 'a.png', path: '/x/.local/deliverables/a.png' };
  const m = (name: string, r: Awaited<ReturnType<SendMachine['ask']>>, o: Partial<SendMachine> = {}): SendMachine => ({ name, online: true, able: true, ask: async () => r, ...o });
  const none = { items: [], errors: ['/a：文件不存在'], missing: true };
  const reqs = [{ path: '/a' }];
  assert.equal((await askFiles(reqs, [m('甲', none), m('乙', { items: [it], errors: [] })])).machine.name, '乙');
  await assert.rejects(askFiles(reqs, [m('甲', { items: [], errors: ['/a：隐藏文件不发'] }), m('乙', { items: [it], errors: [] })]), /「甲」.*隐藏文件/);
  await assert.rejects(askFiles(reqs, [m('甲', none), m('乙', none, { online: false }), m('丙', none, { able: false })]), /不存在.*「乙」不在线.*「丙」.*旧版/);
});

test('文件条目检查、下载头一律当附件', () => {
  assert.equal(cleanFile({ kind: 'file', name: 'a.zip', path: 'rel/a.zip', size: 1 }), null);
  assert.equal(cleanFile({ kind: 'file', name: '../a.zip', path: '/x/file.zip', size: 1 })?.name, 'a.zip');
  const h = downloadHeaders('报价"单\r\n.html');
  assert.equal(h['content-type'], 'application/octet-stream');
  assert.match(h['content-disposition'], /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[\w%.-]+$/);
  assert.equal(mediaNote([{ kind: 'image', name: 'a.png' }]), '（这条附了：a.png）');
  assert.equal(mediaNote(), '');
});

test('音频文件点播返回音频 MIME 与 inline，强制下载或非音频仍走 attachment', () => {
  assert.equal(audioMime('试听 01.MP3'), 'audio/mpeg');
  assert.equal(audioMime('clip.m4a'), 'audio/mp4');
  assert.equal(audioMime('clip.wav'), 'audio/wav');
  assert.equal(audioMime('clip.ogg'), 'audio/ogg');
  assert.equal(audioMime('clip.aac'), 'audio/aac');
  assert.equal(audioMime('clip.flac'), 'audio/flac');
  assert.equal(audioMime('clip.webm'), 'audio/webm');
  assert.equal(audioMime('clip.opus'), 'audio/opus');
  assert.equal(audioMime('report.pdf'), undefined);

  const inlineMp3 = fileHeaders('第1段 试听.mp3');
  assert.equal(inlineMp3['content-type'], 'audio/mpeg');
  assert.match(inlineMp3['content-disposition'], /^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''[\w%.-]+$/);
  assert.equal(inlineMp3['content-security-policy'], 'sandbox');

  const forceDlMp3 = fileHeaders('第1段 试听.mp3', true);
  assert.equal(forceDlMp3['content-type'], 'application/octet-stream');
  assert.match(forceDlMp3['content-disposition'], /^attachment;/);

  const htmlFile = fileHeaders('page.html');
  assert.equal(htmlFile['content-type'], 'application/octet-stream');
  assert.match(htmlFile['content-disposition'], /^attachment;/);
});

test('inSnapshotDir：源码版 .local/deliverables 和安装包版 local/deliverables 都放行，越界和非法路径拦截', () => {
  for (const ok of [
    '/Users/alice/Library/Application Support/Errand/agent-home/local/deliverables/2026-12-25/chat-0123456789abcdef/file.html',
    '/Users/alice/Library/Application Support/Errand/agent-home/local/deliverables/2026-12-25/chat-0123456789abcdef/file.md',
    '/Users/me/errand/agent/.local/deliverables/2026-12-25/chat-0123456789abcdef/file.md',
    'C:\\Users\\me\\AppData\\Roaming\\Errand\\agent-home\\local\\deliverables\\2026-12-25\\chat-0123456789abcdef\\file.html',
    'D:\\work\\errand\\agent\\.local\\deliverables\\2026-12-25\\chat-0123456789abcdef\\image.png',
  ]) assert.equal(inSnapshotDir(ok), true, ok);

  for (const bad of [
    '/Users/alice/Library/Application Support/Errand/agent-home/local/deliverables/../secrets/key.pem',
    '/Users/me/errand/agent/.local/deliverables/2026-12-25/../../config.json',
    '/Users/alice/.ssh/id_rsa',
    '/Users/alice/project/deliverables/report.html',
    '/Users/alice/project/my-local/deliverables/report.html',
    '/Users/alice/project/..local/deliverables/report.html',
    'local/deliverables/2026-12-25/file.md',
    '.local/deliverables/2026-12-25/file.md',
    '/Users/alice/Library/Application Support/Errand/agent-home/local/deliverables',
    '/Users/alice/Library/Application Support/Errand/agent-home/local/deliverables/file.html\0.png',
  ]) assert.equal(inSnapshotDir(bad), false, bad);
});

test('事项只接收快照里的办公文件，隐藏文件和密钥不放行', () => {
  const x: DeliverItem = { kind: 'file', name: '答辩.pptx', path: '/app/local/deliverables/day/id/file.pptx', size: 1024 };
  assert.deepEqual(taskFile(x), x);
  assert.throws(() => taskFile({ ...x, name: '.private/a.pdf' }), /隐藏/);
  assert.throws(() => taskFile({ ...x, name: 'credentials.txt' }), /密钥/);
  assert.throws(() => taskFile({ ...x, name: 'a.exe' }), /类型/);
  assert.throws(() => taskFile({ ...x, size: 104857601 }), /100MB/);
  assert.throws(() => taskFile({ ...x, path: '/app/demo.pptx' }), /快照/);
});
