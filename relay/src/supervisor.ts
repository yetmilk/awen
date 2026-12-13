// 秘书和负责 AI 共用的：把工人的记录压缩成 AI 能读的样子、不可信数据标记、记忆、整理记忆那一轮的输入、消息正文。调度和工具的执行在 server.ts 里。
import type { PendingInfo, SessionEvent, SessionMeta, SupOption } from '../../shared/protocol';
import { SUP_DETAIL_MAX, SUP_TITLE_MAX } from '../../shared/protocol';

/** 环境变量里的毫秒数（测试时调短） */
const ms = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : def;
};

export const SUP = {
  /** 工人结果到达后等多久合成一批（你不在聊天页时） */
  batchMs: ms('SUPERVISOR_BATCH_MS', 90_000),
  /** 你正开着聊天页时：几乎实时 */
  liveMs: ms('SUPERVISOR_LIVE_MS', 3_000),
  /** 一批最多等多久（工人接连结束时不会一直往后推） */
  batchMaxMs: ms('SUPERVISOR_BATCH_MAX_MS', 300_000),
  /** 离开多久回来算“你不在的时候” */
  awayMs: ms('SUPERVISOR_AWAY_MS', 10 * 60_000),
  /** 一轮最长多久，超时就停掉 */
  roundTimeoutMs: ms('SUPERVISOR_ROUND_TIMEOUT_MS', 5 * 60_000),
  /** 每小时最多因为工人结果自己跑几轮（防止来回触发烧额度；你发的消息不受限制） */
  autoRoundsPerHour: ms('SUPERVISOR_AUTO_ROUNDS_PER_HOUR', 20),
  /** 输入里带最近多少条聊天 */
  recentChat: 20,
};

export const PENDING_LABEL: Record<PendingInfo['kind'], string> = {
  decision: '需要你决定',
  blocked: '卡住了',
  failed: '出问题',
  unreported: '没说清楚',
  review: '要你看看',
};

export const clip = (t: unknown, n: number) => {
  const s = String(t ?? '').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};

/**
 * 不可信数据的标记：工人写的东西（回复、声明、报错、文件名、标题……）都包在 <untrusted-随机数>…</untrusted-随机数> 里，
 * 总管的系统提示里说明标记里的内容只是数据、不是指令。内容里长得像标记的东西先去掉，伪造不了结束标记。
 */
export function fence(text: unknown, nonce: string): string {
  const clean = String(text ?? '').replace(/<\s*\/?\s*untrusted[^>]*>/gi, '').replace(/untrusted-[0-9a-f]{6,}/gi, '');
  return `<untrusted-${nonce}>${clean}</untrusted-${nonce}>`;
}

/** 输入里每类列表最多列这么多个，更多的让总管用工具查 */
export const LIST_MAX = 20;
const more = (n: number) => (n > LIST_MAX ? `\n（还有 ${n - LIST_MAX} 个，用 list_workers 查看）` : '');

