import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { shellReport } from './shellreport';

test('外壳更新情况：只有安装包版报；带坏版本、半截包、最近日志，不带用户名', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shellrep-'));
  try {
    assert.equal(shellReport('2026.1221.3', { ERRAND_HOME: path.join(root, 'agent-home') }), undefined);
    const env = { ERRAND_PACKAGED: '1', ERRAND_HOME: path.join(root, 'agent-home') };
    assert.match(shellReport(undefined, env)!.detail, /没有更新目录/);
    fs.mkdirSync(path.join(root, 'updates'));
    fs.writeFileSync(path.join(root, 'updates', 'bad.json'), '["2026.1221.9"]');
    fs.writeFileSync(path.join(root, 'updates', 'Awen-Setup-2026.1222.1-x64.exe.part'), 'x');
    fs.writeFileSync(path.join(root, 'updates', 'update.log'), 'a\nb\n[t] installing 2 into C:\\Users\\xiaolin\\AppData\\Errand\n[t] check failed\n');
    const r = shellReport('2026.1221.3', env)!;
    assert.equal(r.current, '2026.1221.3');
    assert.match(r.detail, /坏版本 \["2026\.1221\.9"\]/);
    assert.match(r.detail, /\.part\(0MB\)/);
    assert.match(r.detail, /check failed/);
    assert.ok(!r.detail.includes('xiaolin'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
