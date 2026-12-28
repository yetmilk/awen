// 数据目录（src/datadir.js）：首次启动要不要问、老用户不弹、列盘和建议、校验、换目录时的“以前的目录”和小文件复制。
// 用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const dd = require('../src/datadir.js');

const GB = 1024 ** 3;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'datadir-'));

test('首次启动：新装的 Windows 电脑（agent-home 不存在 / 空）要问', () => {
  const home = path.join(tmp(), 'agent-home');
  assert.equal(dd.needsAsk({ local: {}, home, platform: 'win32' }), true);
  fs.mkdirSync(home);
  assert.equal(dd.needsAsk({ local: {}, home, platform: 'win32' }), true, '空的 agent-home 也算新装');
  assert.equal(dd.needsAsk({ local: { mode: 'view' }, home, platform: 'win32' }), true, '以前只看网页、现在要接活：也问');
});

test('老用户不弹：agent-home 里已经有配置 / 工作目录 / 版本，沿用原目录', () => {
  for (const n of ['config.json', 'wt', 'wtpool', 'agent', 'logs', 'secrets']) {
    const home = tmp();
    if (n.endsWith('.json')) fs.writeFileSync(path.join(home, n), '{}');
    else fs.mkdirSync(path.join(home, n));
    assert.equal(dd.needsAsk({ local: { mode: 'agent' }, home, platform: 'win32' }), false, n);
  }
});

test('选过了不再问（local.json 的 dataDirChosen / dataDir）', () => {
  const home = path.join(tmp(), 'none');
  assert.equal(dd.needsAsk({ local: { dataDirChosen: true }, home, platform: 'win32' }), false);
  assert.equal(dd.needsAsk({ local: { dataDir: 'D:\\AwenData' }, home, platform: 'win32' }), false);
});

test('macOS 首次启动不问（一般只有一块盘，默认位置就在上面；设置里能改）', () => {
  assert.equal(dd.needsAsk({ local: {}, home: path.join(tmp(), 'x'), platform: 'darwin' }), false);
});

test('Windows 列盘：用 PowerShell 的结果，去掉光驱，标出系统盘和可移动盘', async () => {
  const wmi = async () => [
    { DeviceID: 'C:', DriveType: 3, FreeSpace: 20 * GB, Size: 250 * GB, VolumeName: '' },
    { DeviceID: 'D:', DriveType: 3, FreeSpace: 800 * GB, Size: 931 * GB, VolumeName: '数据' },
    { DeviceID: 'E:', DriveType: 2, FreeSpace: 900 * GB, Size: 1000 * GB, VolumeName: 'U盘' },
    { DeviceID: 'F:', DriveType: 5, FreeSpace: null, Size: null, VolumeName: 'DVD' },
  ];
  const drives = await dd.listDrives({ platform: 'win32', env: { SystemDrive: 'C:' }, wmi, space: () => null });
  assert.deepEqual(drives.map((d) => [d.root, d.kind, d.system]), [['C:\\', 'local', true], ['D:\\', 'local', false], ['E:\\', 'removable', false]]);
  assert.equal(dd.suggestDrive(drives).root, 'D:\\', '建议剩余最大的本地非系统盘（不推荐 U 盘）');
});

test('Windows 列盘：PowerShell 读不到就逐个盘符探测', async () => {
  const space = (p) => (p === 'C:\\' ? { free: 5 * GB, total: 100 * GB } : p === 'E:\\' ? { free: 50 * GB, total: 100 * GB } : null);
  const drives = await dd.listDrives({ platform: 'win32', env: {}, wmi: async () => null, space });
  assert.deepEqual(drives.map((d) => [d.root, d.system]), [['C:\\', true], ['E:\\', false]]);
});

test('建议：没有别的盘、或别的盘空间都不到 10GB，就默认系统盘', () => {
  const c = { root: 'C:\\', free: 50 * GB, kind: 'local', system: true };
  assert.equal(dd.suggestDrive([c]), c);
  assert.equal(dd.suggestDrive([c, { root: 'D:\\', free: 3 * GB, kind: 'local', system: false }]), c);
  assert.equal(dd.suggestDrive([c, { root: 'D:\\', free: 30 * GB, kind: 'local', system: false }, { root: 'E:\\', free: 60 * GB, kind: 'local', system: false }]).root, 'E:\\');
});

test('盘上的文件夹：系统盘用默认位置（App 的 agent-home），其他盘用 <盘>\\AwenData', () => {
  assert.equal(dd.dirOnDrive({ root: '/', system: true }, '/app/agent-home'), '/app/agent-home');
  assert.equal(dd.dirOnDrive({ root: '/Volumes/Big', system: false }, '/app/agent-home'), path.join('/Volumes/Big', 'AwenData'));
});

test('校验：相对路径不行；能写的目录通过并给出剩余空间；预检不留下文件夹', () => {
  assert.equal(dd.validate('foo/bar').ok, false);
  assert.equal(dd.validate('').ok, false);
  assert.match(dd.validate('foo', { platform: 'win32' }).error, /盘符/);
  const root = tmp();
  const want = path.join(root, 'a', 'b');
  const r = dd.validate(want);
  assert.equal(r.ok, true);
  assert.equal(typeof r.free, 'number');
  assert.equal(fs.existsSync(path.join(root, 'a')), false, '预检不建目录');
  assert.deepEqual(fs.readdirSync(root), [], '预检的临时文件夹删掉了');
  const c = dd.validate(want, { create: true });
  assert.equal(c.ok, true);
  assert.equal(fs.existsSync(want), true);
  assert.deepEqual(fs.readdirSync(want), [], '试写的文件删掉了');
});