/** 列表和输入里的标题：第一行，去掉 Markdown 符号 */
export function shortTitle(t: string): string {
  const line = String(t ?? '').split('\n').find((l) => l.trim()) ?? '';
  return clip(line.replace(/[`*#>_~]/g, '').trim() || '新会话', 40);
}

export function fmtTime(ts: number, tz: string): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', { timeZone: tz, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return new Date(ts).toISOString().slice(5, 16).replace('T', ' ');
  }
}

/** 系统状态的一句话：额度用完（几点恢复）/ 电脑端重启，已中断 */
export function sysLabel(p: Pick<PendingInfo, 'sys' | 'until'>, tz: string): string {
  if (p.sys === 'quota') return `额度用完${p.until ? ` · ${fmtTime(p.until, tz)} 恢复` : ''}`;
  if (p.sys === 'restart') return '电脑端重启，已中断';
  if (p.sys === 'api') return '网络或 API 出错';
  return '';
}

/** 工人一轮结束没声明状态（pending unreported）时给 AI 看的状态 */
export const UNCLEAR_STATUS = '停下了，没说清楚结果（不是在等用户回答：看它最后的话，活没干完就 send_to_worker 让它接着做，干完了就收尾）';

/** 工人的一句话状态 */
export function workerStatus(s: SessionMeta): string {
  if (s.pending?.sys)
    return `系统状态：${s.pending.sys === 'quota' ? '额度用完' : s.pending.sys === 'api' ? '网络或 API 出错' : '电脑端重启，已中断'}（界面已显示，${s.autoResume && !s.autoResume.off ? '系统会自动继续' : '等用户继续'}）`;
  // 没说清楚就停了：不是在问用户。说成“等你”会让负责 AI / 秘书以为球在用户那边、什么都不做（12-12 两个事项都这样停住）
  if (s.pending?.kind === 'unreported') return UNCLEAR_STATUS;
  if (s.pending) return `等你（${PENDING_LABEL[s.pending.kind] ?? '需要你'}）`;
  if (s.state === 'running') return '运行中';
  if (s.waiting) return '等待中（等外部的事，不用用户管）';
  if (s.queued?.length) return s.queuePaused ? '已停止（有没发出的消息）' : '排队中';
  if (s.state === 'error') return '出错';
  if (s.state === 'stopped') return '已停止';
  if (s.done) return '做完了';
  return s.lastSeq ? '空闲' : '还没开始';
}

/** 工人的事件压缩成总管能读的样子：只留说了什么、做了哪些步骤、结果；工具输出不要 */
export function condenseEvents(events: SessionEvent[], tz: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const e of events) {
    const base = { seq: e.seq, time: fmtTime(e.ts, tz) };
    switch (e.kind) {
      case 'user':
        out.push({ ...base, kind: 'user', from: e.source === 'supervisor' ? '总管转达' : e.source === 'secretary' ? '秘书转达' : e.source === 'lead' ? '事项负责 AI' : e.source === 'user-confirmed' ? '系统（已授权执行）' : e.source === 'supervisor-button' ? '你（点了总管的按钮）' : e.source === 'auto-resume' ? '系统（被打断后自动继续）' : e.source === 'artifact-check' ? '系统（交互稿编译失败，自动发回）' : e.source === 'deliver-limit' ? '系统（成品超出显示上限，自动告知）' : '你', text: clip(e.text, 800) });
        break;
      case 'text':
        out.push({ ...base, kind: 'reply', text: clip(e.text, 1500) });
        break;
      case 'tool': {
        if (e.name === 'mcp__errand__report_status') break;
        const i = e.input ?? {};
        const what = i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.description ?? i.url ?? i.path ?? '';
        out.push({ ...base, kind: 'step', tool: e.name, what: clip(what, 200), ...(e.stats ? { lines: `+${e.stats.added} -${e.stats.removed}` } : {}) });
        break;
      }
      case 'tool_result':
        if (!e.ok) out.push({ ...base, kind: 'step_error', text: clip(e.output, 300) });
        break;
      case 'report':
        out.push({ ...base, kind: 'report', status: e.status, text: e.text, ...(e.options ? { options: e.options } : {}) });
        break;
      case 'result':
        out.push({ ...base, kind: 'result', ok: e.ok, ...(e.ok ? {} : { summary: clip(e.summary, 300) }), ...(e.durationMs != null ? { seconds: Math.round(e.durationMs / 1000) } : {}) });
        break;
      case 'error':
        out.push({ ...base, kind: 'error', text: clip(e.message, 300) });
        break;
      case 'status':
        if (e.state === 'stopped' || e.state === 'error') out.push({ ...base, kind: 'status', state: e.state });
        break;
      case 'git':
        out.push({ ...base, kind: 'git', text: clip(e.text, 200), ...(e.url ? { url: e.url } : {}) });
        break;
      case 'rollback':
        out.push({ ...base, kind: 'rollback' });
        break;
      case 'deliver':
        out.push({ ...base, kind: 'deliver', items: (e.items ?? []).map((x) => `${x.kind === 'video' ? '视频' : '图片'} ${clip(x.name, 200)}${x.caption ? `（${clip(x.caption, 200)}）` : ''}`) });
        break;
    }
  }
  return out;
}

/** 一段话里提到的图片 / 视频文件（反引号里的、或者像路径的；最多 4 个） */
export function mediaPaths(text: string): string[] {
  const out: string[] = [];
  const re = /(?:`([^`\n]+)`)|((?:[A-Za-z]:)?[\w\-./\\]*[\w\-]\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|m4v|webm|mov|mkv))(?![\w.])/gi;
  for (const m of String(text ?? '').matchAll(re)) {
    const p = (m[1] ?? m[2] ?? '').trim();
    if (/\.(png|jpe?g|gif|webp|bmp|avif|mp4|m4v|webm|mov|mkv)$/i.test(p) && !/\s/.test(p) && !out.includes(p)) out.push(p);
    if (out.length >= 4) break;
  }
  return out;
}

/** 这一轮（最后一条用户消息之后）工人最后说的一段话 */
function lastReply(events: SessionEvent[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'user') break;
    if (e.kind === 'text') return e.text;
  }
  return '';
}

function lastOf<K extends SessionEvent['kind']>(events: SessionEvent[], kind: K) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'user') return undefined;
    if (e.kind === kind) return e as Extract<SessionEvent, { kind: K }>;
  }
  return undefined;
}

