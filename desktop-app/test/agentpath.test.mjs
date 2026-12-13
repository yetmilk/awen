// 接活程序的 PATH：用户自己的 PATH 要排在兜底目录（尤其 /opt/homebrew/bin）前面。
// 起因：Mac 打包版实测，Homebrew 里有个旧的 Claude Code 2.1.92，用户终端里用的是 nvm 装的 2.1.337，
// App 却用了 2.1.92（兜底目录排在了前面）；从访达打开时 PATH 很短，nvm 那个根本找不到。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildAgentPath, parseShellOutput, loginShellPath } = require('../src/agentpath.js');

const NVM = '/Users/u/.nvm/versions/node/v24/bin';

test('Mac：登录 shell 的 PATH 最先，其次 App 的 PATH，兜底目录最后', () => {
  const p = buildAgentPath({ platform: 'darwin', home: '/Users/u', envPath: '/usr/bin:/bin:/usr/sbin:/sbin', shellPath: `${NVM}:/opt/homebrew/bin:/usr/bin:/bin` }).split(':');
  assert.equal(p[0], NVM);
  assert.ok(p.indexOf(NVM) < p.indexOf('/opt/homebrew/bin'));
  assert.ok(p.includes('/Users/u/.local/bin') && p.includes('/usr/local/bin') && p.includes('/sbin'));
  assert.equal(new Set(p).size, p.length, '不重复');
});

test('Mac：读不到登录 shell 时，App 自己的 PATH 也排在兜底目录前面', () => {
  const p = buildAgentPath({ platform: 'darwin', home: '/Users/u', envPath: `${NVM}:/usr/bin` }).split(':');
  assert.equal(p[0], NVM);
  assert.ok(p.indexOf(NVM) < p.indexOf('/opt/homebrew/bin'));
});

test('从访达打开（PATH 很短、读不到 shell）：仍补上常见目录', () => {
  const p = buildAgentPath({ platform: 'darwin', home: '/Users/u', envPath: '/usr/bin:/bin:/usr/sbin:/sbin' }).split(':');
  for (const d of ['/Users/u/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']) assert.ok(p.includes(d), d);
});

test('Windows：用 ; 分隔，补 Git 和 .local\\bin', () => {
  const p = buildAgentPath({ platform: 'win32', home: 'C:\\Users\\u', envPath: 'C:\\Windows\\system32;C:\\nodejs', localAppData: 'C:\\Users\\u\\AppData\\Local' }).split(';');
  assert.equal(p[0], 'C:\\Windows\\system32');
  assert.ok(p.includes('C:\\Program Files\\Git\\cmd'));
  assert.ok(p.includes('C:\\Users\\u\\.local\\bin'));
  assert.ok(p.includes('C:\\Users\\u\\AppData\\Local\\Programs\\Git\\cmd'));
});

test('解析 shell 输出：rc 文件多打印的东西不算进去', () => {
  assert.equal(parseShellOutput('Welcome!\n__ERRAND_PATH__/a:/b__ERRAND_PATH__\nbye'), '/a:/b');
  assert.equal(parseShellOutput('没有标记'), '');
});

test('真的问一次 shell：拿到 PATH；shell 坏了就返回空，不报错', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpath-'));
  try {
    // 假 shell：模拟 rc 文件先打印一行，再执行传进来的命令
    const fake = path.join(dir, 'fakesh');
    fs.writeFileSync(fake, '#!/bin/sh\necho "hello from rc"\nPATH=/fake/bin:/usr/bin:/bin\nexport PATH\nshift\nexec /bin/sh -c "$1"\n', { mode: 0o755 });
    const r = require('../src/agentpath.js');
    assert.equal(r.loginShellPath({ platform: 'darwin', shell: fake }), '/fake/bin:/usr/bin:/bin');
    assert.equal(r.loginShellPath({ platform: 'darwin', shell: path.join(dir, 'nope') }), '');
    const slow = path.join(dir, 'slowsh');
    fs.writeFileSync(slow, '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
    const t0 = Date.now();
    assert.equal(r.loginShellPath({ platform: 'darwin', shell: slow, timeout: 500 }), '');
    assert.ok(Date.now() - t0 < 3000, 'shell 卡住时按超时放弃');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
