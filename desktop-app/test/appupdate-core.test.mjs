// App 外壳更新里不依赖 Electron 的部分（src/appupdate-core.js）：版本比较、挑更新、下载校验 / 进度 / 取消、Windows 安装脚本、安装结果。
// 只用临时目录和本机随机端口的 http 服务。用法：cd desktop-app && node --test test/appupdate-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../src/appupdate-core.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'appupd-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('cmpVer：按数字逐段比较，不是字符串比较', () => {
  assert.ok(core.cmpVer('1.10.0', '1.9.0') > 0);
  assert.ok(core.cmpVer('2026.1215.10', '2026.1215.9') > 0);
  assert.ok(core.cmpVer('2026.1215.1', '2026.1209.30') > 0);
  assert.ok(core.cmpVer('2026.101.1', '1.0.0') > 0); // 日期版本 > 最早的 1.0.0
  assert.equal(core.cmpVer('1.0.0', '1.0.0'), 0);
  assert.ok(core.cmpVer('1.0.0', '1.0.1') < 0);
  assert.equal(core.cmpVer('1.2.3-beta', '1.2.3'), 0); // 只比前三段
  assert.ok(core.cmpVer('', '0.0.1') < 0);
  assert.equal(core.cmpVer('1.0', '1.0.0'), 0); // 段数不够补 0，不会得出 NaN
  assert.ok(core.cmpVer('1.1', '1.0.9') > 0);
});

const latest = (v, extra = {}) => ({
  version: v,
  files: { 'win32-x64': { file: `Awen-Setup-${v}-x64.exe`, sha256: 'a'.repeat(64), size: 1234 }, ...extra },
});

test('pickUpdate：新版本 / 同版本 / 旧版本 / 坏版本 / 没有本平台的包', () => {
  const k = { current: '2026.1209.2', key: 'win32-x64' };
  assert.deepEqual(core.pickUpdate(latest('2026.1215.1'), k), { version: '2026.1215.1', file: 'Awen-Setup-2026.1215.1-x64.exe', sha256: 'a'.repeat(64), size: 1234 });
  assert.equal(core.pickUpdate(latest('2026.1209.2'), k), null);
  assert.equal(core.pickUpdate(latest('2026.1201.9'), k), null);
  assert.equal(core.pickUpdate(latest('2026.1215.1'), { ...k, bad: ['2026.1215.1'] }), null);
  assert.equal(core.pickUpdate(latest('2026.1215.1'), { ...k, key: 'win32-arm64' }), null);
});

test('pickUpdate：latest.json 不对就抛错（调用方当“暂时没查到”）', () => {
  const k = { current: '1.0.0', key: 'win32-x64' };
  assert.throws(() => core.pickUpdate(null, k));
  assert.throws(() => core.pickUpdate({ files: {} }, k));
  assert.throws(() => core.pickUpdate({ version: 'abc', files: {} }, k));
  assert.throws(() => core.pickUpdate({ version: '2.0.0', files: { 'win32-x64': { file: '../evil.exe', sha256: 'a'.repeat(64) } } }, k));
  assert.throws(() => core.pickUpdate({ version: '2.0.0', files: { 'win32-x64': { file: 'a.exe', sha256: 'xyz' } } }, k));
  // size 缺了：照样能更新，只是不核对大小（旧 latest.json 也有 size，这里防万一）
  assert.equal(core.pickUpdate({ version: '2.0.0', files: { 'win32-x64': { file: 'a.exe', sha256: 'a'.repeat(64) } } }, k).size, 0);
});

