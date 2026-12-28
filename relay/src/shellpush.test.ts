import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ShellMachine, ShellWatch, isStale, noteShell, shellText } from './shellpush';
import { STALE_AFTER_MS } from './shellstale';

const mk = (o: Partial<ShellMachine> = {}): ShellMachine => ({ ws: {}, features: ['shell_push'], appVersion: '2026.1223.5', ...o });
function run() {
  const w = new ShellWatch(), changed: ShellMachine[] = [], pushed: string[] = [];
  return { changed, pushed, tick: (m: ShellMachine[], v: string | undefined, now: number) => w.tick(m, v, now, { changed: (x) => changed.push(x), push: (_x, ver) => pushed.push(ver) }) };
}

test('发布了新外壳：只推一次；连着的、认得推送的、落后的才推', () => {
  const r = run(), m = mk(), old = mk({ features: [] }), off = mk({ ws: null }), cur = mk({ appVersion: '2026.1224.1' });
  r.tick([m, old, off, cur], '2026.1223.5', 0);
  assert.deepEqual(r.pushed, []);
  r.tick([m, old, off, cur], '2026.1224.1', 1000);
  assert.deepEqual(r.pushed, ['2026.1224.1']);
  assert.equal(m.appBehind!.since, 1000);
  r.changed.length = 0;
  r.tick([m, old, off, cur], '2026.1224.1', 2000);
  assert.equal(r.pushed.length, 1);
  assert.equal(r.changed.length, 0);
});

test('进度和提醒：装失败马上提醒，光是落后过 48 小时才提醒，到点会告诉网页；装上了清掉', () => {
  const r = run(), m = mk({ appVersion: '2026.1213.24' });
  r.tick([m], '2026.1224.1', 0);
  assert.equal(isStale(m, 0), false); // 接活程序会代它更新，不马上提醒
  assert.equal(isStale({ ...m, features: [] }, 0), true);
  assert.equal(shellText(m), '会自动更新');
  assert.equal(noteShell(m, 'report', '', '日志', 1), false);
  noteShell(m, 'waiting', '2026.1224.1', '等手上的活做完', 1);
  assert.equal(shellText(m), '新版下好了，等手上的活做完再装');
  noteShell(m, 'install_failed', '2026.1224.1', '安装器退出码 2', 2);
  assert.equal(isStale(m, 2), true);
  assert.match(shellText(m)!, /没装上：安装器退出码 2/);
  noteShell(m, 'downloading', '2026.1224.1', '', 3);
  assert.equal(isStale(m, 3), false);
  r.tick([m], '2026.1224.1', 4);
  r.changed.length = 0;
  r.tick([m], '2026.1224.1', STALE_AFTER_MS);
  assert.equal(r.changed.length, 1);
  m.appVersion = '2026.1224.1';
  r.tick([m], '2026.1224.1', STALE_AFTER_MS + 1);
  assert.equal(m.appNote, undefined);
  assert.equal(shellText(m), undefined);
});
