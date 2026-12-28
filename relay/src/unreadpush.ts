// 推送分两档（2026-12-19 用户选的方案 C，替换 12-17 的“只推未读条数”）：
// - ask（等你处理）：要你拍板 / 回答 / 动手、还在等你。每件事单独一条、照原文推，App 走“等你处理”渠道（响铃、横幅、锁屏显示），
//   同一件事按 tag 替换，处理完按 tag 撤回。
// - info（普通消息）：做完了、进展、Awen 说的话。Awen 聊天有未读时合成一条“N 条未读消息”（同一个 tag，新的替换旧的），
//   正文是最新那条，展开列最近几条；App 走“Awen 消息”渠道（不响，只进通知栏）。在哪台设备上把 Awen 聊天读完了，这条就清掉。
// - 触发的那件事没进 Awen 聊天（这时没有未读）：照原样推，不能说“0 条未读”把事情漏掉。

import type { SessionEvent } from '../../shared/protocol';
import { unreadable } from './supread';

/** 未读条数那一条推送的 tag（网页推送、App 通知栏都按它替换 / 清掉） */
export const UNREAD_TAG = 'unread';

export type PushLevel = 'ask' | 'info';

export interface PushMsg {
  title: string;
  body: string;
  url: string;
  tag?: string;
  level?: PushLevel;
  /** 汇总那条展开后列的几行（最新的在前） */
  lines?: string[];
  /** 汇总那条的条数（App 角标） */
  count?: number;
}

/** 展开时最多列几条 */
export const UNREAD_LINES = 3;

/** 要推的这条换成什么：等你处理的照原样单独推；其他的 Awen 聊天有未读 → 汇总成一条；没有 → 原样 */
export function unreadPush(orig: PushMsg, unread: number, lines: string[] = []): PushMsg {
  if (orig.level === 'ask') return { ...orig, level: 'ask' };
  const n = Math.max(0, Math.floor(Number(unread) || 0));
  if (!n) return { ...orig, level: 'info' };
  const shown = n > 99 ? '99+' : String(n);
  const ls = lines.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, UNREAD_LINES);
  return {
    title: `${shown} 条未读消息`,
    body: ls[0] || `你有 ${shown} 条未读消息`,
    url: '/#/sup',
    tag: UNREAD_TAG,
    level: 'info',
    lines: ls,
    count: n,
  };
}

/** Awen 聊天里没读的那几条，各取一行（最新的在前）：有标题用标题，没有用正文第一行 */
export function unreadLines(events: readonly { seq: number; kind: string; title?: string; text?: string }[], readSeq: number, max = UNREAD_LINES, seen: readonly number[] = []): string[] {
  const out: string[] = [];
  for (let i = events.length - 1; i >= 0 && out.length < max; i--) {
    const e = events[i];
    if (e.seq <= readSeq) break;
    if (!unreadable(e as SessionEvent) || seen.includes(e.seq)) continue; // 和未读条数同一套口径
    const line = (e.title || (e.text ?? '').split('\n').find((x) => x.trim()) || '').trim();
    if (line) out.push(line.length > 60 ? line.slice(0, 59) + '…' : line);
  }
  return out;
}