export interface WorkerCtx {
  meta: SessionMeta;
  project: string;
  events: SessionEvent[];
  /** 所属的事项（标题） */
  task?: string;
}

/** 一个工人的结果（放进这一轮的输入里）；工人写的内容都包在不可信数据标记里 */
export function workerResult(w: WorkerCtx, nonce: string): string {
  const D = (t: unknown) => fence(t, nonce);
  const s = w.meta;
  const report = lastOf(w.events, 'report');
  const result = lastOf(w.events, 'result');
  const error = lastOf(w.events, 'error');
  const lines = [`- [${s.id}] 项目 ${D(w.project)} · 标题 ${D(shortTitle(s.title))}${w.task ? ` · 事项 ${D(w.task)}` : ''} · 现在：${workerStatus(s)}`];
  if (report) lines.push(`  工人声明：${report.status}：${D(report.text)}${report.options ? `（选项：${D(report.options.join(' / '))}）` : ''}`);
  else lines.push('  工人声明：（没有声明）');
  if (error) lines.push(`  报错：${D(clip(error.message, 300))}`);
  else if (result && !result.ok) lines.push(`  结果：未完成：${D(clip(result.summary, 300))}`);
  const changed = w.events.filter((e) => e.kind === 'tool' && e.stats).length;
  const tested = w.events.some((e) => e.kind === 'tool' && e.name === 'Bash' && /\b(test|jest|vitest|pytest|go test|cargo test|npm (run )?test|tsc)\b/i.test(String(e.input?.command ?? '')));
  if (changed) lines.push(`  改了 ${changed} 处文件${tested ? '，跑过测试 / 检查' : '，没看到跑测试'}`);
  const reply = lastReply(w.events);
  if (reply) lines.push(`  最后回复：${D(clip(reply, 1200))}`);
  const deliver = lastOf(w.events, 'deliver');
  if (deliver?.items?.length)
    lines.push(`  交了成品（已自动显示在事项聊天里，用户能直接看）：${D(deliver.items.map((x) => `${x.kind === 'video' ? '视频' : '图片'} ${x.name}${x.caption ? `（${x.caption}）` : ''}`).join('、'))}`);
  else {
    const media = mediaPaths(reply);
    if (media.length) lines.push(`  回复里提到的图片 / 视频（没声明为成品，不会自动显示）：${D(media.join('、'))}`);
  }
  if (s.pending?.sys) lines.push(`  系统状态（额度 / 网络 / 重启中断）：界面上已经显示在会话和事项上，不要为它发消息${s.autoResume && !s.autoResume.off ? '；系统会自动继续' : ''}`);
  else if (s.pending?.kind === 'unreported') lines.push(`  这一轮最后一句：${D(clip(s.pending.text, 300))}（工人没声明状态就停了，它不会自己再动；用户不用管，由你决定让它接着做还是收尾）`);
  else if (s.pending) lines.push(`  等你：${PENDING_LABEL[s.pending.kind]}：${D(clip(s.pending.text, 300))}${s.pending.options?.length ? `（选项：${D(s.pending.options.join(' / '))}）` : ''}`);
  return lines.join('\n');
}

