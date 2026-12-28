// Awen 判断轮回的动作名（manager.ts 的 parseAction 用）。只认下面这几种，别的一律不认。
//
// 2026-12-22 重启误转：电脑端发提示词前会把工具简称换成调用全名（agent/src/suptools.ts withFullToolNames），
// 判断轮没有工具，却把要她照抄的动作名 restart_agent 也换成了 mcp__errand__restart_agent。她照着回，系统不认，
// 中途交来的就“原样转给用户”，这一轮结束时的就悄悄当成“不动”。电脑端已经改成没有工具的轮次不换名；
// 这里仍然认带前缀的（旧版电脑端、借来的型号、模型自己带上的都可能有）。
export const MANAGER_ACTIONS = ['continue', 'ask', 'done', 'restart_agent', 'none'] as const;
export type ManagerAction = (typeof MANAGER_ACTIONS)[number];

/** 工具调用名的前缀：Claude / Codex 是 mcp__errand__，Gemini（agy）是 mcp_errand_ */
const PREFIX = /^(?:mcp__errand__|mcp_errand_)/;

/**
 * 她写的 action 是哪一种；不认识的返回 undefined（不猜、不放行）。
 * update_agents（更新电脑端）就是 restart_agent：判断轮的重启本来就是“拉新代码、马上重启”，走同一个入口、同样的检查。
 * 但判断轮只能动这个事项所在的电脑，写了 machine 之类指名电脑的不认。
 */
export function managerAction(a: unknown): ManagerAction | undefined {
  if (!a || typeof a !== 'object') return undefined;
  const o = a as Record<string, unknown>;
  if (typeof o.action !== 'string') return undefined;
  const name = o.action.trim().replace(PREFIX, '');
  if (name === 'update_agents') return Object.keys(o).some(k => /^(?:machine|args)/i.test(k) && o[k] != null) ? undefined : 'restart_agent';
  return MANAGER_ACTIONS.find(x => x === name);
}
