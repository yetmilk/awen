// 跑：cd agent && npx tsx --test src/nodeenv.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { onPath } from './codex';
import { cliEnv, isProgram, nodeBin } from './nodeenv';

const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n);

test('PATH 前面有叫 node / codex 的文件夹（emsdk）：跳过，用后面真正的程序', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeenv-'));
  const oldPath = process.env.PATH;
  try {
    const sdk = path.join(tmp, 'emsdk');
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    for (const n of ['node', 'codex']) {
      fs.mkdirSync(path.join(sdk, exe(n)), { recursive: true });
      fs.writeFileSync(path.join(bin, exe(n)), '', { mode: 0o755 });
    }
    const env = { PATH: [sdk, bin].join(path.delimiter), ELECTRON_RUN_AS_NODE: '1' };
    assert.equal(nodeBin(env), path.join(bin, exe('node')));
    process.env.PATH = env.PATH;
    assert.equal(onPath('codex'), path.join(bin, exe('codex')));
    // 只有文件夹、没有真的 node：退回 App 自己跑，并留着 ELECTRON_RUN_AS_NODE
    assert.equal(nodeBin({ ...env, PATH: sdk }), process.execPath);
    assert.equal(cliEnv({ ...env, PATH: sdk }).ELECTRON_RUN_AS_NODE, '1');
    assert.equal(isProgram(path.join(tmp, 'none')), false);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
