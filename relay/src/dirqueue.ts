// 电脑端重启 / 迁移数据目录停掉了工人的后台任务：认出电脑端的提示、给工人排一条“请重新启动”（server.ts 里接线）。
// 不依赖 server.ts 的状态，方便测试。

// ---------------- 电脑端重启停掉了后台任务 ----------------
// 工人这一轮已经交了结果（relay 那边空闲），但还挂着后台任务 / 定时唤醒（轮询脚本、后台命令、ScheduleWakeup）。
// 电脑端重启时这些都被杀掉，以前只在时间线上记一句（runner.ts interruptForRestart），没人接着做：
// 2026-12-13 15:59 MacBook Pro 重启，工人「主脑工单：关A、查B/C/D」盯 26 张单的轮询脚本就这样没了。
// 现在：给工人排一条消息（重启回来后发），让它需要的话重新启动。

/** 电脑端发的“后台任务会停止”提示（老版、新版电脑端都是这句） */
export function isBgStopNotice(text: string | undefined): boolean {
  return !!text && /电脑端程序(重启|退出).*这个会话的后台任务 \/ 定时唤醒会停止/.test(text);
}

/** 重启回来后发给工人的话 */
export const BG_RESTART_TEXT =
  '电脑端刚才重启了，你这个会话在后台跑的任务和定时唤醒（轮询脚本、后台命令、ScheduleWakeup 等）都已经停了。' +
  '看一下之前在后台做什么：还需要的就重新启动（照原来的安排接着等 / 接着盯），然后照常 report_status；已经不需要了就用 report_status 一句话说明。';

// ---------------- 迁移数据目录停掉了后台任务 ----------------
// 12-15 真机：迁移时打断了一个已经交了 waiting、只剩后台轮询（每 5 分钟一次）的工人，迁完没人叫醒它，轮询就断了。
// 电脑端迁移完（含失败回滚）对这类会话发一句提示（agent/src/runner.ts migrationBgNotice），relay 按它给工人发“请重新启动”并马上叫醒。

/** 电脑端迁移完发的“数据目录迁移停掉了这个会话的后台任务 / 定时唤醒：「…」” */
export function isMigrationBgNotice(text: string | undefined): boolean {
  return !!text && /^数据目录迁移停掉了这个会话的后台任务 \/ 定时唤醒/.test(text);
}

/** 从提示里取出停掉的是哪些（「…」里的） */
export function migrationBgList(text: string): string[] {
  const i = text.indexOf('：');
  return i < 0 ? [] : [...text.slice(i + 1).matchAll(/「([^」]*)」/g)].map((m) => m[1]);
}

/** 迁移完发给工人的话（列出停掉的后台任务） */
export function bgMigrateText(bg: readonly string[]): string {
  const list = bg.length ? `（${bg.map((b) => `「${b}」`).join('、')}）` : '';
  return (
    `数据目录迁移停掉了你的后台任务 / 定时唤醒${list}，请重新启动。` +
    '工作目录可能换了位置（以 pwd 为准，旧路径的脚本、日志要换成新位置）；还需要的就照原来的安排重新启动、接着等 / 接着盯，然后照常 report_status；已经不需要了就用 report_status 一句话说明。'
  );
}
