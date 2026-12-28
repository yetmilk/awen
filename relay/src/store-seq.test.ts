import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from './store';

// 事件立刻写盘、sessions.json 晚 300ms 存：中间异常退出，重启后编号不能重复（Awen 聊天按编号记已读，重复了新消息会被当成看过）
test('异常退出后 lastSeq 接着历史里最后一条往下排', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-seq-'));
  const a = new Store(dir, 'acc');
  const sup = a.supervisor('acc', true)!;
  const w = a.create('acc', 'p', 'x');
  for (const id of [sup.id, w.id]) a.append(id, { kind: 'notice', text: '1' });
  a.flush();
  const meta = fs.readFileSync(path.join(dir, 'sessions.json'));
  for (const id of [sup.id, w.id]) a.append(id, { kind: 'notice', text: '2' });
  a.flush();
  fs.writeFileSync(path.join(dir, 'sessions.json'), meta); // 没来得及存
  const b = new Store(dir, 'acc');
  assert.equal(b.supervisor('acc')!.lastSeq, 2);
  assert.equal(b.append(sup.id, { kind: 'notice', text: '3' })!.seq, 3);
  assert.equal(b.append(w.id, { kind: 'notice', text: '3' })!.seq, 3);
  b.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});
