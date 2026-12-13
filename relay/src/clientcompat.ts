/**
 * 网页（含安卓 App、桌面端里的网页）和服务器的兼容约定。
 *
 * 部署新版本后，已经开着的页面不会自动刷新（会打断用户正在看的会话、滚动位置和没发的字），
 * 只在底部提示“Awen 有更新”，用户点了才刷新。所以服务器要能继续服务旧页面：协议只做加法（加字段、加消息类型），
 * 旧页面不认识的字段 / 消息忽略即可。
 *
 * 真做了旧页面用不了的改动（删 / 改了旧页面要用的消息、字段）时，把 MIN_CLIENT_PROTO 加 1，
 * 同时把 relay/public/app.js 里的 CLIENT_PROTO 改成一样的数：旧页面收到后提示“必须刷新”（仍然要用户自己点）。
 */
export const MIN_CLIENT_PROTO = 1;

/** 页面版本（app.js?v=）和服务器版本对不上时的日志说明 */
export function outdatedClientNote(build: string, serverCommit: string): string {
  return `页面版本 ${build}，服务器是 ${serverCommit.slice(0, 12)}（页面是旧的：提示用户点了再刷新，不自动刷新）`;
}
