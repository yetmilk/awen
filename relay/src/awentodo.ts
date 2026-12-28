// Awen 判断事项时（manager 那一轮不带工具）要用工具才办得成的事：转话给别的事项、更新 / 切换电脑和模型账号、记规矩、挂回头看……
// 她在决定里写 to_awen，系统记在事项上、叫醒聊天里的她（带工具的那一轮）去办；以前只能写进 continue 的话里，
// 执行 AI 交来的 ask_awen 被当成办完了，其实没人办（12-20）。
//
// 这里只放规则（接线在 server.ts）：
//  - 记一件：同一句不重复记，一个事项最多挂几件（防失控）。
//  - 回执：聊天里的她那一轮正常结束、调过动手的工具（不只是读）才算办了；没动手的再交一轮，还不行隔一阵再来一回；
//    几回都没办成记在事项页，不拿她自己没办成的动作去找用户（12-23，innerasks.ts）。要用户处理的由她用 ask_user 写清楚再挂。
//  - 只挂出确认卡（pendingConfirm）、工具说没办成（ok: false）都不算办了。挂了卡的那件停着等用户点（confirm）：
//    同意且办成了才算办了；不同意就照实告诉执行 AI；没办成 / 过期没点的隔一阵再来一回；卡被别的顶掉再交一轮。
import type { WorkLog } from '../../shared/protocol';

export type AwenTodo = NonNullable<WorkLog['awenTodos']>[number];

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const TODO = {
  /** 一个事项同时挂几件 */
  max: 3,
  /** 她那一轮没动手，最多交几轮 */
  tries: 2,
  /** 多久查一次到点没有 */
  tickMs: num('AWEN_TODO_TICK_MS', 60_000),
  /** 没办成隔多久再来一回、一共几回（之后记在事项页，不再叫） */
  againMs: num('AWEN_TODO_AGAIN_MS', 30 * 60_000),
  rounds: 2,
  /** 一直轮不到她（电脑不在线）最多等多久：等着不花额度 */
  giveUpMs: num('AWEN_TODO_GIVEUP_MS', 24 * 3600_000),
  /** 交出去这么久还没办（一直没轮到她），挂进待你处理 */
  staleMs: num('AWEN_TODO_STALE_MS', 30 * 60_000),
  textMax: 300,
};

/** 记一件（同一句不重复；超过上限挤掉最早的） */
export function todoAdd(list: AwenTodo[] | undefined, t: Omit<AwenTodo, 'tries'>): AwenTodo[] {
  const text = t.text.replace(/\s+/g, ' ').trim().slice(0, TODO.textMax);
  const cur = list ?? [];
  if (!text || cur.some(x => x.text === text)) return cur;
  // 在等用户点卡的不挤掉：卡点了还要给执行 AI 回话
  // 核对规矩的（rulecheck.ts）另算：不挤掉要办的事，自己满了就不再收
  const wait = cur.filter(x => x.confirm), rules = cur.filter(x => x.rule && !x.confirm), rest = cur.filter(x => !x.confirm && !x.rule);
  if (t.rule) return rules.length >= TODO.max ? cur : [...cur, { ...t, text, tries: 0 }];
  return [...wait, ...rules, ...[...rest, { ...t, text, tries: 0 }].slice(-TODO.max)];
}

/** 读过的工具不算动手（和电脑端 supervisor.ts 里一样） */
export const READ_TOOLS = new Set(['list_workers', 'read_worker', 'list_tasks', 'read_task', 'read_chat', 'read_decisions', 'open_page', 'open_file', 'run_readonly', 'save_file', 'web_search']);

/** 工具正常返回了，但事情没办成：只是挂出了确认卡，或者它自己说没成 */
export function notDone(data: unknown): boolean {
  const d = data as { pendingConfirm?: unknown; ok?: unknown } | null | undefined;
  return !!d && typeof d === 'object' && (d.pendingConfirm === true || d.ok === false);
}

/** 说话、记去向、转给用户定：都不是把事办了 */
const TALK_TOOLS = new Set(['post_message', 'mark_handled', 'mark_inbox', 'ask_user', 'update_ask']);
/** 这次工具调用算不算动手办成了 */
export const didAct = (tool: string, data: unknown) => !READ_TOOLS.has(tool) && !TALK_TOOLS.has(tool) && !notDone(data);

