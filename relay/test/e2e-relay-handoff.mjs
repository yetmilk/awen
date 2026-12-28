import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

const local = '127.0.0.1';
const probe = net.createServer().listen(0, local);
await once(probe, 'listening');
const base = local + ':' + probe.address().port;
const dir = fs.mkdtempSync(path.resolve(import.meta.dirname, '../../out/relay-handoff-'));
const env = {
  ...process.env, PORT: String(probe.address().port), HOST: local, DATA_DIR: dir,
  RELAY_SECRET: randomUUID() + randomUUID(), RELAY_PASSWORD: randomUUID(), RELAY_AGENT_TOKEN: randomUUID(),
  AUTO_UPDATE_AGENTS: '0', SECRETARY_RELAY_DELAY_MS: '40',
};
await new Promise(resolve => probe.close(resolve));
let server;
let log = '';
async function until(check, name) {
  for (let count = 0; count < 500; count++) {
    const result = await check();
    if (result) return result;
    await sleep(30);
  }
  throw Error(name + ' 超时 ' + log.slice(-600));
}
async function launch() {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    env, cwd: path.resolve(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { log += data; });
  await until(() => fetch('http://' + base + '/api/version').catch(() => false), '健康检查');
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const done = once(server, 'exit');
  server.kill('SIGTERM');
  await done;
}
async function connect(role, token) {
  const socket = new WebSocket('ws://' + base + '/ws?role=' + role + '&token=' + token);
  const messages = [];
  socket.on('message', data => messages.push(JSON.parse(String(data))));
  await once(socket, 'open');
  return {
    socket, send: msg => socket.send(JSON.stringify(msg)),
    take: (kind, match = () => true) => until(() => {
      const index = messages.findIndex(item => item.t === kind && match(item));
      if (index !== -1) return messages.splice(index, 1)[0];
    }, kind),
  };
}
const hello = { t: 'hello', machine: { id: 'handoff', name: 'handoff' }, bootAt: Date.now(), projects: [], running: [],
  features: ['secretary', 'supervisor', 'report_status', 'sup_chat', 'self_update', 'restart'] };
const delivery = { host: randomUUID().replaceAll('-', ''), seq: 1 };
try {
  await launch();
  const login = await (await fetch('http://' + base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: env.RELAY_PASSWORD }) })).json();
  const client = await connect('client', login.token);
  let agent = await connect('agent', env.RELAY_AGENT_TOKEN);
  agent.send(hello);
  agent.send({ t: 'synced' });
  client.send({ t: 'sup_send', text: '验收更新' });
  const { roundId } = await agent.take('sup_run', msg => msg.trigger === 'user');
  const reqId = randomUUID();
  const post = { t: 'sup_call', roundId, reqId, tool: 'post_message', args: { title: 'HANDOFF_ONCE' }, delivery };
  agent.send(post);
  const result = await agent.take('sup_reply');
  assert.ok(result.ok, result.error);
  const closed = once(client.socket, 'close');
  await stop();
  assert.equal((await closed)[0], 1012);
  await launch();
  agent = await connect('agent', env.RELAY_AGENT_TOKEN);
  agent.send({ ...hello, liveRounds: [roundId], pendingTools: [reqId] });
  agent.send(post);
  agent.send({ t: 'synced' });
  assert.deepEqual(await agent.take('sup_reply'), result);
  await agent.take('host_ack', ack => ack.seq === 1);
  agent.send({ t: 'sup_call', roundId, reqId: 'verify', tool: 'read_chat', args: { limit: 10 } });
  const read = await agent.take('sup_reply', msg => msg.reqId === 'verify');
  assert.ok(read.ok, read.error);
  assert.equal(read.data.lines.filter(line => line.text.includes('HANDOFF_ONCE')).length, 1, JSON.stringify(read.data));
  agent.send({ t: 'sup_done', ok: true, roundId });
  await sleep(150);
  console.log('通过：1012 通知、接回 Awen 原轮、找回工具回执、重复投递只写一次');
} finally {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
