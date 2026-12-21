// Awen 每轮输入的无损瘦身（12-20 实测一轮 2.7–2.9 万字，大头是最近聊天里的事项结果、标记、固定的磁盘说明）：
// 1. 最近聊天里的事项结果：旧的只带聊天里那几句（结论、汇报开头、留着的改动、建议下一步）+ 一句“完整汇报没带上，用 read_task 查”；
//    最新那条（还在跟用户聊的）和用户这一轮紧跟着追问的那件，照旧带完整汇报。
// 2. 带完整汇报时，聊天里那几句里已经原样在完整汇报里的段落不再重复带。
// 3. 磁盘 / 工作目录的固定说明只在有磁盘告警、或者这几条聊天在说磁盘 / 路径太长时才带。
import type { SessionEvent } from '../../shared/protocol';
import { RESULT } from './taskresult';

/** 最近聊天里，最后几条之内的最新一条事项结果带完整汇报 */
export const SLIM = { fullWithin: 6, summaryMax: 1500 };

const norm = (s: string) =>
  String(s ?? '')
    .replace(/…（完整的在事项里）|…$/gm, '')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*`_~]/g, '')
    .replace(/\s+/g, '');

/** 聊天里那几句里去掉已经在完整汇报里的段落（结论、汇报开头一段都是从完整汇报里截的） */
export function dedupeDetail(detail: string, full: string): string {
  const f = norm(full);
  return String(detail ?? '')
    .split(/\n{2,}/)
    .filter((p) => {
      const n = norm(p);
      return n && !f.includes(n);
    })
    .join('\n\n');
}

type ResultEv = { title?: string; detail?: string; text: string; full?: string };

/** 秘书输入里的一条事项结果：full=true 带完整汇报（去掉重复），否则只带聊天里那几句 */
export function resultChatLine(e: ResultEv, full: boolean): string {
  const head = `系统发的事项结果：${e.title ?? ''}`;
  const said = (e.detail ?? e.text ?? '').trim();
  const rep = e.full?.trim() ?? '';
  if (!rep) return `${head}\n${said}`;
  if (full) {
    const rest = dedupeDetail(said, rep);
    return `${head}\n${rest ? `${rest}\n\n` : ''}完整汇报：\n${rep}`.slice(0, RESULT.answerMax + 1600);
  }
  const s = said.length > SLIM.summaryMax ? said.slice(0, SLIM.summaryMax) + '…' : said;
  const covered = norm(said).includes(norm(rep));
  return `${head}\n${s}${covered ? '' : `\n（完整汇报 ${rep.length} 字没带上，要细节用 read_task 查这个事项）`}`;
}

/** 哪几条事项结果带完整汇报：最后 fullWithin 条里最新的那条，加上用户这一轮在追问的事项（follow） */
export function fullResultSeqs(old: SessionEvent[], follow: Iterable<string> = []): Set<number> {
  const out = new Set<number>();
  const want = new Set(follow);
  const isRes = (e: SessionEvent) => e.kind === 'sup_msg' && !!e.result;
  const last = old.slice(-SLIM.fullWithin).reverse().find(isRes);
  if (last) out.add(last.seq);
  if (want.size) {
    const done = new Set<string>();
    for (const e of [...old].reverse()) {
      if (e.kind !== 'sup_msg' || !e.result || !want.has(e.result) || done.has(e.result)) continue;
      done.add(e.result);
      out.add(e.seq);
    }
  }
  return out;
}

/** 在说磁盘 / 空间 / 工作目录 / 路径太长 */
export const DISK_TALK_RE = /磁盘|硬盘|空间不[够足]|盘满|写满|换盘|[A-Za-z]\s*盘|数据目录|工作目录|worktree|迁移|路径太长|路径过长|Filename too long|MAX_PATH|ENOSPC|No space left|EPERM/i;

/** 磁盘 / 工作目录说明要不要带：有电脑报了磁盘告警，或者这几条话里在说相关的事 */
export function needDiskAdvice(o: { diskWarn: boolean; texts: string[] }): boolean {
  return o.diskWarn || o.texts.some((t) => DISK_TALK_RE.test(String(t ?? '')));
}
