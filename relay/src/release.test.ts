import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRelease, readRelease, readReleaseHistory, releaseOf } from './release';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

function dir(files: Record<string, string>) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-release-'));
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(d, k), v);
  return d;
}

test('读 VERSION：提交号、版本号、部署时间；老部署没有版本号', () => {
  const d = dir({ VERSION: `{"commit":"${A}","version":"2026.12.07.2","at":"2026-12-07T08:00:00Z","by":"x"}\n`, OLD: `{"commit":"${B}","at":"2026-12-06T08:00:00Z"}` });
  assert.deepEqual(readRelease(path.join(d, 'VERSION')), { commit: A, version: '2026.12.07.2', deployedAt: Date.parse('2026-12-07T08:00:00Z') });
  assert.deepEqual(readRelease(path.join(d, 'OLD')), { commit: B, deployedAt: Date.parse('2026-12-06T08:00:00Z') });
  assert.deepEqual(readRelease(path.join(d, 'nope')), {});
});

test('版本号格式不对就不认', () => {
  const d = dir({ VERSION: `{"commit":"${A}","version":"1.2<script>"}` });
  assert.equal(readRelease(path.join(d, 'VERSION')).version, undefined);
});

test('VERSIONS + 当前这次：提交换算成版本号；重复部署取最早的；坏行跳过', () => {
  const d = dir({ VERSIONS: `2026.12.06.1 ${A} t\n2026.12.07.1 ${A} t\nbad line\n2026.12.07.2 ${B} t\n` });
  const h = readReleaseHistory(path.join(d, 'VERSIONS'), { commit: C, version: '2026.12.07.3' });
  assert.equal(releaseOf(h, A), '2026.12.06.1');
  assert.equal(releaseOf(h, B), '2026.12.07.2');
  assert.equal(releaseOf(h, C), '2026.12.07.3');
  assert.equal(releaseOf(h, 'd'.repeat(40)), undefined);
  assert.equal(releaseOf(h, undefined), undefined);
});

test('短提交号按前缀找，对不上或有歧义就不换算', () => {
  const h = new Map([[`abc1234${'0'.repeat(33)}`, '2026.12.07.1'], [`abc9${'0'.repeat(36)}`, '2026.12.07.2']]);
  assert.equal(releaseOf(h, 'abc1234'), '2026.12.07.1');
  assert.equal(releaseOf(h, 'abc'), undefined);
  assert.equal(releaseOf(h, 'fff0000'), undefined);
});

test('loadRelease：ERRAND_VERSION_FILE 指定位置，VERSIONS 在同一目录；没有 VERSIONS 也能换算当前这次', () => {
  const d = dir({ VERSION: `{"commit":"${A}","version":"2026.12.07.4","at":"2026-12-07T08:00:00Z"}` });
  const old = process.env.ERRAND_VERSION_FILE;
  process.env.ERRAND_VERSION_FILE = path.join(d, 'VERSION');
  try {
    const { release, history } = loadRelease('/nonexistent');
    assert.equal(release.version, '2026.12.07.4');
    assert.equal(releaseOf(history, A), '2026.12.07.4');
  } finally {
    if (old === undefined) delete process.env.ERRAND_VERSION_FILE;
    else process.env.ERRAND_VERSION_FILE = old;
  }
});