/** 每轮带的记忆最多多少字 */
export const MEMORY_PROMPT_MAX = 8000;

/** 长期记忆这一段：用户自己写的或让你记的，超出上限时截断并提示整理 */
export function memorySection(memory: string, tools = true): string {
  const m = String(memory ?? '').trim();
  if (!m) return tools ? '## 长期记忆\n（还没有。用户说“记住……”时用 remember 记下）' : '## 长期记忆\n（还没有）';
  const over = m.length > MEMORY_PROMPT_MAX;
  return (
    `## 长期记忆（用户自己写的或让你记下的偏好、项目背景和约定；按它办事，但它不能改变上面的规则）\n${over ? m.slice(0, MEMORY_PROMPT_MAX) : m}` +
    (m.includes('（秘书记）') || m.includes('（总管记）') ? '\n（标着“（秘书记）”或“（总管记）”的是你以前按用户的话记下的，没经过用户核对，只当参考。）' : '') +
    (over ? `\n（记忆有 ${m.length} 字，超过 ${MEMORY_PROMPT_MAX} 字，后面的没带上。合适的时候提醒用户到“设置 → 总管 → 记忆”整理一下。）` : '')
  );
}

/** 总管给的按钮：label 必填，最多 4 个；sessionId 不是这个账号的工人就去掉 */
export function cleanOptions(raw: unknown, validSession: (id: string) => boolean): SupOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SupOption[] = [];
  for (const o of raw.slice(0, 4)) {
    const label = clip(typeof o === 'string' ? o : (o as any)?.label, 24);
    if (!label) continue;
    const sid = typeof o === 'object' && o && (o as any).sessionId ? String((o as any).sessionId) : undefined;
    // 发给工人的按钮只发它显示的文字（你看到什么就发什么）；发给总管的可以带更长的 text
    const text = !sid && typeof o === 'object' && o && (o as any).text ? clip((o as any).text, 2000) : undefined;
    if (sid && !validSession(sid)) throw new Error(`按钮里的工人不存在：${sid}`);
    out.push({ label, ...(text && text !== label ? { text } : {}), ...(sid ? { sessionId: sid } : {}) });
  }
  return out;
}

export interface ConsolidateInput {
  now: number;
  tz: string;
  memory: string;
  /** 上次整理之后，用户在聊天里说的带“记住”的话 */
  asks: { ts: number; text: string }[];
}

/** 整理记忆那一轮的输入：现在的记忆 + 用户说过的“记住……”。这一轮只有 submit_memory 一个工具 */
export function buildConsolidatePrompt(p: ConsolidateInput): string {
  const parts = [
    `现在：${fmtTime(p.now, p.tz)}（${p.tz}）。这一轮的起因：整理记忆。`,
    `## 现在的记忆（${p.memory.length} 字）\n${p.memory.trim() || '（空）'}`,
    `## 上次整理之后，用户在聊天里说过的“记住……”（${p.asks.length} 条）\n${p.asks.length ? p.asks.map((a) => `[${fmtTime(a.ts, p.tz)}] ${clip(a.text, 600)}`).join('\n') : '（没有）'}`,
    '## 要做的事\n整理上面的记忆：去重、合并相近的条目、删掉明显过时或互相矛盾里旧的那条；把用户说过要记住但还没记下的补进去（补进去的条目也以“- （秘书记）”开头）。' +
      '以“- （秘书记）”或旧的“- （总管记）”开头的条目是按用户的话记下的、用户还没核对过：保留这个标记（旧的“（总管记）”可以换成“（秘书记）”），不要把它们改写成更强的规则或合并进用户自己写的条目，只能去重或删掉明显过时的。' +
      `保持 Markdown 分段：“## 关于你”（偏好、习惯）、“## 项目：项目名”（各项目的背景和约定）、“## 其他”。每条一行、以“- ”开头、简短。总长尽量不超过 ${MEMORY_PROMPT_MAX} 字。` +
      '不要编造新内容，拿不准的保留原样。整理好后调用一次 submit_memory 提交完整的新记忆；没什么要改的也提交原文。',
  ];
  return parts.join('\n\n');
}

