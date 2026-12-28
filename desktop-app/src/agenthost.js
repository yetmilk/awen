// 接活程序（agent）的守护：桌面 App 里启动、看着、更新、退回 agent。只用 Node 自带模块，不依赖 Electron（方便单独测试）。
//
// 目录（home = 用户数据目录/agent-home）：
//   config.json        agent 的配置（配对后写入；之后只有 agent 自己改）
//   agent/versions/<版本>/agent.mjs   下载的新版本（agent 的 pkgmode.ts 下载、解压）
//   agent/pending.json  agent 下好新版本后写的“下次换这个”
//   agent/state.json    { current, previous, bad: [], trial: { version, from, starts: [], at } }
//   agent/reverted.json 退回了：{ from, to, reason }（新进程连上服务器后报给 relay，然后删掉）
//   logs/agent.log      agent 的输出（超过 5MB 轮换一份 .1）
// 运行版本：state.current 对应的目录完好、不在 bad 里就用它，否则用 App 自带的（bundledDir）；App 自带的更新就用自带的。
// 退回：换成新版本后进入“试用期”。试用期里 2 分钟内崩溃 3 次，或者 3 分钟内一直没连上服务器（旧版本连得上），
// 就把新版本记进 bad、换回原来的版本重启，并写 reverted.json。新版本连上服务器、稳定 60 秒，试用期结束。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { killTree } = require('./proctree');

const CRASHES = 3;
const CRASH_WINDOW_MS = 120_000;
const HEALTHY_MS = 60_000;
const CONNECT_TIMEOUT_MS = 180_000;
/** 请接活程序自己收尾退出（停工人、结束子进程树、告诉服务器）最多等多久，超时就整棵树强制结束 */
const QUIT_MS = 12_000;
const LOG_MAX = 5 * 1024 * 1024;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(v, null, 2));
  fs.renameSync(file + '.tmp', file);
}
// 版本比较和 App 外壳更新共用一份（不足三段补 0，见 appupdate-core.js）
const { cmpVer } = require('./appupdate-core');
function buildOf(dir) {
  const b = readJson(path.join(dir, 'build.json'), null);
  return b && typeof b.version === 'string' && fs.existsSync(path.join(dir, 'agent.mjs')) ? b : null;
}

class AgentHost {
  /**
   * @param {object} o
   * @param {string} o.home         数据目录
   * @param {string} o.bundledDir   App 自带的 agent 目录（有 agent.mjs、build.json）
   * @param {string} [o.execPath]   用哪个程序跑 agent（App 里是 Electron 自己，配 ELECTRON_RUN_AS_NODE）
   * @param {object} [o.env]        额外环境变量
   * @param {(s: object) => void} [o.onStatus]   agent 推来的状态
   * @param {(e: object) => void} [o.onEvent]    守护自己的事件（started / exited / reverted / switched）
   * @param {object} [o.timing]     测试用：{ crashWindow, healthy, connectTimeout, restartDelay, quit }
   */
  constructor(o) {
    this.o = o;
    this.home = o.home;
    this.stateFile = path.join(o.home, 'agent', 'state.json');
    this.pendingFile = path.join(o.home, 'agent', 'pending.json');
    this.revertedFile = path.join(o.home, 'agent', 'reverted.json');
    this.configFile = path.join(o.home, 'config.json');
    this.logFile = path.join(o.home, 'logs', 'agent.log');
    this.t = { crashWindow: CRASH_WINDOW_MS, healthy: HEALTHY_MS, connectTimeout: CONNECT_TIMEOUT_MS, restartDelay: 2000, quit: QUIT_MS, ...(o.timing || {}) };
    this.child = null;
    this.stopped = true;
    this.status = null;
    this.seq = 0;
    this.waiting = new Map();
    this.crashes = 0;
    this.timers = {};
    this.running = null; // { version, dir }
  }

