// 通话「边说边转」没成时：尽快改走整段、只投递一次、原因和等待时间记得下来
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import '../public/voicewait.js';
import { pcmToWav } from './volcasr';
import { createVoice } from './voicemsg';
import { VoiceTimings } from './voicetiming';

const { create } = (globalThis as any).AwenVoiceWait;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LIM = { openMs: 40, ackMs: 40, finalMs: 80, slowMs: 200 };

function frame(text: string, isFinal: boolean): Buffer {
  const body = Buffer.from(JSON.stringify({ result: { text } }));
  const head = Buffer.alloc(12);
  Buffer.from([0x11, 0x90 | (isFinal ? 3 : 1), 0x10, 0]).copy(head);
  head.writeInt32BE(isFinal ? -1 : 1, 4);
  head.writeUInt32BE(body.length, 8);
  return Buffer.concat([head, body]);
}

/** 假火山：/async 是流式（按 mode 表现），/nostream 是整段 */
async function rig(mode: 'ok' | 'stall', opts: { partial?: string; wholeFails?: boolean; finalMs?: number } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voicefb-'));
  const volc = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => volc.once('listening', r));
  volc.on('connection', (ws, req) => {
    const stream = req.url!.startsWith('/async');
    ws.on('message', (raw) => {
      const b = raw as Buffer;
      if (b[0] !== 0x11 || b[1] >> 4 !== 2) return;
      const last = !!(b[1] & 2);
      if (!stream) {
        if (opts.wholeFails) ws.close();
        else if (last) ws.send(frame('整段转出来的话', true));
      } else if (mode === 'ok') {
        if (last) ws.send(frame('流式转出来的话', true));
      } else if (opts.partial) ws.send(frame(opts.partial, false));
    });
  });
  const vp = (volc.address() as any).port;
  const delivered: any[] = [];
  const logs: string[] = [];
  const timings = new VoiceTimings(path.join(tmp, 'timing'), Date.now, (l) => logs.push(l));
  const voice = createVoice({
    dataDir: tmp,
    machines: () => [],
    volcConfigFile: '',
    env: { VOLC_ASR_API_KEY: 'k', VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${vp}/nostream`, VOLC_ASR_STREAM_ENDPOINT: `ws://127.0.0.1:${vp}/async` },
    timings,
    streamFinalTimeoutMs: opts.finalMs ?? 150,
    deliverCall: (_acc, input) => (delivered.push(input), { delivered: true, roundId: 'r1' }),
  });
  const srv = http.createServer(async (req, res) => void (await voice.handle(req, res, new URL(req.url!, 'http://x'), 'admin')));
  srv.on('upgrade', (req, sock, head) => voice.handleAsrUpgrade(req, sock, head, new URL(req.url!, 'http://x'), 'admin'));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as any).port;
  const pcm = Buffer.alloc(32000, 1);
  return {
    delivered, timings, logs,
    async speak(turnId: string) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?call=1&direct=1&turnId=${turnId}&rate=16000`);
      const msgs: any[] = [];
      ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
      await new Promise((r) => ws.once('open', r));
      ws.send(pcm);
      await sleep(60);
      ws.send(JSON.stringify({ t: 'end', vadMs: 900 }));
      return { ws, msgs, closed: new Promise((r) => ws.once('close', r)) };
    },
    post: async (turnId: string) =>
      (await fetch(`http://127.0.0.1:${port}/api/voice?ext=wav&dur=1&call=1&direct=1&turnId=${turnId}&fallback=no_ack&streamWaitMs=2000`, { method: 'POST', body: pcmToWav(pcm) as any })).json() as Promise<any>,
    async stop() {
      for (const c of volc.clients) c.terminate();
      volc.close();
      srv.closeAllConnections();
      srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

describe('手机端等结果', () => {
  const reason = async (p: Promise<unknown>) => p.then(() => 'ok', (e: any) => e.reason);
  it('没连上 / 没人应 / 应了没下文 / 断开，各自尽快放弃并说清原因', async () => {
    assert.equal(await reason(create({ sendEnd() {}, limits: LIM }).wait(false)), 'not_open');
    assert.equal(await reason(create({ sendEnd() {}, limits: LIM }).wait(true)), 'no_ack');
    const a = create({ sendEnd() {}, limits: LIM });
    const pa = reason(a.wait(true));
    a.message({ t: 'ack' });
    assert.equal(await pa, 'no_final');
    const b = create({ sendEnd() {}, limits: LIM });
    b.fail('closed:1006');
    assert.equal(await reason(b.wait(false)), 'closed:1006');
  });
  it('服务端说在改走整段时继续等，不提前放弃', async () => {
    const w = create({ sendEnd() {}, limits: LIM });
    const p = w.wait(true);
    w.message({ t: 'ack' });
    w.message({ t: 'fallback' });
    await sleep(120);
    w.message({ t: 'final', text: '好' });
    assert.equal((await p).text, '好');
  });
  it('晚一点才连上：连上后补发「说完了」，只发一次', async () => {
    let n = 0;
    const w = create({ sendEnd: () => n++, limits: LIM });
    const p = w.wait(false);
    w.opened();
    w.opened();
    w.message({ t: 'final', text: '好' });
    await p;
    assert.equal(n, 1);
  });
});

describe('服务端改走整段', () => {
  it('流式正常：先 ack 再 final，不算改走整段', async () => {
    const r = await rig('ok');
    try {
      const s = await r.speak('t-ok');
      await s.closed;
      assert.deepEqual(s.msgs.map((m) => m.t).filter((t) => t !== 'partial'), ['ready', 'ack', 'final']);
      assert.equal(r.delivered[0].text, '流式转出来的话');
      assert.equal(r.timings.get('t-ok')!.fallback, undefined);
    } finally { await r.stop(); }
  });
  it('流式没下文：到点用整段结果（不拿半句凑数），耗时含白等的时间', async () => {
    const r = await rig('stall', { partial: '整段转' });
    try {
      const s = await r.speak('t-stall');
      await s.closed;
      assert.ok(s.msgs.some((m) => m.t === 'fallback'));
      assert.deepEqual(r.delivered.map((d) => d.text), ['整段转出来的话']);
      const rec = r.timings.get('t-stall')!;
      assert.match(rec.fallback!, /超时/);
      assert.ok(rec.streamWaitMs! >= 140);
      assert.equal(rec.asrStream, false);
    } finally { await r.stop(); }
  });
  it('整段也失败：用流式已有的半句', async () => {
    const r = await rig('stall', { partial: '半句话', wholeFails: true });
    try {
      const s = await r.speak('t-half');
      await s.closed;
      assert.deepEqual(r.delivered.map((d) => d.text), ['半句话']);
    } finally { await r.stop(); }
  });
  it('流式连着卡：整段照样能用，第三轮直接走整段不再白等', async () => {
    const r = await rig('stall', { partial: '半句' });
    try {
      for (const id of ['s1', 's2', 's3']) await (await r.speak(id)).closed;
      assert.deepEqual(r.delivered.map((d) => d.text), Array(3).fill('整段转出来的话'));
      assert.ok(r.timings.get('s2')!.fallback);
      assert.equal(r.timings.get('s3')!.fallback, undefined);
    } finally { await r.stop(); }
  });
  it('流式其实转完了、手机没收到：补传直接拿到原结果，不投两遍', async () => {
    const r = await rig('ok');
    try {
      const s = await r.speak('t-lost');
      s.ws.terminate();
      await sleep(200);
      assert.equal(r.delivered.length, 1);
      const d = await r.post('t-lost');
      assert.equal(d.text, '流式转出来的话');
      assert.equal(d.roundId, 'r1');
      assert.equal(r.delivered.length, 1);
      assert.equal(r.timings.get('t-lost')!.fallback, 'no_ack');
    } finally { await r.stop(); }
  });
  it('流式还卡着手机就补传：只投整段那一次，日志写得出原因', async () => {
    const r = await rig('stall', { finalMs: 400 });
    try {
      await r.speak('t-race');
      const d = await r.post('t-race');
      assert.equal(d.text, '整段转出来的话');
      await sleep(600);
      assert.equal(r.delivered.length, 1);
      r.timings.reportClient('admin', { turnId: 't-race', asrWaitMs: 3100, e2eFirstAudioMs: 9000 });
      assert.match(r.logs.at(-1)!, /改走整段（no_ack，先等了 2\.0s）｜说完到出字 3\.1s/);
    } finally { await r.stop(); }
  });
});
