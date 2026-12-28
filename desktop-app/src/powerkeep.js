// 桌面端防休眠（Electron powerSaveBlocker）与系统唤醒/解锁/网络恢复立即重连（powerMonitor）。
// 通过依赖注入接收 Electron 对象，方便在纯 Node 环境下完整单测。
'use strict';

const DEFAULT_COOLDOWN_MS = 1500;

/**
 * @param {object} [o]
 * @param {object} [o.powerSaveBlocker] Electron powerSaveBlocker
 * @param {object} [o.powerMonitor]     Electron powerMonitor
 * @param {() => object} [o.readLocal]  读 local.json
 * @param {(patch: object) => object} [o.writeLocal] 写 local.json
 * @param {() => boolean} [o.shouldHold] 当前是否需要保持防休眠（例如接活模式且未退出）
 * @param {(reason: string) => void} [o.onWake] 唤醒/网络恢复后触发 agent 立即重连
 * @param {(...a: any[]) => void} [o.log]
 * @param {number} [o.cooldownMs]
 * @param {() => number} [o.now]
 */
function create({
  powerSaveBlocker,
  powerMonitor,
  readLocal,
  writeLocal,
  shouldHold = () => true,
  onWake = () => {},
  log = () => {},
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now(),
} = {}) {
  let blockerId = null;
  let disposed = false;
  let lastWakeAt = 0;
  let lastReason = '';
  let listenersBound = false;

  /** 默认开启防休眠，只有显式设为 false 时才关闭 */
  function enabled() {
    try {
      const cfg = readLocal ? readLocal() : {};
      return cfg.keepAwake !== false;
    } catch {
      return true;
    }
  }

  function holding() {
    if (blockerId == null) return false;
    try {
      if (powerSaveBlocker && typeof powerSaveBlocker.isStarted === 'function') {
        return !!powerSaveBlocker.isStarted(blockerId);
      }
    } catch {}
    return true;
  }

  function release() {
    if (blockerId == null) return;
    const id = blockerId;
    blockerId = null;
    try {
      if (powerSaveBlocker && typeof powerSaveBlocker.stop === 'function') {
        if (!powerSaveBlocker.isStarted || powerSaveBlocker.isStarted(id)) {
          powerSaveBlocker.stop(id);
        }
      }
      log('powerkeep', `stopped prevent-app-suspension id=${id}`);
    } catch (err) {
      log('powerkeep', 'stop blocker failed', err && err.message);
    }
  }

  /** 按当前开关与运行模式同步 powerSaveBlocker 持有状态 */
  function sync() {
    if (disposed) {
      release();
      return false;
    }
    const want = enabled() && !!shouldHold();
    if (want) {
      if (!holding() && powerSaveBlocker && typeof powerSaveBlocker.start === 'function') {
        try {
          blockerId = powerSaveBlocker.start('prevent-app-suspension');
          log('powerkeep', `started prevent-app-suspension id=${blockerId}`);
        } catch (err) {
          log('powerkeep', 'start blocker failed', err && err.message);
        }
      }
      return holding();
    }
    release();
    return false;
  }

  function setEnabled(on) {
    const val = !!on;
    if (writeLocal) writeLocal({ keepAwake: val });
    sync();
    return val;
  }

  /** 系统唤醒 / 解锁 / 网络恢复：合并极短时间内的重复事件，立即通知 agent 探活或重连 */
  function triggerWake(reason) {
    if (disposed) return false;
    const t = now();
    const r = String(reason || 'wake');
    // 冷却期内重复触发跳过；但 resume 后网络刚恢复（online）隔 >=500ms 允许补触发一次
    if (t - lastWakeAt < cooldownMs && !(r === 'online' && lastReason !== 'online' && t - lastWakeAt >= 500)) {
      log('powerkeep', `skip wake(${r}) within cooldown`);
      return false;
    }
    lastWakeAt = t;
    lastReason = r;
    log('powerkeep', `wake(${r}) -> reconnect`);
    sync();
    try {
      onWake(r);
    } catch (err) {
      log('powerkeep', 'onWake failed', err && err.message);
    }
    return true;
  }

  const onSuspend = () => log('powerkeep', 'system suspend');
  const onResume = () => triggerWake('resume');
  const onUnlock = () => triggerWake('unlock-screen');
  const onLock = () => log('powerkeep', 'screen locked');

  function start() {
    disposed = false;
    sync();
    if (!listenersBound && powerMonitor && typeof powerMonitor.on === 'function') {
      listenersBound = true;
      powerMonitor.on('suspend', onSuspend);
      powerMonitor.on('resume', onResume);
      powerMonitor.on('unlock-screen', onUnlock);
      powerMonitor.on('lock-screen', onLock);
    }
  }

  function dispose() {
    disposed = true;
    release();
    if (listenersBound && powerMonitor && typeof powerMonitor.removeListener === 'function') {
      listenersBound = false;
      powerMonitor.removeListener('suspend', onSuspend);
      powerMonitor.removeListener('resume', onResume);
      powerMonitor.removeListener('unlock-screen', onUnlock);
      powerMonitor.removeListener('lock-screen', onLock);
    }
  }

  return { enabled, setEnabled, holding, sync, triggerWake, start, dispose };
}

module.exports = { create };
