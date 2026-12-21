// 快速查询（第 2 点，方案 B）：只读小查询不开事项。
// 秘书 quick_query → relay 在当前电脑上派一个只读工人（run 带 readOnly，电脑端关掉写文件工具、Bash 只放行只读命令，见 agent/src/readonly.ts）；
// 秘书聊天里出一张“正在查”的卡片（带【改成开事项】）；工人一轮结束 → 答案作为新一条发回秘书聊天（带【转成事项接着办】），
// 查到一半发现只读办不了（要改东西 / 要更多权限 / 要深查，工人回答以【需要开事项】开头 / 声明 blocked）或超时（QUICK.timeoutMs）
// → 停掉工人，自动转成事项接着查（带上已查到的，不重头查；用户不用再点按钮），聊天里那一条同时给出已查到的和事项卡片；
//   自动开事项失败（电脑离线等）才退回老样子，问用户【开事项】【算了】。
// 查询工人不属于事项、不进“需要你”、做完自动归档；server.ts 只做接线（工具、按钮、工人结束、超时）。

import type { QuickInfo, QuickState, SessionEventBody, SupOption } from '../../shared/protocol';
import { NEXT_MARK, extractNextSteps, nextOptions, nextStepsBlock } from './nextsteps';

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
/** 转成事项时工人起的标题：回答里单独一行“【事项标题】xxx” */
export const TASK_TITLE_MARK = '【事项标题】';

/** 从回答里取出“【事项标题】xxx”那一行（≤30 字），正文去掉这一行 */
export function takeTaskTitle(text: string): { text: string; title?: string } {
  let title: string | undefined;
  const rest = text.split('\n').filter((l) => {
    const i = l.indexOf(TASK_TITLE_MARK);
    if (i < 0) return true;
    const v = l.slice(i + TASK_TITLE_MARK.length).replace(/^[：:\s]+/, '').replace(/\s+/g, ' ').trim();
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
    `只读：不改文件、不提交、不安装、不发消息；最后一条回复就是给用户的答案。`,
    `查的过程中发现要改东西才能办成、只读命令查不了（要登服务器、权限不够）、或者几分钟内查不完（要继续追原因）：最后一条回复以“${NEED_TASK_MARK}”开头，第一行说原因，后面写已经查到的线索，再单独一行写“${TASK_TITLE_MARK}xxx”（转成的事项标题：精炼好记、抓住要办的核心，≤20 字，用户以后按它找事项）。系统会转成事项接着查（带上你查到的）。`,
    `结论里有“还需要做某件事”（例如要装 / 打包某个东西、要改配置、要另开事项做 X）：不要只混在正文里，在回复最后单独一行写“${NEXT_MARK}：X”（一件事一行，最多 3 行，每行一句能直接交给别人去做的话）。系统会据此问用户要不要做；没有就不写。`,
  ].join('\n');
}

/** 查询工人这一轮的结果 → 查询的下一个阶段 */
export function outcome(
  turn: SessionEventBody[],
  state: 'idle' | 'error' | 'stopped' | string,
): { state: Exclude<QuickState, 'running' | 'tasked' | 'skipped' | 'timeout'>; answer?: string; reason?: string; nextSteps?: string[]; title?: string } {
  const last = <K extends SessionEventBody['kind']>(kind: K) =>
    [...turn].reverse().find((e) => e.kind === kind) as Extract<SessionEventBody, { kind: K }> | undefined;
  const named = takeTaskTitle((last('text')?.text ?? '').trim());
  const text = named.text;
  const report = last('report');
  const err = last('error');
  const result = last('result');
  if (err || state === 'error' || (result && !result.ok)) {
    const why = (err?.message || result?.summary || '查询出错').trim();
    return { state: 'failed', reason: clip(why, 300), ...(text ? { answer: clip(text, QUICK.keepMax) } : {}) };
  }
  const marked = text.startsWith(NEED_TASK_MARK) || text.includes(`\n${NEED_TASK_MARK}`);
  if (marked || report?.status === 'blocked' || report?.status === 'needs_decision') {
    const body = marked ? text.slice(text.indexOf(NEED_TASK_MARK) + NEED_TASK_MARK.length).trim() : text;
    const [firstLine = '', ...more] = body.split('\n');
    // 原因：工人标记后面那一句（没标记、只声明了 blocked 的用声明里的话）；线索：其余的话（不重复原因那句）
    const fromMark = marked && !!firstLine.trim();
    const reason = (fromMark ? firstLine.trim() : report?.status === 'blocked' || report?.status === 'needs_decision' ? report.text : '') || '只读查不了，要改东西';
    const { text: clue, steps } = extractNextSteps((fromMark ? more.join('\n') : body).trim());
    return { state: 'needs_task', reason: clip(reason.trim(), 300), ...(clue ? { answer: clip(clue, QUICK.keepMax) } : {}), ...(steps.length ? { nextSteps: steps } : {}), ...(named.title ? { title: named.title } : {}) };
  }
  const raw = text || (report?.status === 'done' ? report.text : '') || result?.summary || '';
  const { text: answer, steps } = extractNextSteps(raw.trim());
  if (!answer.trim() && !steps.length) return { state: 'failed', reason: '查询没有给出答案' };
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
  const parts = [`接着用户的快速查询办：${info.q}`];
  if (found) parts.push(`查询结论：${found}`);
  if (steps.length) parts.push(`建议下一步（先问用户要不要做）：${steps.join('；')}`);
  return parts.join('\n');
}

/** 转成事项时交给负责 AI 的说明（带上已经查到的） */
export function taskBrief(info: QuickInfo, machine: string, auto = false): string {
  const steps = info.nextSteps ?? [];
  const head = auto
    ? `用户在 Awen 聊天里先让 Awen 做了一次只读快速查询（在「${machine}」上），只读查不完 / 权限不够，系统自动转成了事项（用户没有点按钮，用户的习惯是不需要他确认的就自动继续），请接着查。`
    : `用户在 Awen 聊天里先让 Awen 做了一次只读快速查询（在「${machine}」上），现在点了按钮转成事项，请接着办。`;
  const lines = [head, '', `用户的问题：${info.q}`];
  if (auto)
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
      '先看这几条建议下一步：用户点“转成事项”不等于同意做它们。已经查清的不要重查；要做其中哪件（会动电脑 / 代码、扩大范围）先问用户“要不要接着做 X”，用户说要才执行。',
    );
  else if (info.answer)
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
