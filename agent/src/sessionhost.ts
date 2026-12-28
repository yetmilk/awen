import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { AgentToRelay, RelayToAgent } from '../../shared/protocol';
import { ClaudeAccounts } from './accounts';
import { loadConfig } from './config';
import { killDescendants } from './proctree';
import { Runner } from './runner';
import { settleRemember } from './rememberwait';
import { Supervisor } from './supervisor';
import { Terminals, terminalAvailable } from './terminal';
import { workdir, existingWorkdir } from './workspace';
import { setPoolConfig } from './wtpool';
import { setMemSettings, memSettings } from './memguard';
import { setUnitySettings, unitySettings } from './unityguard';
import { setDiskSettings, diskSettings } from './diskguard';
import { endpoint, proof, read, registry, write, type Envelope, type Ticket, type ToHost } from './sessionwire';

export function serve(host: string) {
  const cfg = loadConfig();
  const ticket: Ticket = { protocol: 1, host, key: randomBytes(32).toString('hex'), pid: process.pid };
  const file = path.join(registry(cfg), host + '.json');
  const address = endpoint(host);
  let owner: net.Socket | undefined;
  let orphanSince = Date.now();
  let closing = false;
  let seq = 0;
  const pending = new Map<number, Envelope>();
  const emit = (msg: AgentToRelay) => {
    const packet = { seq: ++seq, msg };
    if (msg.t !== 'activity') pending.set(packet.seq, packet);
    if (owner) write(owner, packet);
    if (pending.size > 10000) void finish('未确认消息达到上限');
  };
  setPoolConfig(cfg.worktreePool);
  setMemSettings(memSettings(cfg.memory));
  setUnitySettings(unitySettings(cfg.unity));
  setDiskSettings(diskSettings(cfg.disk));
  const accounts = new ClaudeAccounts(cfg);
  const runner = new Runner(cfg, accounts, (sessionId, event, executionId) => {
    emit({ t: 'event', sessionId, event, executionId });
    if (event.kind === 'status') setImmediate(publish);
  }, () => {}, sessionId => emit({ t: 'activity', sessionId }));
  runner.onGeminiDone = () => { if (owner) write(owner, { completed: 'gemini' }); };
  runner.onCodexDone = () => { if (owner) write(owner, { completed: 'codex' }); };
  const supervisor = new Supervisor(cfg, accounts, emit, () => setImmediate(publish));
  const terms = new Terminals(emit, msg => {
    if (!owner) return false;
    write(owner, { seq: 0, msg });
    return true;
  }, () => owner?.writableLength ?? 0, { idleMs: (Number(cfg.terminalIdleHours) || 24) * 3600_000, max: 8 });

  function publish() {
    const busy = runner.busyForMigration();
    if (owner) write(owner, { inventory: {
      jobs: runner.allRunningIds().map(id => ({ id, project: runner.sessionProject(id), bg: runner.bgOf(id), busy: busy.includes(id) })),
      running: runner.runningIds(), parked: runner.parkedIds(), busy: runner.busyForRestart(),
      terminals: terms.list(), ...supervisor.reconnectState(),
    } });
  }

  function command(msg: RelayToAgent) {
    switch (msg.t) {
      case 'run': return runner.enqueue(msg);
      case 'inject': return runner.injectNow(msg);
      case 'stop': return runner.stop(msg.sessionId);
      case 'remember_result': return settleRemember(msg);
      case 'sup_run':
      case 'sup_stop':
      case 'sup_reply':
      case 'sup_warm': return supervisor.onMessage(msg);
      case 'term_open':
      case 'term_replay': {
        try {
          let data;
          if (msg.t === 'term_open') {
            const project = runner.project(msg.projectId);
            if (!project || cfg.terminal === false || !terminalAvailable()) throw Error('无法打开终端');
            if (project.chat) fs.mkdirSync(workdir(project, msg.sessionId, msg.ws), { recursive: true });
            data = terms.open(msg.termId, msg.sessionId, existingWorkdir(project, msg.sessionId, msg.ws), msg.cols, msg.rows);
          } else data = terms.replay(msg.termId);
          emit({ t: 'reply', reqId: msg.reqId, ok: true, data });
        } catch (error) {
          emit({ t: 'reply', reqId: msg.reqId, ok: false, error: (error as Error).message });
        }
        return;
      }
      case 'term_input': return terms.input(msg.termId, msg.data);
      case 'term_watch': return terms.watch(msg.termId, msg.watching);
      case 'term_close': return terms.close(msg.termId);
      case 'term_resize': return terms.resize(msg.termId, msg.cols, msg.rows);
    }
  }

  async function finish(reason: string) {
    if (closing) return;
    closing = true;
    server.close();
    runner.interruptForRestart(reason, true);
    supervisor.disconnected();
    terms.closeAll();
    await killDescendants();
    fs.rmSync(file, { force: true });
    owner?.end();
    process.exit(0);
  }

  const server = net.createServer(socket => {
    const challenge = randomBytes(32).toString('hex');
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    write(socket, { challenge });
    read<ToHost>(socket, packet => {
      if (owner !== socket) {
        if (closing || owner || !('proof' in packet) || packet.proof !== proof(ticket.key, challenge)) return void socket.destroy();
        owner = socket;
        socket.setTimeout(0);
        publish();
        for (const item of pending.values()) write(socket, item);
        write(socket, { replayed: true });
        return;
      }
      if ('accounts' in packet) {
        accounts.syncProfiles(packet.accounts);
      } else if ('ack' in packet) {
        pending.delete(packet.ack);
      } else if ('action' in packet) {
        if (packet.action === 'quit') return void finish('电脑端退出');
        if (packet.action === 'retire' && !runner.allRunningIds().length && !supervisor.busy && !terms.list().length && !pending.size) return void finish('执行结束');
        terms.disconnected();
        if (packet.action === 'release') socket.end();
      } else if ('migrate' in packet) {
        runner.interruptForMigration(packet.migrate, packet.why);
        publish();
      } else if ('home' in packet) {
        process.env.ERRAND_HOME = packet.home;
        if (packet.prev) process.env.ERRAND_PREV_DATA_DIRS = packet.prev;
        runner.notifyMigrationBgStopped();
      } else if ('cmd' in packet) {
        if (packet.projects) cfg.projects = packet.projects;
        command(packet.cmd);
        publish();
      }
    });
    socket.on('close', () => {
      if (owner !== socket) return;
      owner = undefined;
      orphanSince = Date.now();
      terms.disconnected();
    });
  });
  server.listen(address, () => {
    if (process.platform !== 'win32') fs.chmodSync(address, 0o600);
    fs.writeFileSync(file + '.tmp', JSON.stringify(ticket), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  });
  setInterval(() => {
    if (!owner && Date.now() - orphanSince > 120_000) void finish('会话接管超时');
    else publish();
  }, 1000);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void finish('电脑端退出'));
}
