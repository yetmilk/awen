import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ShellAssist, type ShellDeps, type ShellLog } from './shellassist';

const body = crypto.randomBytes(400_000);
const sha256 = crypto.createHash('sha256').update(body).digest('hex');
let cut = 0;
const ranges: string[] = [];
const srv = http.createServer((req, res) => {
  const f = { file: 'Awen-Setup-2026.1224.1-x64.exe', sha256, size: body.length };
  if (req.url === '/releases/app/latest.json') return void res.end(JSON.stringify({ version: '2026.1224.1', files: { [`win32-${process.arch}`]: f, [`darwin-${process.arch}`]: f } }));
  ranges.push(req.headers.range ?? '');
  const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
  res.writeHead(from ? 206 : 200, { 'content-length': body.length - from, ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
  if (cut-- > 0) return void res.write(body.subarray(from, from + 100_000), () => setTimeout(() => res.destroy(), 80));
  res.end(body.subarray(from));
});
before(() => new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)));
after(() => { srv.closeAllConnections(); srv.close(); });

const until = async (f: () => unknown, what: string) => { for (let i = 0; i < 300; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('没等到：' + what); };

function rig(rest: Partial<ShellDeps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assist-'));
  const inst = path.join(root, 'inst');
  fs.mkdirSync(inst, { recursive: true });
  const logs: ShellLog[] = [], told: unknown[] = [], scripts: string[] = [];
  const deps: ShellDeps = {
    current: '2026.1213.24', base: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, packaged: true, appPush: false,
    userData: () => root, idle: () => true, tellApp: (m) => void told.push(m), log: (e) => void logs.push(e),
    platform: 'win32', execPath: path.join(inst, 'Errand.exe'), appPid: 4321, backoffMs: [30], pollMs: 30,
    desk: async () => ({ open: false, idleS: 0 }), launch: async (s) => void scripts.push(fs.readFileSync(s, 'utf8')), ...rest,
  };
  return { root, inst, logs, told, scripts, a: new ShellAssist(deps), phases: () => logs.map((l) => l.phase) };
}

test('认得推送的新外壳：只转告，不代劳', async () => {
  const r = rig({ appPush: true });
  r.a.release({ version: '2026.1224.1', retry: true });
  assert.deepEqual(r.told, [{ t: 'app_release', version: '2026.1224.1', retry: true }]);
  assert.deepEqual(r.logs, []);
});

test('Mac 老外壳（会自己换）：断了接着下，放进它的 updates，不代装', async () => {
  cut = 1; ranges.length = 0;
  const r = rig({ platform: 'darwin' });
  r.a.release({ version: '2026.1224.1' });
  await until(() => r.phases().includes('downloaded'), '下好');
  assert.match(ranges[1], /^bytes=[1-9]/);
  assert.ok(fs.readFileSync(path.join(r.root, 'updates', 'Awen-Setup-2026.1224.1-x64.exe')).equals(body));
  await new Promise((x) => setTimeout(x, 100));
  assert.equal(r.scripts.length, 0);
});

test('Windows 老外壳：等空闲才代装，先结束 App；装 3 次没换上就停，用户点了再试', async () => {
  let idle = false;
  const r = rig({ idle: () => idle });
  const mk = () => new ShellAssist({ ...(r.a as unknown as { d: ShellDeps }).d, installDir: r.inst });
  const a = mk();
  a.release({ version: '2026.1224.1' });
  await until(() => r.phases().includes('waiting'), '等空闲');
  assert.equal(r.scripts.length, 0);
  assert.equal(a.holding, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.root, 'updates', 'bad.json'), 'utf8')), ['2026.1224.1']); // 拦住它自己装
  idle = true;
  await until(() => r.scripts.length === 1, '代装');
  assert.match(r.scripts[0], /Stop-Process -Id 4321 -Force/);
  assert.match(r.scripts[0], /--updated \/S \/D=/);
  assert.ok(r.scripts[0].startsWith('\uFEFF'));
  // 没装上、老外壳又起来了
  fs.writeFileSync(path.join(r.root, 'updates', 'win-result.json'), JSON.stringify({ version: '2026.1224.1', code: 2, installed: '' }));
  mk().release({ version: '2026.1224.1' });
  await until(() => r.scripts.length === 2, '再装');
  assert.ok(r.phases().includes('install_failed'));
  mk().release({ version: '2026.1224.1' });
  await until(() => r.scripts.length === 3, '第三次');
  mk().release({ version: '2026.1224.1' });
  await until(() => r.phases().includes('gave_up'), '停');
  assert.equal(r.scripts.length, 3);
  mk().release({ version: '2026.1224.1', retry: true });
  await until(() => r.scripts.length === 4, '用户点了再试');
});