/** 本机 http 服务：/ok 正常、/slow 慢慢吐、/404 */
async function server(body) {
  const s = http.createServer((req, res) => {
    if (req.url === '/404') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-length': body.length });
    if (req.url === '/slow') {
      let i = 0;
      const t = setInterval(() => {
        if (res.destroyed) return clearInterval(t);
        const chunk = body.subarray(i, i + 64 * 1024);
        i += chunk.length;
        res.write(chunk);
        if (i >= body.length) { clearInterval(t); res.end(); }
      }, 20);
      return;
    }
    res.end(body);
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { url: (p) => `http://127.0.0.1:${s.address().port}${p}`, close: () => { s.closeAllConnections(); s.close(); } };
}

test('download：校验大小和 sha256，进度回调，已下好的不再下', async () => {
  const body = crypto.randomBytes(3 * 1024 * 1024);
  const s = await server(body);
  const d = tmp();
  try {
    const dest = path.join(d, 'Awen-Setup-2.0.0-x64.exe');
    const want = { sha256: sha(body), size: body.length };
    const seen = [];
    await core.download(s.url('/ok'), dest, want, { onProgress: (r, t) => seen.push([r, t]) });
    assert.equal(fs.readFileSync(dest).length, body.length);
    assert.ok(!fs.existsSync(dest + '.part'));
    assert.deepEqual(seen.at(-1), [body.length, body.length]);
    assert.equal(await core.alreadyHave(dest, want), true);
    assert.equal(await core.alreadyHave(dest, { ...want, sha256: 'b'.repeat(64) }), false);
    assert.equal(await core.alreadyHave(dest, { ...want, size: 1 }), false);
  } finally { s.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('download：哈希不对 / 大小不对 / 404 都失败，且不留下文件', async () => {
  const body = crypto.randomBytes(200 * 1024);
  const s = await server(body);
  const d = tmp();
  try {
    const dest = path.join(d, 'x.exe');
    await assert.rejects(core.download(s.url('/ok'), dest, { sha256: 'b'.repeat(64), size: body.length }), /校验不对/);
    await assert.rejects(core.download(s.url('/ok'), dest, { sha256: sha(body), size: body.length + 1 }), /不完整/);
    await assert.rejects(core.download(s.url('/ok'), dest, { sha256: sha(body), size: 100 }), /比说好的大/);
    await assert.rejects(core.download(s.url('/404'), dest, { sha256: sha(body), size: body.length }), /HTTP 404/);
    assert.deepEqual(fs.readdirSync(d), []);
  } finally { s.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('download：可以取消，取消后 .part 删掉', async () => {
  const body = crypto.randomBytes(4 * 1024 * 1024);
  const s = await server(body);
  const d = tmp();
  try {
    const dest = path.join(d, 'x.exe');
    const ac = new AbortController();
    let got = 0;
    const p = core.download(s.url('/slow'), dest, { sha256: sha(body), size: body.length }, {
      signal: ac.signal,
      onProgress: (r) => { got = r; if (r > 0) ac.abort(); },
    });
    await assert.rejects(p, (e) => e.name === 'AbortError');
    assert.ok(got > 0 && got < body.length);
    assert.deepEqual(fs.readdirSync(d), []);
  } finally { s.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('download：写不进磁盘（目录不存在）只是失败，不会让进程崩掉或卡住', async () => {
  const body = crypto.randomBytes(300 * 1024);
  const s = await server(body);
  try {
    await assert.rejects(core.download(s.url('/ok'), path.join(os.tmpdir(), 'no-such-dir-' + Date.now(), 'x.exe'), { sha256: sha(body), size: body.length }), /ENOENT/);
  } finally { s.close(); }
});

test('psq：PowerShell 单引号字符串，ASCII 和弯引号都双写', () => {
  assert.equal(core.psq("C:\\Users\\O'Neil"), "'C:\\Users\\O''Neil'");
  assert.equal(core.psq('C:\\Users\\O\u2019Brien'), "'C:\\Users\\O\u2019\u2019Brien'");
});

test('download：网络不通（连不上）只是抛错', async () => {
  const d = tmp();
  try {
    await assert.rejects(core.download('http://127.0.0.1:1/x', path.join(d, 'x.exe'), { sha256: 'a'.repeat(64), size: 1 }));
    assert.deepEqual(fs.readdirSync(d), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('winInstallDir：有卸载程序才算安装包装的', () => {
  const has = new Set(['C:\\Users\\me\\AppData\\Local\\Programs\\Errand\\Uninstall Errand.exe']);
  const ex = (p) => has.has(p);
  assert.equal(core.winInstallDir('C:\\Users\\me\\AppData\\Local\\Programs\\Errand\\Errand.exe', ex), 'C:\\Users\\me\\AppData\\Local\\Programs\\Errand');
  assert.equal(core.winInstallDir('D:\\dist\\win-unpacked\\Errand.exe', ex), null);
  assert.equal(core.winInstallDir('D:\\x\\node_modules\\electron\\dist\\electron.exe', () => true), null);
});

test('winUpdateScript：参数、引号、等待旧进程退净、静默重试安装、先写结果再带重试拉起', () => {
  const s = core.winUpdateScript({
    pid: 4242,
    installer: "C:\\Users\\O'Neil\\AppData\\Roaming\\Errand\\updates\\Awen-Setup-2.0.0-x64.exe",
    dir: 'D:\\My Apps\\Errand',
    version: '2.0.0',
    resultFile: 'C:\\u\\win-result.json',
    okFile: 'C:\\u\\ok-2.0.0',
    okWaitS: 90,
    launchRetries: 3,
    log: 'C:\\u\\update.log',
  });
  assert.match(s, /\$Installer = 'C:\\Users\\O''Neil\\/); // 单引号转义
  assert.match(s, /\$Dir = 'D:\\My Apps\\Errand'/);
  assert.match(s, /\$ExeProc = 'Errand'/); // 旧名保留，匹配已安装的应用目录或进程
  assert.match(s, /-ArgumentList \("--updated \/S \/D=" \+ \$Dir\) -Wait -PassThru/);
  assert.match(s, /Get-Process -Id 4242/);
  // 等待安装目录下所有 Errand.exe 退净（超时强制结束）再开始静默安装
  assert.ok(s.indexOf('function DirProcs') < s.indexOf('$code = RunInstall'));
  assert.ok(s.indexOf('静默安装前残留进程数') < s.indexOf('$code = RunInstall'));
  // 安装后 exe 丢失时静默重试，不在无人值守时弹交互式安装界面
  assert.match(s, /静默重试安装/);
  assert.doesNotMatch(s, /打开安装界面/);
  assert.doesNotMatch(s, /"--updated \/D="/);
  // 先写结果，再带存活检测与最多 3 次重试拉起 App
  assert.match(s, /\$MaxLaunch = 3/);
  assert.match(s, /\$PerWait = 30/);
  assert.ok(s.indexOf('Done $code $installed') < s.indexOf('Start-Process -FilePath $Exe -ArgumentList $launchArgs -PassThru'));
  assert.match(s, /--app-update-failed=' \+ \$Version/);
  assert.match(s, /for \(\$attempt = 1; \$attempt -le \$MaxLaunch; \$attempt\+\+\)/);
  assert.match(s, /\$lp\.HasExited/);
  // 仅当安装成功且确认拉起后才删安装包
  assert.match(s, /if \(\$okInstall -and \$started\)/);
  // 版本核对：退出码 0 而且 exe 的产品版本对得上
  assert.match(s, /\$okInstall = \(\$code -eq 0\) -and \(\(\$installed -eq \$Version\) -or \(\$installed -like "\$Version\.\*"\)\)/);
  // 括号配平（粗查 PowerShell 语法）
  for (const [a, b] of [['{', '}'], ['(', ')']]) assert.equal(s.split(a).length, s.split(b).length, `${a}${b} 不配对`);
});

test('readWinResult：装上了 / 没装上（记坏版本）/ 没有结果文件；读完删掉', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'win-result.json');
    assert.equal(core.readWinResult(f, '1.0.0'), null);
    // PowerShell Set-Content -Encoding UTF8 会带 BOM
    fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ version: '2.0.0', code: 0, installed: '2.0.0' }));
    assert.deepEqual(core.readWinResult(f, '2.0.0'), { failed: null, message: '已更新到 2.0.0' });
    assert.ok(!fs.existsSync(f));
    fs.writeFileSync(f, JSON.stringify({ version: '2.0.0', code: 2, installed: '1.0.0' }));
    const r = core.readWinResult(f, '1.0.0');
    assert.equal(r.failed, '2.0.0');
    assert.match(r.message, /退出码 2/);
    fs.writeFileSync(f, 'not json');
    assert.equal(core.readWinResult(f, '1.0.0'), null);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
