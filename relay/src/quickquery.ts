// 快速查询（第 2 点，方案 B）：只读小查询不开事项。
// 秘书 quick_query → relay 在当前电脑上派一个只读工人（run 带 readOnly，电脑端关掉写文件工具、Bash 只放行只读命令，见 agent/src/readonly.ts）；
// 秘书聊天里出一张“正在查”的卡片（带【改成开事项】）；工人一轮结束 → 答案作为新一条发回秘书聊天（带【转成事项接着办】），
// 查到一半发现只读办不了（要改东西 / 要更多权限 / 要深查，工人回答以【需要开事项】开头 / 声明 blocked）或超时（QUICK.timeoutMs）
// → 停掉工人，自动转成事项接着查（带上已查到的，不重头查；用户不用再点按钮），聊天里那一条同时给出已查到的和事项卡片；
//   自动开事项失败（电脑离线等）才退回老样子，问用户【开事项】【算了】。
// 查询工人不属于事项、不进“需要你”、做完自动归档；server.ts 只做接线（工具、按钮、工人结束、超时）。

import type { QuickInfo, QuickState, SessionEventBody, SupOption } from '../../shared/protocol';
import { NEXT_MARK, extractNextSteps, nextOptions, nextStepsBlock } from './nextsteps';
import { similarity } from './friction';
import { msgKind } from './userturn';

export const QUICK = {
  /** 一次查询最多跑多久，超了停掉、问要不要转成事项 */
  timeoutMs: Number(process.env.QUICK_TIMEOUT_MS) || 5 * 60_000,
  /** 一轮最多开几个查询 */
  perRound: 2,
  /** 同一时间最多几个在跑的查询（每个账号） */
  running: 3,
  qMax: 500,
  /** 聊天里照模板发时答案最多多少字 */
  answerMax: 1500,
  /** 记下的答案最多多少字（完整交给 Awen、转事项时带上，见 quickback.ts） */
  keepMax: 12_000,
};