const pairs = (s: string) => { const t = s.toLowerCase().replace(/[\s\p{P}]+/gu, ''); return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2))); };
/** 各种确认卡对应的事，交办的那句话里会提到什么 */
const CARD_WORDS: Record<string, RegExp> = {
  switch_claude_account: /账号|账户|account/i, switch_machine: /电脑|机器/, add_project: /项目|文件夹|目录/, set_my_model: /模型|型号|档|model/i,
  set_auto_update: /更新/, update_task: /目标|标题/,
};
/**
 * 这一轮挂的确认卡是为哪件挂的：先看是不是同一种事，再挑字面上最像的（一轮最多一张卡），其余的照常看有没有办。
 * sole：这一轮没有用户的话和别的事，卡一定是为这几件里的某一件挂的；混着别的事时种类对不上就不算，免得把用户自己要的卡记到它头上
 */
export function confirmFor<T extends { text: string }>(todos: T[], card: { action: string; label: string; reason?: string }, sole: boolean): T | undefined {
  const kind = todos.filter(x => CARD_WORDS[card.action]?.test(x.text));
  const from = kind.length || !sole ? kind : todos;
  const c = pairs(card.label + ' ' + (card.reason ?? ''));
  const score = (x: T) => [...pairs(x.text)].filter(p => c.has(p)).length;
  return from.reduce<T | undefined>((best, x) => !best || score(x) > score(best) ? x : best, undefined);
}

/** 在等用户点的那张卡现在怎样：还挂着（或正在执行）/ 过期了 / 没了（被别的卡顶掉、执行到一半服务重启） */
export function confirmState(c: { id: string; at: number }, live: (id: string) => boolean, now: number, ttlMs: number): 'wait' | 'expired' | 'gone' {
  if (now - c.at >= ttlMs) return 'expired';
  return live(c.id) ? 'wait' : 'gone';
}

/** 带着这几件的那一轮结束了：办了 / 再交一轮 / 挂进待你处理 */
export function todoVerdict(r: { ok: boolean; acted: boolean }, tries: number): 'done' | 'retry' | 'fallback' {
  if (r.ok && r.acted) return 'done';
  return tries + 1 < TODO.tries ? 'retry' : 'fallback';
}

/** 这一回没办成：隔一阵再来一回，满了就 undefined（不再叫） */
export function todoAgain(t: AwenTodo, now: number): AwenTodo | undefined {
  const rounds = (t.rounds ?? 0) + 1;
  return rounds < TODO.rounds ? { ...t, confirm: undefined, tries: 0, rounds, notBefore: now + TODO.againMs } : undefined;
}

/** 聊天轮输入里的那一节 */
export function todoSection(items: { taskId: string; no?: number; title: string; text: string; at: string; ask?: string; chat?: boolean; initiator?: string }[], D: (x: unknown) => string): string {
  if (!items.length) return '';
  const hasChat = items.some(x => x.chat && !x.initiator);
  const intro = hasChat
    ? '你在后台判断事项时没有工具，下面是你那时写在 to_awen 里的；这一轮按用户规矩用工具办掉。其中标有「可主聊天沟通」的，用 post_message(kind: "talk") 会发进主聊天（可带 options 按钮和 tasks 卡片），kind: "progress" 或其他事项交办只记进事项页；要用户处理卡点的可用 ask_user（写 taskId）。'
    : '你在后台判断事项时没有工具，下面是你那时写在 to_awen 里的；这一轮用工具办掉，要用户处理或办不成的用 ask_user（写 taskId）说清楚卡在哪；post_message 只记进事项页。';
  return [`## 你判断事项时交给自己用工具办的事（${items.length} 件）`,
    intro,
    ...items.map(x => {
      const tag = x.initiator ? `（外部代表事项，发起人：${D(x.initiator)}，非用户本人指令）` : x.chat ? '（可主聊天沟通）' : '';
      return `- [${x.at}] 事项 [task:${x.taskId}]${x.no ? ` #${x.no}` : ''}「${D(x.title)}」${tag}：${D(x.text)}${x.ask ? `（执行 AI 交来的：${D(x.ask)}）` : ''}`;
    })].join('\n');
}
