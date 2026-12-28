// 借用授权型号的一轮：交回的长正文不能在“做完”声明里被截成半句（FB-1223-fb9c）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';
import { PeerAgent } from './collaboration';

async function run(answer: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-full-'));
  const events: SessionEventBody[] = [];
  let done: Promise<unknown> | undefined;
  const guest: PeerAgent = new PeerAgent({ enqueue(job) {
    done = job.peerRun!(root, new AbortController().signal, e => events.push(e), {} as never);
  }, stop() { assert.fail(); } }, m => {
    if (m.t === 'peer_ready') guest.receive({ t: 'peer_end', turn: m.turn, text: answer });
  }, async () => assert.fail());
  guest.receive({ t: 'peer_prepare', turn: 't', sessionId: 's', projectId: 'p' });
  await done;
  fs.rmSync(root, { recursive: true, force: true });
  const text = events.find(e => e.kind === 'text'), report = events.find(e => e.kind === 'report');
  assert.ok(text?.kind === 'text' && report?.kind === 'report');
  return { text: text.text, report };
}

test('超过 300 字的回答：正文和声明都是全文', async () => {
  const answer = '调和规则：' + '品质影响成品的数值。'.repeat(150) + '结尾';
  const r = await run(answer);
  assert.equal(r.text, answer);
  assert.equal(r.report.text, answer);
  assert.equal(r.report.status, 'done');
});

test('超长回答：正文不截，声明按 relay 的 4000 字上限', async () => {
  const answer = '受阻：' + '长'.repeat(9000);
  const r = await run(answer);
  assert.equal(r.text, answer);
  assert.equal(r.report.text.length, 4000);
  assert.equal(r.report.status, 'blocked');
});