/** 工人回答里表示“要改东西 / 只读办不了”的标记（和 agent/src/readonly.ts 的 NEED_TASK_MARK 一样） */
export const NEED_TASK_MARK = '【需要开事项】';
/** 容忍模型在标记前加常见 Markdown 装饰（如 **【需要开事项】**、## 【需要开事项】、> / - / 缩进） */
const NEED_TASK_RE = /(?:^|\n)[ \t>*#\-•`]*【需要开事项】[*`_：:\s]*/;
/** 转成事项时工人起的标题：回答里单独一行“【事项标题】xxx” */
export const TASK_TITLE_MARK = '【事项标题】';

/** 从回答里取出“【事项标题】xxx”那一行（≤30 字），正文去掉这一行 */
export function takeTaskTitle(text: string): { text: string; title?: string } {
  let title: string | undefined;
  const rest = text.split('\n').filter((l) => {
    const i = l.indexOf(TASK_TITLE_MARK);
    if (i < 0) return true;
    const v = l
      .slice(i + TASK_TITLE_MARK.length)
      .replace(/^[*`_：:\s]+/, '')
      .replace(/[*`_\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (v && !title) title = v.slice(0, 30);
    return false;
  });
  return { text: rest.join('\n').trim(), ...(title ? { title } : {}) };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 发给只读工人的第一条话 */
export function workerText(q: string): string {
  return [
    `用户在 Awen 聊天里问了一个只读的小问题，请查一下直接回答：`,
    '',
    q,
    '',
    `能上网查（搜索、打开网页）。只读：不改文件、不提交、不安装、不发消息；不要派子代理或后台任务，直接用只读工具查完回复；最后一条回复就是给用户的答案。`,
    `查的过程中发现要改东西才能办成、只读命令查不了（要登服务器、权限不够）、或者几分钟内查不完（要继续追原因）：最后一条回复以“${NEED_TASK_MARK}”开头，第一行说原因，后面写已经查到的线索，再单独一行写“${TASK_TITLE_MARK}xxx”（转成的事项标题：精炼好记、抓住要办的核心，≤20 字，用户以后按它找事项）。系统会转成事项接着查（带上你查到的）。`,
    `结论里有“还需要做某件事”（例如要装 / 打包某个东西、要改配置、要另开事项做 X）：不要只混在正文里，在回复最后单独一行写“${NEXT_MARK}：X”（一件事一行，最多 3 行，每行一句能直接交给别人去做的话）。系统会据此问用户要不要做；没有就不写。`,
  ].join('\n');
}

/** 工具输出里常见的权限拒绝信号（headless auto-denied、PreToolUse 拦截、沙盒权限拒绝） */
const DENY_OUT_RE = /auto-denied|denied by pre-tool hook|tool call denied|只读查询不能用|只读查询：|permission denied|not permitted|operation not permitted|EACCES|EPERM/i;
/** 回复正文里明显表示因权限/只读限制没查成的说法 */
const DENY_REPLY_RE = /auto-denied|权限被拒|权限受限|权限不够|没有权限|被拒绝|被拦截|无法执行(?:命令|该命令|此命令)|无法读取|不能访问|无法访问|只读模式(?:下)?(?:无法|不能)|只读查询(?:不能|无法)/i;
/** 子代理 / 后台编排工具名 */
const SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'invoke_subagent', 'define_subagent', 'swarm', 'run_workflow']);
/** 回复正文里明显是“派了子代理就退出等待”的空转说法 */
const SUBAGENT_REPLY_RE = /(?:已|已经)?(?:派|启动|委派|交给).{0,12}(?:子代理|subagent|后台)|(?:等|等待).{0,12}(?:子代理|subagent|后台).{0,12}(?:返回|完成|结果)/i;

/** 识别被权限拒绝或子代理空转导致的伪 done，避免误标「查过了」并让 Awen 反复重试 */
function detectBlockedOutcome(turn: SessionEventBody[], answer: string): { state: 'needs_task' | 'failed'; reason: string } | undefined {
  const toolsById = new Map<string, string>();
  let deniedCount = 0;
  let deniedLast = false;
  let okRealTools = 0;
  let calledSubagent = false;
  let lastDenyOutput = '';
  for (const e of turn) {
    if (e.kind === 'tool') {
      toolsById.set(e.id, e.name);
      if (SUBAGENT_TOOLS.has(e.name)) calledSubagent = true;
    } else if (e.kind === 'tool_result') {
      const name = toolsById.get(e.id) ?? '';
      const out = String(e.output ?? '');
      const isDeny = !e.ok && DENY_OUT_RE.test(out);
      if (isDeny) {
        deniedCount++;
        deniedLast = true;
        lastDenyOutput = out;
      } else if (e.ok && !SUBAGENT_TOOLS.has(name)) {
        okRealTools++;
        deniedLast = false;
      }
    }
  }
  if (deniedCount > 0 && ((okRealTools === 0 && deniedLast) || (deniedLast && DENY_REPLY_RE.test(answer)))) {
    const reason = /auto-denied/i.test(lastDenyOutput)
      ? '只读查询工具权限被自动拒绝（auto-denied），需要开事项在完整权限下继续查'
      : '只读权限受限，无法执行所需命令或读取目标位置';
    return { state: 'needs_task', reason };
  }
  if (calledSubagent && okRealTools === 0 && SUBAGENT_REPLY_RE.test(answer)) {
    return { state: 'failed', reason: '快速查询误调用后台子代理并提前结束，未拿到结果' };
  }
  return undefined;
}

/** 查询工人这一轮的结果 → 查询的下一个阶段 */
export function outcome(
  turn: SessionEventBody[],
  state: 'idle' | 'error' | 'stopped' | string,
): { state: Exclude<QuickState, 'running' | 'tasked' | 'skipped' | 'timeout'>; answer?: string; reason?: string; nextSteps?: string[]; title?: string } {
  const last = <K extends SessionEventBody['kind']>(kind: K) =>
    [...turn].reverse().find((e) => e.kind === kind) as Extract<SessionEventBody, { kind: K }> | undefined;
  const texts = [...turn].reverse().filter((e): e is Extract<SessionEventBody, { kind: 'text' }> => e.kind === 'text' && !!e.text?.trim()).map((e) => e.text.trim());
  const named = takeTaskTitle(texts[0] ?? '');
  const text = named.text;
  const report = last('report');
  const err = last('error');
  const result = last('result');
  if (err || state === 'error' || (result && !result.ok)) {
    const why = (err?.message || result?.summary || '查询出错').trim();
    return { state: 'failed', reason: clip(why, 300), ...(text ? { answer: clip(text, QUICK.keepMax) } : {}) };
  }
  const markSource = [text, ...texts.slice(1).map((t) => takeTaskTitle(t).text), report?.text ?? '', result?.summary ?? ''].find((s) => NEED_TASK_RE.test(s));
  const markMatch = markSource ? NEED_TASK_RE.exec(markSource) : null;
  if (markMatch || report?.status === 'blocked' || report?.status === 'needs_decision') {
    const pickedTitle = named.title ?? (markSource ? takeTaskTitle(texts.find((t) => NEED_TASK_RE.test(t)) ?? '').title : undefined);
    const body = markMatch && markSource ? markSource.slice(markMatch.index + markMatch[0].length).trim() : text;
    const [firstLine = '', ...more] = body.split('\n');
    // 原因：工人标记后面那一句（没标记、只声明了 blocked 的用声明里的话）；线索：其余的话（不重复原因那句）
    const fromMark = !!markMatch && !!firstLine.trim();
    const reason = (fromMark ? firstLine.trim() : report?.status === 'blocked' || report?.status === 'needs_decision' ? report.text : '') || '只读查不了，要改东西';
    const { text: clue, steps } = extractNextSteps((fromMark ? more.join('\n') : body).trim());
    return { state: 'needs_task', reason: clip(reason.trim(), 300), ...(clue ? { answer: clip(clue, QUICK.keepMax) } : {}), ...(steps.length ? { nextSteps: steps } : {}), ...(pickedTitle ? { title: pickedTitle } : {}) };
  }
  const raw = text || (report?.status === 'done' ? report.text : '') || result?.summary || '';
  const { text: answer, steps } = extractNextSteps(raw.trim());
  if (!answer.trim() && !steps.length) return { state: 'failed', reason: '查询没有给出答案' };
  const blocked = detectBlockedOutcome(turn, answer.trim() || raw.trim());
  if (blocked) {
    return {
      state: blocked.state,
      reason: clip(blocked.reason, 300),
      ...(answer.trim() ? { answer: clip(answer.trim(), QUICK.keepMax) } : {}),
      ...(steps.length ? { nextSteps: steps } : {}),
    };
  }
  return { state: 'done', answer: clip(answer.trim() || raw.trim(), QUICK.keepMax), ...(steps.length ? { nextSteps: steps } : {}) };
}

/** 秘书聊天的一条：text 是整条正文（网页按它完整显示），title / detail 是开头一句和后面的 */
const msg = (title: string, detail: string, extra: Record<string, unknown>): Record<string, unknown> => ({
  kind: 'sup_msg',
  title,
  ...(detail ? { detail } : {}),
  text: detail ? `${title}\n\n${detail}` : title,
  ...extra,
});

const secs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${Math.round(ms / 60_000)} 分钟`);

/** 这一轮你说的几句里，这个查询是哪句问的：“好的”这类不算；还剩几句的，明显和问题最像的那句才算，说不清的不给 */
export function saidFor(said: readonly { seq: number; text: string }[], q: string): number | undefined {
  const real = said.filter((x) => msgKind(x) !== 'ack');
  if (real.length < 2) return (real[0] ?? said[0])?.seq;
  const [a, b] = real.map((x) => ({ seq: x.seq, n: similarity(x.text, q) })).sort((x, y) => y.n - x.n);
  return a.n >= 0.2 && a.n >= b.n * 1.5 ? a.seq : undefined;
}

/**
 * 秘书聊天里的“正在查”：不带话（Awen 这一轮自己说），网页只显示一行状态（在哪台电脑查、查了多久），点开看过程和原问题（relay/public/quick.js）
 */
export function startMessage(id: string, info: QuickInfo, where: string): Record<string, unknown> {
  return {
    kind: 'sup_msg',
    text: '',
    quick: { id, state: 'running', q: info.q, where },
    options: [{ label: '停下，改成事项', quick: { id, act: 'task' } } satisfies SupOption],
  };
}

/** 查询有结果了（查到 / 要开事项 / 超时 / 出错）：发回秘书聊天的那一条 */
export function endMessage(id: string, info: QuickInfo): Record<string, unknown> {
  const quick = { id, state: info.state, q: info.q };
  const toTask: SupOption = { label: '转成事项接着办', quick: { id, act: 'task' } };
  const skip: SupOption = { label: '算了', quick: { id, act: 'skip' } };
  // 建议下一步：正文里单独列出来，按钮【开事项去做：X】放最前面（系统自动加，不靠秘书记得问）
  const steps = info.nextSteps ?? [];
  const block = steps.length ? `\n\n${nextStepsBlock(steps)}` : '';
  const next = (withSkip: boolean) => nextOptions({ quick: id }, steps, withSkip);
  const ask = steps.length ? { needsYou: true } : {};
  switch (info.state) {
    case 'done':
      return msg('查到了', `${info.answer ?? ''}${block}`, { ...ask, quick, options: [...next(true), toTask] });
    case 'needs_task': {
      const clue = info.answer && info.answer !== info.reason ? `\n\n已查到的线索：\n${info.answer}` : '';
      return msg('查到一半我先停下了：要改东西', `${info.reason ?? ''}${clue}${block}\n\n要开个事项接着办吗？`, {
        needsYou: true,
        quick,
        options: [...next(false), { label: '开事项', quick: { id, act: 'task' } }, skip],
      });
    }
    case 'timeout':
      return msg(`查了 ${secs(QUICK.timeoutMs)}还没查完，先停了`, `${info.answer ? `已查到的：\n${info.answer}\n\n` : ''}${block ? `${block.trim()}\n\n` : ''}看来不是几分钟能查完的小问题，要转成事项接着查吗？`, {
        quick,
        options: [toTask, ...next(false), skip],
      });
    case 'failed':
    default:
      return msg('这次没查成', `${info.reason ?? ''}${info.answer ? `\n\n${info.answer}` : ''}${block}`, { ...ask, quick, options: [...next(true), toTask] });
  }
}

/** 查不完 / 只读办不了，系统已经自动转成事项接着查：发回秘书聊天的那一条（已查到的 + 事项卡片，不问用户） */
export function autoTaskMessage(id: string, info: QuickInfo, task: { id: string; title: string }): Record<string, unknown> {
  const why = info.state === 'timeout' ? `查了 ${secs(QUICK.timeoutMs)}还没查完` : info.reason || '要改东西才能办成';
  const found = info.answer && info.answer !== info.reason ? `\n\n已查到的：\n${info.answer}` : '';
  const steps = info.nextSteps?.length ? `\n\n${nextStepsBlock(info.nextSteps)}` : '';
  return msg(`查不完，转成事项「${task.title}」接着查`, `${why}${found}${steps}\n\n已查到的已带进事项，不重头查；查清了结果会回到这里。`, {
    quick: { id, state: 'tasked', q: info.q },
    taskCards: [task.id],
  });
}

/** 转成事项时的标题 */
export function taskTitle(info: QuickInfo): string {
  // 查询工人起的标题（精炼好记）优先；没有（超时、你点了改成开事项）才用问题截短
  if (info.taskTitle?.trim()) return clip(info.taskTitle.replace(/\s+/g, ' ').trim(), 30);
  const q = info.q.replace(/\s+/g, ' ').trim();
  return clip(info.state === 'needs_task' ? `接着办：${q}` : `查：${q}`, 30);
}

/**
 * 转成事项时的目标：不照抄查询原文（照抄的话负责 AI 会把“查清楚”当成目标，查完就关），
 * 写成“在查询结论的基础上接着办”，带上结论和建议下一步
 */
export function taskGoal(info: QuickInfo): string {
  const steps = info.nextSteps ?? [];
  const found = info.answer ? clip(info.answer.replace(/\s+/g, ' ').trim(), 300) : '';
  if (!found && !steps.length) return info.q;
  const own = info.starter?.by === 'awen';
  const parts = [`接着${own ? ' Awen 自己开' : '用户'}的快速查询办：${info.q}`];
  if (found) parts.push(`查询结论：${found}`);
  if (steps.length) parts.push(`建议下一步（先问${own ? ' Awen ' : '用户'}要不要做）：${steps.join('；')}`);
  return parts.join('\n');
}

/** 转成事项时交给负责 AI 的说明（带上已经查到的） */
export function taskBrief(info: QuickInfo, machine: string, auto = false): string {
  const steps = info.nextSteps ?? [];
  const own = auto && info.starter?.by === 'awen'; // Awen 自己要查的：不写成“用户的问题”（starter.ts）
  const head = own
    ? `Awen 自己要查一件事（用户没交代过），先开了一次只读快速查询（在「${machine}」上），只读查不完 / 权限不够，系统自动转成了事项，请接着查。${info.starter!.why ? `起因：${info.starter!.why}` : ''}`
    : auto
    ? `用户在 Awen 聊天里先让 Awen 做了一次只读快速查询（在「${machine}」上），只读查不完 / 权限不够，系统自动转成了事项（用户没有点按钮，用户的习惯是不需要他确认的就自动继续），请接着查。`
    : `用户在 Awen 聊天里先让 Awen 做了一次只读快速查询（在「${machine}」上），现在点了按钮转成事项，请接着办。`;
  const lines = [head, '', `${own ? 'Awen 要查的' : '用户的问题'}：${info.q}`];
  if (own) lines.push('', '目标是把它查清楚、给出结论；已经查到的不要重查，从停下的地方接着查。要改代码 / 配置 / 部署才能解决的，用 needs_decision 写清楚，由 Awen 先定。');
  else if (auto)
    lines.push('', '目标是把用户的问题查清楚、给出结论；已经查到的不要重查，从停下的地方接着查。查清后如果要改代码 / 配置 / 部署才能解决，按事项平常的授权规则办（需要用户确认的照常问）。');
  if (info.state === 'running') lines.push('', '查询还没查完就被用户改成开事项了（查询已停）。');
  if (info.state === 'needs_task') lines.push('', `查询停下的原因：${info.reason ?? '要改东西'}`);
  if (info.state === 'timeout') lines.push('', '查询超时停下了（几分钟内没查完）。');
  if (info.state === 'failed') lines.push('', `查询出错：${info.reason ?? ''}`);
  if (info.answer) lines.push('', '已经查到的：', info.answer);
  if (steps.length)
    lines.push(
      '',
      '查询结论里的建议下一步：',
      ...steps.map((s) => `- ${s}`),
      '',
      own ? '已经查清的不要重查；要做其中哪件（会动电脑 / 代码、扩大范围）用 needs_decision 问，由 Awen 先定。' : '先看这几条建议下一步：用户点“转成事项”不等于同意做它们。已经查清的不要重查；要做其中哪件（会动电脑 / 代码、扩大范围）先问用户“要不要接着做 X”，用户说要才执行。',
    );
  else if (info.answer && !own)
    lines.push('', '用户点“转成事项”是想在查到的基础上接着办：先看清还差什么。查完发现“还需要做 X”时，先问用户要不要做。');
  return lines.join('\n');
}

/** 能不能转成事项 / 点算了 */
export function canAct(info: QuickInfo | undefined, act: 'task' | 'skip'): string | undefined {
  if (!info) return '这次查询的记录找不到了';
  if (info.state === 'tasked') return '已经转成事项了';
  if (info.state === 'skipped') return '已经点过算了';
  if (act === 'skip' && info.state === 'running') return '还在查';
  return undefined;
}

/** 交给 Awen 用自己的话说结果时要原样留着的（建议下一步：按钮对着它） */
export function voiceKeep(info: QuickInfo): string[] {
  return info.nextSteps?.length ? [nextStepsBlock(info.nextSteps)] : [];
}