  state() {
    const s = readJson(this.stateFile, {});
    return { current: s.current || null, previous: s.previous || null, bad: Array.isArray(s.bad) ? s.bad : [], trial: s.trial || null };
  }
  saveState(s) { writeJson(this.stateFile, s); }
  versionDir(v) { return path.join(this.home, 'agent', 'versions', v); }
  configured() { return fs.existsSync(this.configFile); }
  bundled() { return buildOf(this.o.bundledDir); }

  /** 决定这次跑哪个版本（会处理 pending、App 自带更新的情况） */
  choose() {
    const s = this.state();
    const bundled = this.bundled();
    const pending = readJson(this.pendingFile, null);
    if (pending && typeof pending.version === 'string') {
      try { fs.rmSync(this.pendingFile, { force: true }); } catch {}
      const b = buildOf(this.versionDir(pending.version));
      const running = s.current || (bundled && bundled.version);
      if (b && !s.bad.includes(pending.version) && cmpVer(pending.version, running) > 0) {
        s.previous = s.current; // null = App 自带的
        s.current = pending.version;
        s.trial = { version: pending.version, from: running, starts: [], at: Date.now() };
        this.saveState(s);
        this.emit({ t: 'switched', from: running, to: pending.version });
      }
    }
    let dir = null, version = null;
    if (s.current && !s.bad.includes(s.current) && buildOf(this.versionDir(s.current))) {
      dir = this.versionDir(s.current);
      version = s.current;
    }
    // App 自带的版本更新（装了新版 App）：用自带的
    if (bundled && (!version || cmpVer(bundled.version, version) >= 0)) {
      if (s.current) { s.current = null; s.trial = null; this.saveState(s); }
      dir = this.o.bundledDir;
      version = bundled.version;
    }
    if (!dir) throw new Error('找不到可用的 Awen 电脑端（App 自带的也坏了），重新安装 Awen');
    return { dir, version };
  }

  emit(e) { try { this.o.onEvent && this.o.onEvent(e); } catch {} }

