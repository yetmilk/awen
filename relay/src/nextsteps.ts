// 结果里的“建议下一步”：负责 AI mark_done 的 nextSteps、快速查询工人答案里的“建议下一步：X”。
// 以前“还需要做 X（例如要另开事项打包安装桌面 App）”只写在结果正文里，直接进秘书聊天，没人问用户要不要做；
// 用户点“转成事项接着办”后负责 AI 查完又直接关了。现在系统看到建议下一步，就在秘书聊天的结果卡片下自动加
// 【开事项去做：X】【不用】按钮（不靠秘书记得问）：点开事项 → 新开一个事项，目标是 X，说明里带上原来的结果；点不用 → 只收起按钮。
// 入口：mark_done（含观察期到期、负责 AI 按你的话关掉时用上一次 mark_done 的 nextSteps）、快速查询的结果（含超时 / 出错 / 要改东西）。
// server.ts 只做接线（解析、存、按钮、开事项）。

import type { SupOption } from '../../shared/protocol';

export const NEXT = {
  /** 最多几条建议下一步（每条一个按钮） */
  max: 3,
  /** 每条最多多少字 */
  itemMax: 200,
  /** 按钮上显示多少字 */
  labelMax: 18,
  /** 按钮多久过期（和复盘提案一样 7 天：结果卡片用户可能过几天才回来看） */
  ttlMs: 7 * 24 * 3600_000,
  /** 开事项时带上原结果最多多少字 */
  contextMax: 3000,
};

/** 快速查询工人 / 旧版负责 AI 在正文里写建议下一步用的开头（工人提示里要求的写法） */
export const NEXT_MARK = '建议下一步';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const one = (s: string) => s.replace(/\s+/g, ' ').trim();
/** 去掉列表符号、编号 */
const unbullet = (s: string) => s.replace(/^\s*(?:[-*•·]|\d+[.、)）]|[（(]\d+[)）])\s*/, '').trim();
/** 没意义的：无 / 没有 / 不用 */
const empty = (s: string) => !s || /^(无|没有|暂无|不需要|不用|none|n\/a|-+)[。.]?$/i.test(s);

/** 工具参数里的 nextSteps：数组或字符串（一行一条 / 用；分隔），去空、去重、最多 NEXT.max 条 */
export function parseNextSteps(v: unknown): string[] {
  const raw: string[] = Array.isArray(v) ? v.map((x) => String(x ?? '')) : typeof v === 'string' ? v.split(/\n|；|;/) : [];
  const out: string[] = [];
  for (const r of raw) {
    const s = clip(one(unbullet(r)), NEXT.itemMax);
    if (empty(s) || out.includes(s)) continue;
    out.push(s);
    if (out.length >= NEXT.max) break;
  }
  return out;
}

/**
 * 正文里的“建议下一步”段：一行“建议下一步：X”（或“【建议下一步】”后面跟着几行列表）。
 * 返回去掉这一段后的正文和其中的建议；没有就原样返回、steps 为空
 */
export function extractNextSteps(text: string): { text: string; steps: string[] } {
  const lines = text.split('\n');
  // 要么带括号（【建议下一步】），要么后面跟冒号（建议下一步：X / **建议下一步**：X）；“建议下一步可以……”这种正文不算
  const head = /^\s*(?:[-*•]\s*)?(?:\*\*)?(?:[【[]建议(?:的)?下一步[】\]](?:\*\*)?\s*[:：]?|建议(?:的)?下一步(?:\*\*)?\s*[:：])\s*(?:\*\*)?\s*(.*)$/;
  const i = lines.findIndex((l) => head.test(l));
  if (i < 0) return { text, steps: [] };
  const first = lines[i].match(head)![1].trim();
  const items: string[] = first ? [first] : [];
  let j = i + 1;
  // 后面紧跟的列表行（空行或非列表行结束；第一行有内容时只认列表行）
  for (; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) {
      if (items.length) break;
      continue;
    }
    if (!/^\s*(?:[-*•·]|\d+[.、)）])\s+/.test(l) && (items.length || first)) break;
    items.push(l);
  }
  const steps = parseNextSteps(items);
  if (!steps.length) return { text, steps: [] };
  const rest = [...lines.slice(0, i), ...lines.slice(j)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: rest, steps };
}

/** 结果卡片正文里的那一段（列出建议下一步，按钮在下面） */
export function nextStepsBlock(steps: string[]): string {
  if (!steps.length) return '';
  return `**建议下一步**（要做就点下面的按钮开事项，不做点“不用”）：\n${steps.map((s) => `- ${s}`).join('\n')}`;
}

/** 按钮从哪个结果来：事项（taskId）或快速查询（查询工人的会话 id） */
export type NextFrom = { task: string } | { quick: string };

/** 结果卡片下的按钮：每条建议一个【开事项去做：X】，最后一个【不用】（withSkip：卡片上已经有“算了”就不再加） */
export function nextOptions(from: NextFrom, steps: string[], withSkip = true): SupOption[] {
  if (!steps.length) return [];
  const opts: SupOption[] = steps.map((s, i) => ({ label: `开事项去做：${clip(s, NEXT.labelMax)}`, next: { ...from, act: 'open' as const, i, goal: s } }));
  if (withSkip) opts.push({ label: '不用', next: { ...from, act: 'skip' as const } });
  return opts;
}

/** 新事项的标题 */
export function nextTaskTitle(goal: string): string {
  return clip(one(goal), 40);
}

/** 交给新事项负责 AI 的说明：要做的事 + 原来的结果（从哪个事项 / 查询来的） */
export function nextTaskBrief(goal: string, src: { kind: 'task' | 'quick'; title: string; no?: number; result?: string; answer?: string; others?: string[] }): string {
  const from = src.kind === 'task' ? `事项「${src.title}」${src.no ? `（#${src.no}）` : ''}的结果` : `秘书的只读快速查询（问题：${src.title}）`;
  const lines = [
    `用户在秘书聊天里看到${from}里的“建议下一步”，点了【开事项去做】，要你把这件事办了：`,
    '',
    goal,
    '',
    '下面是原来的结果（为什么要做这件事、已经查到了什么），先看完再派活，不要重复查已经查清的：',
  ];
  if (src.result) lines.push(`结论：${src.result}`);
  if (src.answer) lines.push(clip(src.answer, NEXT.contextMax));
  if (src.others?.length) lines.push('', `原结果里的其他建议（用户这次没选，不用做）：${src.others.join('；')}`);
  if (src.kind === 'task') lines.push('', '需要看原事项的过程：用 list_closed_tasks 找到它（也可以在事项聊天里让用户点卡片看）。');
  return lines.join('\n');
}

/** 按钮能不能点：建议必须还在、没过期 */
export function nextCanAct(n: { act: string; goal?: string } | undefined, ts: number, now = Date.now()): string | undefined {
  if (!n) return '按钮不存在';
  if (n.act !== 'open' && n.act !== 'skip') return '按钮不存在';
  if (now - ts > NEXT.ttlMs) return '按钮已过期（超过 7 天），要做的话直接跟秘书说';
  if (n.act === 'open' && !String(n.goal ?? '').trim()) return '这条建议是空的';
  return undefined;
}
