import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';

assert.equal(process.platform, 'darwin');
const bundle = path.resolve(process.argv[2]);
assert.ok(fs.existsSync(path.join(bundle, 'agent.mjs')));
const home = fs.mkdtempSync(path.join(process.cwd(), '.connection-test-'));
const server = http.createServer((_req, res) => res.writeHead(404).end());
const relay = new WebSocketServer({ noServer: true });
let attempts = 0;
let stalled;
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  if (++attempts === 1) {
    stalled = socket;
    return;
  }
  relay.handleUpgrade(req, socket, head, client => {
    client.once('message', data => relay.emit('hello', client, data));
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const config = path.join(home, 'config.json');
fs.writeFileSync(config, JSON.stringify({ relayUrl: `ws://127.0.0.1:${server.address().port}`, agentToken: 'loopback', machineId: 'isolated', projects: [], claude: false }));
const child = spawn(process.execPath, [path.join(bundle, 'agent.mjs'), config], {
  cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
  env: { HOME: home, PATH: home, TMPDIR: home, ERRAND_HOME: home, ERRAND_DATA_DIR: home, ERRAND_PACKAGED: '1', ERRAND_SESSION_HOST: '0', NODE_PATH: path.join(bundle, 'vendor') },
});
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
const exited = once(child, 'exit');
const signal = AbortSignal.timeout(90_000);
try {
  const [client, data] = await once(relay, 'hello', { signal });
  assert.equal(JSON.parse(data).t, 'hello');
  assert.equal(attempts, 2);
  assert.match(output, /中转握手超时/);
  assert.ok(child.kill('SIGSTOP'));
  await delay(11_000);
  assert.ok(child.kill('SIGCONT'));
  const pong = once(client, 'pong', { signal });
  client.ping();
  await pong;
  while (!output.includes('[loop]')) await delay(100, undefined, { signal });
  assert.match(output, /\[loop\].*cpuMs=.*activeMs=.*load1=/);
  assert.equal(attempts, 2);
  console.log(output.split('\n').filter(line => /握手超时|连接断开|已连接到|\[loop\]/.test(line)).join('\n'));
  console.log('PASS: handshake retry, hello, stall diagnostics, pong');
} catch (error) {
  console.error(output.slice(-1800));
  throw error;
} finally {
  child.kill('SIGKILL');
  await exited;
  stalled?.destroy();
  for (const client of relay.clients) client.terminate();
  relay.close();
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
}