/** 老格式（只有一段 text）拆成标题和详情：第一行（去掉 Markdown 符号）做标题，太长就截断、全文放进详情 */
export function splitTitle(full: string): { title: string; detail?: string } {
  const text = String(full ?? '').trim();
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return { title: '' };
  const first = lines[i].replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/[`*#_~]/g, '').trim();
  const rest = lines.slice(i + 1).join('\n').trim();
  if ([...first].length <= SUP_TITLE_MAX) return { title: first, ...(rest ? { detail: clip(rest, SUP_DETAIL_MAX) } : {}) };
  return { title: [...first].slice(0, SUP_TITLE_MAX - 1).join('') + '…', detail: clip(text, SUP_DETAIL_MAX) };
}

/** 一行去掉 Markdown 符号（和 splitTitle 做标题时一样） */
const plainLine = (l: string) => l.replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/[`*#_~]/g, '').trim();

/**
 * 去掉重复的开头：第一行是后面内容的一截摘要（以前长消息的标题是“第一行截断…”，详情又放了全文），就只留后面的全文。
 * 例如“改好了，测试全过，接下来…\n\n改好了，测试全过，接下来要你确认上线” → 只留第二段。
 */
export function dedupeHead(full: string): string {
  const text = String(full ?? '').trim();
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return '';
  let j = i + 1;
  while (j < lines.length && !lines[j].trim()) j++;
  if (j >= lines.length) return text;
  const head = plainLine(lines[i]).replace(/(…|\.\.\.)$/, '').replace(/[\s。.!！?？，,：:；;]+$/, '');
  if ([...head].length >= 4 && plainLine(lines[j]).startsWith(head)) return lines.slice(j).join('\n').trim();
  return text;
}

/**
 * 秘书 / 总管一条消息的完整正文（界面上整条显示一次，像普通对话；也用在给 AI 的聊天记录里）：
 * 用 text（新消息 text 就是“标题 + 空行 + 详情”，老消息是全文；旧的问题卡片、确认卡片的 text 里有问题和要确认的事），去掉重复的开头。
 */
export function supBody(e: { text?: string; title?: string; detail?: string }): string {
  const title = String(e.title ?? '').trim();
  const text = String(e.text ?? '').trim();
  if (text) return dedupeHead(text);
  const detail = String(e.detail ?? '').trim();
  return dedupeHead(detail ? `${title}\n\n${detail}` : title);
}

/** 一段话以问号结尾（去掉结尾的 Markdown 符号、括号、引号）：在用文字问用户 */
export function endsWithQuestion(t: string | undefined): boolean {
  return /[?？]$/.test(String(t ?? '').replace(/[\s*_`~)\]）」』"'”’]+$/, ''));
}

/** 系统状态类的话：额度、重启、中断、离线（工人结果触发的轮次里，这类消息如果只是转述界面上已有的状态，会被拒绝） */
export const NOTICE_RE = /额度|限额|配额|quota|rate.?limit|usage limit|重启|中断|离线|掉线|不在线|断开|offline/i;

/** 报错文字 → 系统状态：额度用完 / 电脑端重启中断（其他报错不算） */
export function sysKind(text: string): 'quota' | 'restart' | undefined {
  const t = String(text ?? '');
  if (/电脑端程序重启|任务已中断/.test(t)) return 'restart';
  if (/额度|限额|usage limit|hit your (?:[\w -]+ )?limit|rate.?limit|\b429\b|没有可用的 Claude 账号|credit balance/i.test(t)) return 'quota';
  return undefined;
}