test('代装：窗口开着人在用就等，人走开才装、装完把窗口开回来；脚本启动后又收到推送不再起第二个，没装成过后再来', async () => {
  const desk = { open: true, idleS: 3 };
  const r = rig({ desk: async () => desk, applyMs: 400 });
  const a = new ShellAssist({ ...(r.a as unknown as { d: ShellDeps }).d, installDir: r.inst });
  a.release({ version: '2026.1224.1' });
  a.release({ version: '2026.1224.1' });
  await until(() => r.logs.some((l) => l.detail === '等窗口收起或人走开'), '等人走开');
  assert.equal(r.scripts.length, 0);
  desk.idleS = 600;
  await until(() => r.scripts.length === 1, '代装');
  assert.doesNotMatch(r.scripts[0], /--hidden/);
  a.release({ version: '2026.1224.1', retry: true });
  await new Promise((x) => setTimeout(x, 150));
  assert.equal(r.scripts.length, 1);
  await until(() => r.scripts.length === 2, '过后再来');
});

test('Mac 老外壳：能交接就替它换。轮到我们退才退；人在用 Awen 窗口就等，用户点了“更新”不等；脚本没准备好不退', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assist-mac-'));
  const execPath = path.join(root, 'Errand.app/Contents/MacOS/Errand');
  let can = false, quits = 0, ready = false;
  const desk = { open: true, idleS: 1 };
  const r = rig({ platform: 'darwin', execPath, canHandoff: () => can, handoffQuit: () => void quits++, isShell: async () => true, desk: async () => desk, applyMs: 200 });
  const d = (r.a as unknown as { d: ShellDeps }).d;
  const launch = d.launch!;
  d.launch = async (s) => { await launch(s); if (ready) fs.writeFileSync(path.join(r.root, 'updates-agent', 'ready'), ''); };
  r.a.release({ version: '2026.1224.1' });
  await until(() => r.logs.some((l) => /这一轮说完/.test(l.detail ?? '')), '等总管');
  can = true;
  await until(() => r.logs.some((l) => /离开 Awen 窗口/.test(l.detail ?? '')), '等人走开');
  assert.equal(r.scripts.length, 0);
  r.a.release({ version: '2026.1224.1', retry: true });
  await until(() => r.phases().includes('apply_failed'), '脚本没准备好');
  assert.equal(quits, 0);
  // 脚本准备好时又来了交接不了的活：删掉 ready、不退；完了再来
  ready = true;
  let flips = 0;
  const readyFile = path.join(r.root, 'updates-agent', 'ready');
  d.canHandoff = () => !fs.existsSync(readyFile) || ++flips > 1;
  await until(() => flips === 1 && !fs.existsSync(readyFile), '取消');
  assert.equal(quits, 0);
  await until(() => quits === 1, '退出');
  assert.match(r.scripts[0], /kill -STOP \$PID/);
  assert.match(r.scripts[0], /--updated/);
});

test('Mac 老外壳装失败过：用户点“更新”清掉它的坏版本记录，重新放好', async () => {
  const r = rig({ platform: 'darwin' });
  const up = path.join(r.root, 'updates');
  fs.mkdirSync(up);
  fs.writeFileSync(path.join(up, 'bad.json'), '["2026.1224.1","2026.1220.1"]');
  fs.writeFileSync(path.join(up, 'tries.json'), '{"version":"2026.1224.1","count":3}');
  r.a.release({ version: '2026.1224.1' });
  await new Promise((x) => setTimeout(x, 100));
  assert.deepEqual(r.logs, []);
  r.a.release({ version: '2026.1224.1', retry: true });
  await until(() => r.logs.some((l) => l.phase === 'waiting' && /下次自己检查/.test(l.detail ?? '')), '放好');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(up, 'bad.json'), 'utf8')), ['2026.1220.1']);
  assert.equal(fs.existsSync(path.join(up, 'tries.json')), false);
});

test('代装没完成时让老 Windows 外壳以为还有活；没有新版 / 新外壳 / Mac 不用', async (t) => {
  const mk = (o: Partial<ShellDeps>) => rig(o).a;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const old = mk({ current: '2026.1224.1' });
  assert.equal(old.holding, true); // 刚启动，还不知道有没有新版
  assert.equal(mk({ appPush: true }).holding, false);
  assert.equal(mk({ platform: 'darwin' }).holding, false);
  t.mock.timers.tick(3 * 60_000);
  assert.equal(old.holding, false);
});

test('免安装版：报“只能手动更新”；已经是最新 / 不是安装包版：什么都不做', async () => {
  const r = rig();
  r.a.release({ version: '2026.1224.1' });
  await until(() => r.phases().includes('manual'), 'manual');
  const n = rig({ current: '2026.1224.1' }), s = rig({ packaged: false });
  n.a.release({ version: '2026.1224.1' }); s.a.release({ version: '2026.1224.1' });
  await new Promise((x) => setTimeout(x, 100));
  assert.deepEqual([...n.logs, ...s.logs], []);
});