test('校验：只读 / 没权限的目录报错', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const root = tmp();
  const ro = path.join(root, 'ro');
  fs.mkdirSync(ro);
  fs.chmodSync(ro, 0o555);
  try {
    const r = dd.validate(path.join(ro, 'x'));
    assert.equal(r.ok, false);
    assert.match(r.error, /写入权限|只读/);
    assert.equal(dd.validate(path.join(ro, 'x'), { create: true }).ok, false);
  } finally { fs.chmodSync(ro, 0o755); }
});

test('选了整个盘：用盘上的 AwenData', () => {
  assert.equal(dd.atRoot('/'), path.join('/', 'AwenData'));
  assert.equal(dd.atRoot('/Volumes/Big'), path.join('/Volumes/Big', 'AwenData'));
  assert.equal(dd.atRoot('/Volumes/Big/x'), path.resolve('/Volumes/Big/x'));
});

test('嵌套判断', () => {
  assert.equal(dd.nested('/a', '/a/b'), true);
  assert.equal(dd.nested('/a/b', '/a'), false);
  assert.equal(dd.nested('/a', '/ab'), false);
  assert.equal(dd.nested('/a', '/a'), false);
});

test('换目录：旧目录里还有工作目录才记进“以前的目录”；换回去时从列表里去掉', () => {
  const root = tmp();
  const a = path.join(root, 'a'); const b = path.join(root, 'b'); const c = path.join(root, 'c');
  fs.mkdirSync(path.join(a, 'wt', 'p1', 's1'), { recursive: true });
  fs.mkdirSync(path.join(b, 'secrets'), { recursive: true });
  assert.equal(dd.countWorkdirs(a), 1);
  assert.deepEqual(dd.nextPrevDirs([], a, b), [a]);
  assert.deepEqual(dd.nextPrevDirs([], b, c), [], '旧目录没工作目录：不用记');
  assert.deepEqual(dd.nextPrevDirs([a], c, a), [], '换回 a：a 是当前，不算以前的');
  fs.mkdirSync(path.join(c, 'wtpool', 'p1', 'e1'), { recursive: true });
  assert.deepEqual(dd.nextPrevDirs([a, a], c, b), [a, c]);
});

test('换目录：secrets 等小文件复制到新目录（不覆盖新目录里已有的，旧的不删，wt 不搬）', () => {
  const root = tmp();
  const from = path.join(root, 'from'); const to = path.join(root, 'to');
  fs.mkdirSync(path.join(from, 'secrets'), { recursive: true });
  fs.writeFileSync(path.join(from, 'secrets', 'openai'), 'k1');
  fs.writeFileSync(path.join(from, 'reclaim-confirmed'), '1');
  fs.writeFileSync(path.join(from, 'wt-pinned.json'), '["s1"]');
  fs.writeFileSync(path.join(from, 'stowed.jsonl'), '{"sessionId":"old"}\n');
  fs.mkdirSync(path.join(from, 'wt', 'p1', 's1'), { recursive: true });
  assert.deepEqual(dd.copySmall(from, to), [path.join('secrets', 'openai'), 'reclaim-confirmed', 'wt-pinned.json', 'stowed.jsonl']);
  assert.equal(fs.readFileSync(path.join(to, 'secrets', 'openai'), 'utf8'), 'k1');
  assert.equal(fs.readFileSync(path.join(to, 'wt-pinned.json'), 'utf8'), '["s1"]');
  assert.equal(fs.readFileSync(path.join(to, 'stowed.jsonl'), 'utf8'), '{"sessionId":"old"}\n');
  assert.equal(fs.existsSync(path.join(to, 'wt')), false, 'wt 留在原处');
  assert.equal(fs.existsSync(path.join(from, 'secrets', 'openai')), true, '旧的不删');
  assert.deepEqual(dd.copySmall(from, to), [], '新目录里已有、不比旧的旧：不复制');
  fs.writeFileSync(path.join(to, 'secrets', 'openai'), 'k-new');
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(to, 'secrets', 'openai'), later, later);
  assert.deepEqual(dd.copySmall(from, to), [], '新目录里的更新：不覆盖');
  assert.equal(fs.readFileSync(path.join(to, 'secrets', 'openai'), 'utf8'), 'k-new');
  // A→B→A：在 B 改过的 Key 换回 A 时带回去
  assert.deepEqual(dd.copySmall(to, from), [path.join('secrets', 'openai')]);
  assert.equal(fs.readFileSync(path.join(from, 'secrets', 'openai'), 'utf8'), 'k-new');
  assert.deepEqual(dd.copySmall(from, from), []);
  assert.deepEqual(dd.copySmall(path.join(root, 'nope'), to), []);
});

test('diskSpace：路径不存在时看最近的上级', () => {
  const s = dd.diskSpace(path.join(tmp(), 'no', 'such', 'dir'));
  assert.ok(s && s.free > 0 && s.total >= s.free);
});
