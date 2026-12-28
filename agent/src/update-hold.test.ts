// 系统自动更新（hold）：只等手上没活，不到点强制重启；用户点了更新就改回有时限的等。
// 安装包版真下载：本机起一个更新源。npx tsx --test src/update-hold.test.ts
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { build as bundle } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'update-hold-'));
const run = path.join(home, 'run');
fs.mkdirSync(run);
const build = (version: string) => JSON.stringify({ version, commit: version.replace(/\D/g, '').padEnd(40, '0') });
fs.writeFileSync(path.join(run, 'build.json'), build('2026.1224.1'));
Object.assign(process.env, { ERRAND_PACKAGED: '1', ERRAND_AGENT_DIR: run, ERRAND_HOME: home, ERRAND_MANAGED: 'app', ERRAND_RESTART_IDLE_MAX_MS: '100', ERRAND_HOLD_REFRESH_MS: '300' });
// 打成一个文件放到临时目录里跑：安装包版按自己所在的目录找 build.json
await bundle({ entryPoints: [path.join(import.meta.dirname, 'selfupdate.ts')], outfile: path.join(run, 'x.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'error',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
const { selfUpdate, setPackageRelay } = (await import(path.join(run, 'x.mjs'))) as typeof import('./selfupdate');
type Hooks = Parameters<typeof selfUpdate>[0];

let release: unknown;
const files = new Map<string, Buffer>();
function publish(version: string) {
  const d = fs.mkdtempSync(path.join(home, 'src-'));
  fs.writeFileSync(path.join(d, 'build.json'), build(version));
  fs.writeFileSync(path.join(d, 'agent.mjs'), '');
  const file = `awen-agent-${version}.tgz`;
  execFileSync('tar', ['-czf', path.join(home, file), '-C', d, '.']);
  const body = fs.readFileSync(path.join(home, file));
  files.set(file, body);
  const f = { file, sha256: crypto.createHash('sha256').update(body).digest('hex'), size: body.length };
  release = { version, commit: 'c'.repeat(40), files: Object.fromEntries(['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64', 'any', `${process.platform}-${process.arch}`].map((k) => [k, f])) };
}
const srv = http.createServer((q, r) => (q.url!.endsWith('latest.json') ? r.end(JSON.stringify(release)) : r.end(files.get(path.basename(q.url!)))));
before(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  setPackageRelay(`ws://127.0.0.1:${(srv.address() as AddressInfo).port}/ws`);
  publish('2026.1225.1');
});
after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(home, { recursive: true, force: true }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pending = () => JSON.parse(fs.readFileSync(path.join(home, 'agent', 'pending.json'), 'utf8')).version;
let idle = false, exits = 0, cut = 0, log: string[] = [];
beforeEach(() => { idle = false; exits = 0; cut = 0; log = []; });
const h = (): Hooks => ({
  report: (p, t) => void log.push(`${p}:${t}`), idle: () => idle, supIdle: () => true, interruptWorkers: () => (cut++, 1),
  warnTerminals: () => 0, exit: () => void exits++,
});

test('有活就一直等（过了原来的时限也不强制），等的时候又发了新版就换成新的；没活了才重启', async () => {
  const p = selfUpdate(h(), { hold: true });
  await sleep(2600);
  assert.deepEqual([exits, cut], [0, 0], log.join('\n'));
  assert.ok(log.some((l) => /等手上没活时再重启，不打断/.test(l)) && !log.some((l) => /强制/.test(l)));
  publish('2026.1225.2');
  await selfUpdate(h(), { hold: true }); // 系统又催一次：不报错、不重来
  await sleep(4500);
  assert.equal(pending(), '2026.1225.2');
  assert.equal(exits, 0);
  idle = true;
  await p;
  await sleep(700);
  assert.deepEqual([exits, cut], [1, 0]);
});
test('等的时候用户点了更新：改成有时限的等，到点重启', async () => {
  const p = selfUpdate(h(), { hold: true });
  await sleep(1000);
  await selfUpdate(h());
  await p;
  await sleep(700);
  assert.deepEqual([exits, cut], [1, 1], log.join('\n'));
});
