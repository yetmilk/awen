import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentToRelay } from '../../shared/protocol';
import { VOICE_PARALLEL_FEATURE } from '../../shared/protocol';
import type { AgentConfig } from './config';
import { Supervisor } from './supervisor';

test('Supervisor 真实并行验证：语音通话轮不会中断在跑的后台轮，两轮各自正常完成', async () => {
  assert.equal(VOICE_PARALLEL_FEATURE, 'voice_parallel');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-voice-par-'));
  const fake = path.join(dir, 'codex.mjs');
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fake' } }));
  // 后台轮延迟 500ms，语音轮 20ms 立即返回；codex exec 从 stdin 读 prompt，验证语音轮不 abort 后台轮且率先完成
  fs.writeFileSync(
    fake,
    `
    if (process.argv.includes('app-server')) process.exit(1);
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const input = Buffer.concat(chunks).toString('utf8');
    const isBg = input.includes('SLOW_BG_MARKER');
    await new Promise((r) => setTimeout(r, isBg ? 500 : 20));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: isBg ? 'BG_OK' : 'VOICE_OK' } }));
    `,
  );
  const cfg = { claude: false, openai: { codexHome: dir, codexPath: fake } } as AgentConfig;
  const doneOrder: string[] = [];
  const results = new Map<string, Extract<AgentToRelay, { t: 'sup_done' }>>();
  let resolveAll!: () => void;
  const allDone = new Promise<void>((r) => (resolveAll = r));

  const sup = new Supervisor(cfg, {} as never, (m: AgentToRelay) => {
    if (m.t === 'sup_done') {
      doneOrder.push(m.roundId);
      results.set(m.roundId, m);
      if (results.size === 2) resolveAll();
    }
  });

  try {
    // 1. 先起慢后台轮
    sup.onMessage({
      t: 'sup_run',
      trigger: 'user',
      background: true,
      roundId: 'bg-round',
      model: 'gpt-6',
      prompt: 'SLOW_BG_MARKER 后台巡查任务',
      claudeFallback: 'subscription',
    });
    await new Promise((r) => setTimeout(r, 60));

    // 2. 后台轮运行中，立即派语音通话轮（走冷启动回退，不启用 warm 进程）
    sup.onMessage({
      t: 'sup_run',
      trigger: 'user',
      voiceCall: true,
      roundId: 'voice-round',
      model: 'gpt-6',
      prompt: '现在线上怎么样',
      claudeFallback: 'subscription',
    });

    await Promise.race([
      allDone,
      new Promise((_, rej) => setTimeout(() => rej(new Error('等待双通道完成超时')), 8000)),
    ]);

    assert.deepEqual(doneOrder, ['voice-round', 'bg-round'], '语音轮应先完成，且后台轮未被中断');
    assert.equal(results.get('voice-round')?.ok, true);
    assert.equal(results.get('voice-round')?.text, 'VOICE_OK');
    assert.equal(results.get('bg-round')?.ok, true);
    assert.equal(results.get('bg-round')?.text, 'BG_OK');
  } finally {
    sup.disconnected();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
