// 数据目录迁移记到服务器（datadirlog.ts）：12-15 一次迁移打断了工人，事后服务器上查不到迁到哪、成没成、报了什么错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataDirLog } from './datadirlog';

const M = { id: 'laptop-k4d2cfph', name: 'LAPTOP-K4D2CFPH' };

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ddlog-'));
  const lines: string[] = [];
  return { dir, file: path.join(dir, 'datadir-log.jsonl'), lines, log: new DataDirLog(path.join(dir, 'datadir-log.jsonl'), (l) => lines.push(l)) };
}

test('网页发起 → 开始（只记一次）→ 失败回滚：都写进文件和日志，能按电脑查回来', () => {
  const { dir, file, lines, log } = fresh();
  try {
    log.requested('acc1', M, 'E:\\AwenData', 'all');
    log.onProgress('acc1', M, { phase: 'prepare', pct: 0, message: '准备迁移到 E:\\AwenData', at: 1 });
    log.onProgress('acc1', M, { phase: 'wait_workers', pct: 2, message: '等工人', at: 2 });
    log.onProgress('acc1', M, { phase: 'copy', pct: 40, message: '复制中', at: 3 });
    log.onProgress('acc1', M, {
      phase: 'failed',
      pct: 100,
      message: '失败',
      at: 4,
      result: { ok: false, from: 'C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home', phase: 'copy', error: 'EPERM: operation not permitted', rolledBack: true, interrupted: [{ sessionId: 'db491f9f', projectId: 'mygame', state: 'interrupted' }] },
    });
    const all = log.list({ machineId: M.id });
    assert.deepEqual(all.map((e) => e.event), ['request', 'start', 'failed']);
    assert.equal(all[0].target, 'E:\\AwenData');
    assert.equal(all[2].error, 'EPERM: operation not permitted');
    assert.equal(all[2].rolledBack, true);
    assert.deepEqual(all[2].interrupted, ['db491f9f']);
    assert.equal(all[2].from, 'C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home');
    assert.ok(lines.some((l) => /迁移失败（copy，已回滚）：EPERM/.test(l) && /打断了 1 个工人/.test(l)), lines.join('\n'));
    assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 3);
    // 结果之后再来一次迁移：重新记开始
    log.onProgress('acc1', M, { phase: 'prepare', pct: 0, message: '准备', at: 5 });
    log.onProgress('acc1', M, { phase: 'done', pct: 100, message: '完成', at: 6, result: { ok: true, from: 'C:\\x', dataDir: 'E:\\Awen', bytes: 5, worktrees: 1, warnings: ['旧目录有文件没删掉'] } });
    const again = log.list({ accountId: 'acc1' });
    assert.deepEqual(again.map((e) => e.event), ['request', 'start', 'failed', 'start', 'done']);
    assert.equal(again[4].dataDir, 'E:\\Awen');
    assert.ok(lines.some((l) => /迁移成功：C:\\x → E:\\Awen；提醒：旧目录有文件没删掉/.test(l)));
    assert.equal(log.list({ machineId: 'other' }).length, 0);
    assert.equal(log.list({ limit: 2 }).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏数据不炸：没有进度、文件不存在时 list 返回空', () => {
  const { dir, log } = fresh();
  try {
    assert.equal(log.onProgress('acc', M, undefined), undefined);
    assert.deepEqual(log.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
