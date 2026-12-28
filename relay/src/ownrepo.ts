// Awen 自己的仓库 vs 用户的项目：只有 Awen 自己的源码仓库（ProjectInfo.errand）才走我们专属的流程
// （check_commit 核对线上 relay 版本）；
// 别的项目、别的用户用通用的说法，不被套上我们的流程。都是自动判断的（看账号的电脑上有没有 Awen 仓库），没有设置项。

/** 这个账号是不是在开发 Awen 本身：它的电脑上有 Awen 的源码仓库（agent 上报的 errand: true） */
export function isAwenDev(projects: readonly { errand?: boolean; chat?: boolean }[]): boolean {
  return projects.some((p) => p.errand && !p.chat);
}