  log(line) {
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      try { if (fs.statSync(this.logFile).size > LOG_MAX) fs.renameSync(this.logFile, this.logFile + '.1'); } catch {}
      fs.appendFileSync(this.logFile, line);
    } catch {}
  }

  start() {
    if (!this.configured()) throw new Error('还没配对');
    this.stopped = false;
    this.spawn();
  }

  spawn() {
    clearTimeout(this.timers.restart);
    const { dir, version } = this.choose();
    const s = this.state();
    if (s.trial && s.trial.version === version) {
      s.trial.starts = [...(s.trial.starts || []), Date.now()].slice(-10);
      this.saveState(s);
    }
    const env = {
      ...process.env,
      ...(this.o.env || {}),
      ELECTRON_RUN_AS_NODE: '1',
      ERRAND_PACKAGED: '1',
      ERRAND_HOME: this.home,
      ERRAND_BAD_VERSIONS: s.bad.join(','),
      // 终端组件 node-pty 在 <版本目录>/vendor（见 agent/scripts/build-package.mjs）
      NODE_PATH: [path.join(dir, 'vendor'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
    };
    this.log(`\n===== ${new Date().toISOString()} 启动 Awen 电脑端 ${version}（${dir}）=====\n`);
    const child = fork(path.join(dir, 'agent.mjs'), [this.configFile], {
      execPath: this.o.execPath || process.execPath,
      cwd: this.home,
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    this.running = { version, dir };
    this.status = null;
    child.stdout.on('data', (d) => this.log(String(d)));
    child.stderr.on('data', (d) => this.log(String(d)));
    child.on('message', (m) => this.onMessage(m));
    child.on('exit', (code, sig) => this.onExit(child, code, sig));
    this.emit({ t: 'started', version, pid: child.pid });
    // 试用期：一直连不上就退回
    clearTimeout(this.timers.connect);
    if (s.trial && s.trial.version === version) {
      this.timers.connect = setTimeout(() => {
        if (this.child === child && !(this.status && (this.status.online || this.status.unbound))) this.revert(`新版本 ${version} 启动后 ${Math.round(this.t.connectTimeout / 1000)} 秒还没连上服务器`);
      }, this.t.connectTimeout);
    }
  }

  onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'reply') {
      const w = this.waiting.get(m.id);
      if (w) { this.waiting.delete(m.id); m.ok ? w.resolve(m.data) : w.reject(new Error(m.error || '失败')); }
      return;
    }
    // 迁移数据目录（agent/src/datamove.ts）：进度转给设置页；迁移完 agent 让 App 记下新目录（回 app_reply，agent 等到才删旧目录）
    if (m.t === 'datadir_progress') {
      try { this.o.onDataDirProgress && this.o.onDataDirProgress(m); } catch {}
      return;
    }
    if (m.t === 'datadir_switched') {
      let ok = true;
      let error;
      try {
        const patch = this.o.onDataDirSwitched ? this.o.onDataDirSwitched(String(m.dir || '')) : null;
        if (!patch) throw new Error('这个 App 不管数据目录');
        // 之后接活程序崩溃 / 更新重启也按新目录起
        this.o.env = { ...(this.o.env || {}) };
        for (const [k, v] of Object.entries(patch)) { if (v == null) delete this.o.env[k]; else this.o.env[k] = v; }
      } catch (err) { ok = false; error = err.message; }
      try { this.child && this.child.send({ t: 'app_reply', id: m.id, ok, ...(error ? { error } : {}) }); } catch {}
      return;
    }
    if (m.t === 'app_release') {
      try { this.o.onAppRelease && this.o.onAppRelease(m); } catch {}
      return;
    }
    if (m.t === 'status') {
      this.status = m;
      try { this.o.onStatus && this.o.onStatus(m); } catch {}
      if (m.online) this.onOnline();
    }
  }

  /** 连上服务器：试用中的版本稳定一会儿就算成功 */
  onOnline() {
    this.crashes = 0;
    const s = this.state();
    if (!s.trial || !this.running || s.trial.version !== this.running.version || this.timers.healthy) return;
    const child = this.child;
    this.timers.healthy = setTimeout(() => {
      this.timers.healthy = null;
      const st = this.state();
      if (this.child === child && this.status && this.status.online && st.trial && st.trial.version === this.running.version) {
        st.trial = null;
        this.saveState(st);
        clearTimeout(this.timers.connect);
        this.emit({ t: 'healthy', version: this.running.version });
      }
    }, this.t.healthy);
  }

  onExit(child, code, sig) {
    if (this.child !== child) return;
    this.child = null;
    for (const w of this.waiting.values()) w.reject(new Error('Awen 电脑端退出了'));
    this.waiting.clear();
    clearTimeout(this.timers.healthy); this.timers.healthy = null;
    clearTimeout(this.timers.connect);
    this.status = null;
    try { this.o.onStatus && this.o.onStatus(null); } catch {}
    this.emit({ t: 'exited', code, sig });
    if (this.stopped) return;
    const s = this.state();
    if (s.trial && this.running && s.trial.version === this.running.version) {
      const recent = (s.trial.starts || []).filter((t) => Date.now() - t < this.t.crashWindow);
      if (code !== 0 && recent.length >= CRASHES) return this.revert(`新版本 ${this.running.version} 启动后连续崩溃（${recent.length} 次）`);
    }
    // 正常退出（更新 / 重启）马上拉起；崩溃退避
    const delay = code === 0 ? 300 : Math.min(30_000, this.t.restartDelay * 2 ** Math.min(this.crashes++, 4));
    this.timers.restart = setTimeout(() => { if (!this.stopped) this.spawn(); }, delay);
  }

  /** 新版本不行：记进 bad，换回原来的版本 */
  revert(reason) {
    const s = this.state();
    const bad = s.trial ? s.trial.version : this.running && this.running.version;
    const to = s.trial ? s.trial.from : s.previous;
    s.bad = [...new Set([...s.bad, bad].filter(Boolean))];
    s.current = s.previous && s.previous !== bad ? s.previous : null;
    s.previous = null;
    s.trial = null;
    this.saveState(s);
    writeJson(this.revertedFile, { from: bad, to, reason, at: Date.now() });
    this.log(`\n===== 退回：${reason}，换回 ${to || 'App 自带版本'} =====\n`);
    this.emit({ t: 'reverted', from: bad, to, reason });
    const child = this.child;
    this.crashes = 0;
    if (child) {
      // 还在跑（连不上的情况）：关掉，exit 里会按新的 state 拉起旧版本
      void this.terminate(child, '新版本退回');
    } else if (!this.stopped) {
      this.timers.restart = setTimeout(() => this.spawn(), 300);
    }
  }

  request(msg, timeoutMs = 15_000) {
    if (!this.child || !this.child.connected) return Promise.reject(new Error('Awen 电脑端没在运行'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('Awen 电脑端没回应')); }, timeoutMs);
      this.waiting.set(id, { resolve: (d) => { clearTimeout(timer); resolve(d); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.child.send({ ...msg, id });
    });
  }

  /**
   * 结束一个接活进程，不留孤儿：先通过本地通道请它自己收尾（停工人并报成被打断、结束它开的整棵子进程树、告诉服务器后断开，
   * 见 agent/src/shutdown.ts）；旧版不认 quit、没回应、超时还没退，就把它连同整棵子进程树强制结束（proctree.js）。
   * 不能直接 child.kill()：Windows 上那是 TerminateProcess，接活程序的退出处理一行都跑不到，Claude Code 开的命令全成孤儿。
   */
  terminate(child, why, handoff = false) {
    const live = () => child.exitCode === null && child.signalCode === null;
    if (!child || !live()) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      let forced = false;
      const force = () => {
        if (forced || !live()) return;
        forced = true;
        this.log(`\n===== ${new Date().toISOString()} Awen 电脑端没自己退出，整棵进程树强制结束（${why}）=====\n`);
        killTree(child.pid).catch(() => {}).finally(() => { if (live()) { try { child.kill('SIGKILL'); } catch {} } });
      };
      const timer = setTimeout(force, this.t.quit);
      // 保底：强制结束后还等不到 exit 也不卡住 App 退出
      const hard = setTimeout(() => finish(), this.t.quit + 5000);
      const finish = () => { if (done) return; done = true; clearTimeout(timer); clearTimeout(hard); resolve(); };
      child.once('exit', finish);
      if (!child.connected) return force();
      const id = ++this.seq;
      // 回复“未知请求”（旧版接活程序）：马上强制结束；回复好了：等它自己退
      this.waiting.set(id, { resolve: () => {}, reject: () => force() });
      try { child.send({ t: 'quit', why, id, handoff }); } catch { this.waiting.delete(id); force(); }
    });
  }

  /** 停止（App 退出时）：请它收尾退出，最多等 quit 毫秒，之后整棵树强制结束 */
  stop({ handoff = false } = {}) {
    this.stopped = true;
    for (const k of Object.keys(this.timers)) clearTimeout(this.timers[k]);
    const child = this.child;
    if (!child) return Promise.resolve();
    return this.terminate(child, handoff ? '桌面 App 更新' : '桌面 App 退出', handoff);
  }

  restart({ handoff = true } = {}) {
    if (this.child) void this.terminate(this.child, '桌面 App 重启 Awen 电脑端', handoff);
    else if (!this.stopped) this.spawn();
  }

  /** 系统唤醒 / 网络恢复：通知运行中的 agent 立即探活或重连；若正处于重启退避等待则提前拉起 */
  reconnect(reason = 'wake') {
    if (this.stopped) return;
    if (!this.child && this.timers.restart) {
      clearTimeout(this.timers.restart);
      this.timers.restart = null;
      this.spawn();
      return;
    }
    if (this.child && this.child.connected) {
      void this.request({ t: 'reconnect', reason }, 5000).catch(() => {});
    }
  }
}

module.exports = { AgentHost, cmpVer, buildOf };
