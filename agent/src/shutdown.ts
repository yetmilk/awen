// 电脑端彻底退出 / 自己重启时的收尾：不留孤儿进程，服务器马上知道。
// 谁会调用：Ctrl+C / SIGTERM（手动启动、launchd 停止、Mac 上桌面 App 退出），桌面 App 的本地通道发来 quit（Windows 上 App 退出走这条，
// 因为 Windows 上 App 直接 kill 是 TerminateProcess，电脑端的退出处理一行都跑不到），App 没了（本地通道断开），一键更新 / 重启后退出。
// 步骤（每步出错都不影响下一步，整体有上限）：
//   1. 在跑的工人报成“任务已中断”（relay 按这句排自动继续，电脑端再连上后接着做）并停掉；
//   2. 关掉终端；
//   3. 告诉服务器要走了（bye），正常断开连接：服务器马上显示离线，不用等心跳超时；
//   4. 结束本进程开出来的整棵进程树（proctree.ts）；
//   5. 退出。
export interface ShutdownDeps {
  /** 停掉在跑的工人，报成被打断；返回打断了几个 */
  interrupt: (why: string) => number;
  closeTerminals: () => void;
  /** 发 bye、断开连接（等断开完成） */
  sayBye: (why: string) => Promise<void>;
  /** 结束所有子孙进程，返回结束了哪些 pid */
  killChildren: () => Promise<number[]>;
  exit: (code: number) => void;
  log?: (line: string) => void;
}

export const SHUTDOWN_LIMITS = { byeMs: 2000, killMs: 15_000 };

function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      () => (clearTimeout(t), resolve(undefined)),
    );
  });
}

/** 返回收尾函数：多次调用只做一次（返回同一个 Promise） */
export function makeShutdown(d: ShutdownDeps, limits = SHUTDOWN_LIMITS) {
  let running: Promise<void> | undefined;
  return (why: string, opts: { interrupt?: boolean } = {}): Promise<void> =>
    (running ??= (async () => {
      const log = d.log ?? ((l: string) => console.log(l));
      log(`[agent] 退出：${why}`);
      if (opts.interrupt !== false) {
        try {
          const n = d.interrupt(why);
          if (n) log(`[agent] 打断了 ${n} 个在跑的工人`);
        } catch (err) {
          log(`[agent] 停工人失败：${(err as Error).message}`);
        }
      }
      try {
        d.closeTerminals();
      } catch {}
      await within(d.sayBye(why), limits.byeMs);
      const killed = await within(d.killChildren(), limits.killMs);
      if (killed?.length) log(`[agent] 结束了 ${killed.length} 个子进程`);
      d.exit(0);
    })());
}
