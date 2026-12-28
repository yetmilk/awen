import os from 'node:os';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';

export function limitHandshake(sock: WebSocket, deadlineMs = 20_000) {
  const start = performance.now();
  const timer = setTimeout(() => {
    if (sock.readyState !== WebSocket.CONNECTING) return;
    console.warn(`[agent] 中转握手超时，重新连接 elapsedMs=${Math.round(performance.now() - start)}`);
    sock.terminate();
  }, deadlineMs);
  timer.unref();
  const clear = () => clearTimeout(timer);
  sock.once('open', clear);
  sock.once('close', clear);
}

function sample() {
  return { wall: Date.now(), mono: performance.now(), cpu: process.cpuUsage(), loop: performance.eventLoopUtilization() };
}

export function monitorLoop(state: () => string, intervalMs = 5000, lateMs = 5000) {
  let prev = sample();
  return setInterval(() => {
    const next = sample();
    const elapsed = Math.round(next.mono - prev.mono);
    const wall = next.wall - prev.wall;
    if (Math.max(elapsed, wall) >= intervalMs + lateMs) {
      const cpu = Math.round((next.cpu.user - prev.cpu.user + next.cpu.system - prev.cpu.system) / 1000);
      console.warn(`[loop] pid=${process.pid} ${state()} wallMs=${wall} elapsedMs=${elapsed} cpuMs=${cpu} activeMs=${Math.round(next.loop.active - prev.loop.active)} load1=${os.loadavg()[0].toFixed(1)} rssMB=${Math.round(process.memoryUsage.rss() / 1048576)}`);
    }
    prev = next;
  }, intervalMs).unref();
}
