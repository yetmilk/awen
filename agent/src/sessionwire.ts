import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import type { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeAccountsInfo, AgentToRelay, RelayToAgent, AgentTermInfo } from '../../shared/protocol';
import type { AgentConfig } from './config';

export type Ticket = { host: string; key: string; pid: number; protocol: 1 };
export type Inventory = {
  running: string[];
  parked: string[];
  busy: boolean;
  jobs: { id: string; project?: string; bg: string[]; busy: boolean }[];
  liveRounds: string[];
  pendingTools: string[];
  terminals: AgentTermInfo[];
};
export type Envelope = { seq: number; msg: AgentToRelay };
export type FromHost = { replayed: true } | { completed: 'codex' | 'gemini' } | { challenge: string } | { inventory: Inventory } | Envelope;
export type ToHost = { accounts: ClaudeAccountsInfo } | { proof: string } | { ack: number } | { cmd: RelayToAgent; projects?: AgentConfig['projects'] } |
  { migrate: string[]; why: string } | { home: string; prev?: string } |
  { action: 'quit' | 'release' | 'offline' | 'retire' };

export function registry(cfg: AgentConfig) {
  const id = createHash('sha256').update(JSON.stringify([cfg.machineId, cfg.relayUrl, cfg.agentToken])).digest('hex').slice(0, 32);
  const dir = path.join(os.homedir(), '.errand', 'session-hosts', id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function endpoint(host: string) {
  if (!/^[a-f0-9]{32}$/.test(host)) throw Error('无效的会话服务编号');
  if (process.platform === 'win32') return '\\\\.\\pipe\\awen-' + host;
  return path.join(process.env.NODE_ENV === 'test' ? process.cwd() : '/tmp', 'aw-' + host.slice(0, 24));
}

export function proof(key: string, challenge: string) {
  return createHmac('sha256', key).update(challenge).digest('hex');
}

export function write(socket: Socket, packet: FromHost | ToHost) {
  if (socket.destroyed) return;
  if (socket.writableLength > 32 * 1024 * 1024) return void socket.destroy();
  socket.write(JSON.stringify(packet) + '\n');
}

export function read<Packet>(socket: Socket, receive: (packet: Packet) => void) {
  socket.setEncoding('utf8');
  let pending = '';
  socket.on('data', chunk => {
    pending += chunk;
    if (pending.length > 40 * 1024 * 1024) return void socket.destroy();
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try {
        receive(JSON.parse(line));
      } catch (error) {
        console.error('[handoff] 通道错误', error);
        socket.destroy();
        return;
      }
    }
  });
}
