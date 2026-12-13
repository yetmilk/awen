// 工人在做什么（给事项页工人卡片用）：从工人的工具调用里算出一句中文短摘要 + 待办进度。
// 以前卡片上显示“最近：<Claude 最后一句话>”，经常是英文原文截断（“Now the provider/view…”），看不出在干嘛。
import type { SessionEventBody, SessionMeta } from '../../shared/protocol';

const base = (p: unknown) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

/** 一条命令大概在干嘛（中文） */
export function commandActivity(cmd: string): string {
  const c = cmd.toLowerCase();
  if (/\bgit\s+commit\b/.test(c)) return '在提交代码';
  if (/\bgit\s+(merge|rebase|pull)\b/.test(c)) return '在合并代码';
  if (/\bgit\s+push\b/.test(c)) return '在推送代码';
  if (/\bdeploy\b/.test(c)) return '在部署';
  if (/\btsc\b/.test(c)) return '在做类型检查';
  if (/(--test\b|\btest\b|\bjest\b|\bvitest\b|\bpytest\b|ui-\S+\.mjs|e2e-\S+\.mjs)/.test(c)) return '在跑测试';
  if (/\bnpm\s+(ci|install|i)\b|\bpnpm\s+(install|i)\b|\byarn\s+install\b|\bpip\s+install\b/.test(c)) return '在装依赖';
  if (/\b(build|gradlew|xcodebuild|msbuild|cargo\s+build|vite\s+build)\b/.test(c)) return '在构建';
  if (/\bgit\s+(status|log|diff|show|fetch)\b/.test(c)) return '在看代码改动';
  return '在跑命令';
}

/** 一次工具调用在干嘛（中文短句）；不值得显示的返回空 */
export function toolActivity(name: string, input: Record<string, unknown>): string {
  const f = clip(base(input.file_path ?? input.notebook_path ?? input.path), 40);
  switch (name) {
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return f ? `在改 ${f}` : '在改代码';
    case 'Write':
      return f ? `在写 ${f}` : '在写文件';
    case 'Read':
      return f ? `在看 ${f}` : '在看代码';
    case 'Grep':
    case 'Glob':
      return '在查找代码';
    case 'Bash':
    case 'PowerShell':
      return commandActivity(String(input.command ?? ''));
    case 'WebSearch':
    case 'WebFetch':
      return '在查资料';
    case 'Task':
    case 'Agent':
      return '在派子任务';
    default:
      return '';
  }
}

type Todo = { content?: unknown; activeForm?: unknown; status?: unknown };

/** TodoWrite 的待办：做完几项、共几项、正在做的那项 */
export function todoProgress(input: Record<string, unknown>): SessionMeta['todo'] {
  const list = (Array.isArray(input.todos) ? input.todos : []) as Todo[];
  if (!list.length) return undefined;
  const cur = list.find((t) => t?.status === 'in_progress');
  const current = cur ? clip(String(cur.activeForm || cur.content || '').trim(), 60) : '';
  return { done: list.filter((t) => t?.status === 'completed').length, total: list.length, ...(current ? { current } : {}) };
}

/**
 * store.append 里调：工具调用时更新 activity / todo。
 * 新的一轮（有人发话）开始：清掉上一轮最后在做的事；待办全做完了也清掉（没做完的留着：“接着做”“自动继续”还是同一批待办）
 */
export function noteProgress(meta: SessionMeta, body: SessionEventBody, ts: number) {
  if (body.kind === 'user') {
    meta.activity = undefined;
    if (meta.todo && meta.todo.done >= meta.todo.total) meta.todo = undefined;
    return;
  }
  if (body.kind !== 'tool') return;
  const input = (body.input ?? {}) as Record<string, unknown>;
  if (body.name === 'TodoWrite') {
    meta.todo = todoProgress(input);
    return;
  }
  const text = toolActivity(body.name, input);
  if (text) meta.activity = { text, at: ts };
}
