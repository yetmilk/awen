// 换了 HOME 的 agy（借用 Gemini）不许碰钥匙串：否则续登录令牌时会在用户屏幕上弹“找不到用于储存…的钥匙串”（见 agywarm.ts 的 noKeychain）。
// 用假 agy：只试着跑 `security help`（不读不写钥匙串），看跑不跑得起来。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgyProc, noKeychain } from './agywarm';

test('只在 macOS 上包沙箱', () => {
  const cmd = { cmd: '/x/agy', pre: ['a'] };
  assert.deepEqual(noKeychain(cmd, 'linux'), cmd);
  assert.deepEqual(noKeychain(cmd, 'win32'), cmd);
});

test('空 HOME 的进程跑不了 security，别的程序照常；真 HOME 的不受影响', { skip: process.platform !== 'darwin', timeout: 30_000 }, async (t) => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'agykc-'));
  t.after(() => fs.rmSync(T, { recursive: true, force: true }));
  const js = path.join(T, 'agy.js');
  fs.writeFileSync(js, `const {spawnSync}=require('node:child_process');
const kc=spawnSync('/usr/bin/security',['help']).error?.code??'ran',other=spawnSync('/bin/echo',['hi']).error?.code??'ran';
process.stdout.write(JSON.stringify({event:'probe',kc,other,home:process.env.HOME})+'\\n');
process.stdin.on('data',()=>process.stdout.write('{"event":"result"}\\n')).on('end',()=>process.exit(0));`);
  const run = async (homeFiles?: string[]) => {
    const p = await AgyProc.start({ cmd: { cmd: process.execPath, pre: [js] }, model: 'gemini-x', tools: [], env: { ...process.env, HOME: T }, ...(homeFiles ? { homeFiles } : {}) }, 'k');
    const evs: any[] = [];
    const r = await p.run({ prompt: 'x', call: async () => ({ text: '' }), onEvent: (e) => evs.push(e), signal: AbortSignal.timeout(20_000) });
    await p.dispose();
    assert.equal(r.code, 0, r.errTail);
    return evs.find((e) => e.event === 'probe');
  };
  const iso = await run([]);
  assert.notEqual(iso.home, T);
  assert.equal(iso.kc, 'EPERM');
  assert.equal(iso.other, 'ran');
  const real = await run();
  assert.equal(real.home, T);
  assert.equal(real.kc, 'ran');
});
