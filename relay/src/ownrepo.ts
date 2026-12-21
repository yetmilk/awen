// Awen 自己的仓库 vs 用户的项目：只有 Awen 自己的源码仓库（ProjectInfo.errand）才走我们专属的流程
// （check_commit 核对线上 relay 版本、复盘提案开事项改 Awen）；
// 别的项目、别的用户用通用的说法，不被套上我们的流程。都是自动判断的（看账号的电脑上有没有 Awen 仓库），没有设置项。

/** 这个账号是不是在开发 Awen 本身：它的电脑上有 Awen 的源码仓库（agent 上报的 errand: true） */
export function isAwenDev(projects: readonly { errand?: boolean; chat?: boolean }[]): boolean {
  return projects.some((p) => p.errand && !p.chat);
}

/** 复盘提案：秘书类 / 系统类的改法在 Awen 的提示词和代码里，只有在开发 Awen 的账号才开事项去改；别的账号只能记进秘书规则 */
export function reviewCanOpen(scope: string, dev: boolean): boolean {
  return scope === 'project' || dev;
}
