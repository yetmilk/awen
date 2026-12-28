import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ClaudeAccountsInfo, AgentToRelay, RelayToAgent } from '../../shared/protocol';
import type { AgentConfig } from './config';
import { endpoint, proof, read, registry, write, type Envelope, type FromHost, type Inventory, type Ticket } from './sessionwire';

type Link = {
  ticket: Ticket;
  socket: net.Socket;
  inventory: Inventory;
  pending: Map<number, Envelope>;
  retiring?: boolean;
};

export class SessionLinks {
  private links = new Map<string, Link>();
  private current?: Link;
  private closing = false;
  private online = false;
  private acknowledgements?: boolean;
  private dir: string;

  constructor(private cfg: AgentConfig, private send: (msg: AgentToRelay) => void, private lost: () => void, private completed: (provider: 'codex' | 'gemini') => void) {
    this.dir = registry(cfg);
  }

  async start() {
    for (const file of fs.readdirSync(this.dir).filter(name => /^[a-f0-9]{32}\.json$/.test(name))) {
      const filename = path.join(this.dir, file);
      const ticket: Ticket = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (ticket.protocol !== 1 || ticket.host + '.json' !== file) throw Error('会话服务协议不兼容');
      try {
        process.kill(ticket.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        fs.rmSync(filename, { force: true });
        continue;
      }
      await this.attach(ticket);
    }
    const host = randomBytes(16).toString('hex');
    const file = path.join(this.dir, host + '.json');
    const entry = process.argv[1];
    const child = spawn(process.execPath, [
      ...(entry.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []),
      entry, path.resolve(process.argv[2] || 'config.json'), '--session-host', host,
    ], { stdio: 'ignore', detached: true, windowsHide: true });
    child.unref();
    let failed = false;
    child.on('error', () => { failed = true; });
    const deadline = Date.now() + 20_000;
    while (!fs.existsSync(file)) {
      if (failed || child.exitCode != null || child.signalCode || Date.now() > deadline) throw Error('会话服务启动失败');
      await sleep(40);
    }
    this.current = await this.attach(JSON.parse(fs.readFileSync(file, 'utf8')));
    console.log('[handoff] 会话服务就绪，接回', this.running.length, '个执行');
  }

  private attach(ticket: Ticket): Promise<Link> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(endpoint(ticket.host));
      let link: Link | undefined;
      socket.setTimeout(5000, () => socket.destroy());
      socket.on('error', error => { if (!link) reject(error); });
      socket.on('close', () => {
        reject(Error('会话服务未交出控制权'));
        if (!link) return;
        this.links.delete(ticket.host);
        if (!this.closing && !link.retiring) this.lost();
      });
      read<FromHost>(socket, packet => {
        if ('challenge' in packet) return write(socket, { proof: proof(ticket.key, packet.challenge) });
        if ('completed' in packet) return this.completed(packet.completed);
        if ('replayed' in packet) {
          if (!link) return void socket.destroy();
          socket.setTimeout(0);
          resolve(link);
          return;
        }
        if ('inventory' in packet) {
          if (!link) {
            link = { ticket, socket, inventory: packet.inventory, pending: new Map() };
            this.links.set(ticket.host, link);
          } else {
            link.inventory = packet.inventory;
            if (this.online && link !== this.current && !link.retiring && !link.pending.size && !link.inventory.running.length &&
                !link.inventory.parked.length && !link.inventory.liveRounds.length && !link.inventory.terminals.length) {
              link.retiring = true;
              write(socket, { action: 'retire' });
            }
          }
        } else if (link) {
          if (packet.seq && packet.msg.t !== 'activity') link.pending.set(packet.seq, packet);
          if (this.online) this.forward(link, packet);
        }
      });
    });
  }

  private forward(link: Link, packet: Envelope) {
    const tagged = { ...packet.msg, delivery: { host: link.ticket.host, seq: packet.seq } };
    this.send(packet.seq ? tagged : packet.msg);
    if (this.acknowledgements === false && link.pending.delete(packet.seq)) write(link.socket, { ack: packet.seq });
  }

  accounts(accounts: ClaudeAccountsInfo) {
    for (const link of this.links.values()) write(link.socket, { accounts });
  }

  connected() {
    this.online = true;
    this.acknowledgements = undefined;
    for (const link of this.links.values()) for (const item of link.pending.values()) this.forward(link, item);
  }

  disconnected() {
    this.online = false;
    for (const link of this.links.values()) write(link.socket, { action: 'offline' });
  }

  private get inventories() { return [...this.links.values()].map(link => link.inventory); }
  get jobs() { return this.inventories.flatMap(info => info.jobs); }
  migrate(ids: string[], why: string) {
    for (const link of this.links.values()) write(link.socket, { migrate: ids, why });
  }
  resume(home: string) {
    for (const link of this.links.values()) write(link.socket, { home, prev: process.env.ERRAND_PREV_DATA_DIRS });
  }
  get running() { return this.inventories.flatMap(info => info.running); }
  get parked() { return this.inventories.flatMap(info => info.parked); }
  get terminals() { return this.inventories.flatMap(info => info.terminals); }
  get busy() { return this.inventories.some(info => info.busy || info.liveRounds.length); }
  get rounds() {
    return {
      liveRounds: [...new Set([...this.inventories.flatMap(info => info.liveRounds),
        ...[...this.links.values()].flatMap(link => [...link.pending.values()].flatMap(({ msg }) => msg.t === 'sup_done' ? [msg.roundId] : []))])],
      pendingTools: this.inventories.flatMap(info => info.pendingTools),
    };
  }

  dispatch(msg: RelayToAgent) {
    if (msg.t === 'host_ready') {
      this.acknowledgements = true;
      return true;
    }
    if (this.online && this.acknowledgements === undefined) {
      this.acknowledgements = msg.t === 'host_ack';
      if (!this.acknowledgements) for (const link of this.links.values()) {
        for (const seq of link.pending.keys()) write(link.socket, { ack: seq });
        link.pending.clear();
      }
    }
    if (msg.t === 'host_ack') {
      const link = this.links.get(msg.host);
      if (link?.pending.delete(msg.seq)) write(link.socket, { ack: msg.seq });
      return true;
    }
    if (!this.current || this.closing) return false;
    const links = [...this.links.values()].filter(link => !link.retiring);
    let target: Link | undefined;
    switch (msg.t) {
      case 'run':
      case 'stop':
      case 'inject':
        target = links.find(({ inventory }) => inventory.running.includes(msg.sessionId) || inventory.parked.includes(msg.sessionId));
        if (msg.t === 'run') {
          target ??= this.current;
          if (!target.inventory.running.includes(msg.sessionId)) target.inventory.running.push(msg.sessionId);
        }
        break;
      case 'remember_result':
      case 'sup_reply':
        for (const link of links) write(link.socket, { cmd: msg });
        return false;
      case 'sup_run':
        if (['manager', 'accept', 'voice', 'habits', 'delegate'].includes(msg.trigger ?? '')) return false;
        target = this.current;
        target.inventory.liveRounds.push(msg.roundId);
        break;
      case 'sup_warm': target = this.current; break;
      case 'sup_stop': target = links.find(link => link.inventory.liveRounds.includes(msg.roundId)); break;
      case 'term_open': target = this.current; break;
      case 'term_close':
      case 'term_input':
      case 'term_watch':
      case 'term_replay':
      case 'term_resize':
        target = links.find(link => link.inventory.terminals.some(term => term.id === msg.termId));
        break;
      default: return false;
    }
    if (!target) return false;
    write(target.socket, { cmd: msg, ...(msg.t === 'run' || msg.t === 'term_open' ? { projects: this.cfg.projects } : {}) });
    return true;
  }

  async closeSession(sessionId: string) {
    for (const term of this.terminals.filter(item => item.sessionId === sessionId)) this.dispatch({ t: 'term_close', termId: term.id });
    const deadline = Date.now() + 4000;
    while (this.terminals.some(term => term.sessionId === sessionId)) {
      if (Date.now() >= deadline) throw Error('终端还在关闭');
      await sleep(50);
    }
  }

  async end(handoff: boolean) {
    this.closing = true;
    const retained = new Set<number>();
    await Promise.all([...this.links.values()].map(async link => {
      if (handoff) retained.add(link.ticket.pid);
      const closed = new Promise<void>(resolve => link.socket.once('close', () => resolve()));
      write(link.socket, { action: handoff ? 'release' : 'quit' });
      await Promise.race([closed, sleep(handoff ? 1500 : 8000)]);
      link.socket.destroy();
    }));
    return retained;
  }
}
