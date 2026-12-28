// 球在谁手里（你 12-18 定的方案 B + C，讨论稿见 docs/task-done-reply.md）。
// 起因：事项 254 执行 AI 02:02 做完、只剩 Awen 核对电脑端；那一刻叫她时她的电脑在更新，叫不醒也没重试；
// 02:06 巡查又叫了她一次，她回“不动”，之后看板一直写“等你接着说”，再没人看，拖到你第二天自己来问。
//
// 这里是不依赖 server 状态的规则（接线在 server.ts）：
//  - 看板：Awen 看管的事项，执行 AI 停了、也不在等你 / 等外部条件，就是在等 Awen（taskstate.ts 显示“等 Awen”）。
//  - 欠一次判断（owe）：叫不醒（电脑在更新 / 离线 / 超时）下次巡查补叫；球在她手里她回“不动”又没定回看时间，过一阵再叫。
//    这是系统核对的机制，不替她判断怎么办；次数有上限（防失控）。
//  - 兜底（C）：球在她手里（或执行会话停了没人管）超过一段时间，她既没推进、也没在聊天里跟你提过这件事，
//    系统把现状照实发到 Awen 聊天里（每段停顿只发一次）。
//  - 回头看（follow_up 工具）：Awen 在聊天里说“重启完我核对”“过半小时我再看”，用这个工具挂到事项上，到了系统叫她。
import type { TaskBoardState, WorkLog } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const BALL = {
  /** 叫不醒：多久后补叫（巡查每 5 分钟一次，到点的下次巡查就叫） */
  retryMs: num('AWEN_RETRY_MS', 60_000),
  /** 球在她手里、她回“不动”又没定回看时间：多久后再叫 */
  rewakeMs: num('AWEN_REWAKE_MS', 30 * 60_000),
  /** 防失控：同一段停顿里补叫 / 再叫最多几次（之后靠兜底告诉你） */
  oweMax: num('AWEN_OWE_MAX', 8),
  /** 兜底：没人动多久，系统把现状发到聊天里 */
  fallbackMs: num('AWEN_FALLBACK_MS', 2 * 3600_000),
  /** follow_up 等电脑端重启最多等多久（到了没等到也叫她） */
  restartWaitMs: num('AWEN_FOLLOW_RESTART_MS', 15 * 60_000),
  /** 多久查一次回头看到点没有 */
  tickMs: num('AWEN_FOLLOW_TICK_MS', 60_000),
  /** 每个事项最多挂几个回头看 */
  followMax: 5,
};

export type Manager = NonNullable<WorkLog['manager']>;
export type Owe = NonNullable<Manager['owe']>;
export type FollowUp = NonNullable<WorkLog['followUps']>[number];

/** 现在只有 Awen 能让它动：执行 AI 停了、没在等你、没在等外部条件（看板“等 Awen”），或者执行会话停了没人管（已停） */
export function awenHolds(b: TaskBoardState | undefined): boolean {
  return !!b && ((b.kind === 'waiting' && b.on === 'awen') || b.kind === 'stopped');
}

/**
 * 执行会话仍占着运行态（isBusy），但看板已因长时间无动作判为静默卡死停止态（stopped / idle）。
 * 不命中正常干活（working）、声明在等外部条件（waiting）或用户手动停止（!busy）。
 */
export function isStalledBusy(b: TaskBoardState | undefined, busy: boolean): boolean {
  return busy && b?.kind === 'stopped' && b.reason === 'idle';
}

/**
 * 记一次“欠她一次判断”。同一段停顿（seenKey）里累计次数，到上限就不再记（返回 undefined = 不再叫，交给兜底）。
 * 换了一段停顿（看板状态变了）从 1 算。
 */
export function owe(prev: Owe | undefined, seenKey: string, why: string, at: number): Owe {
  const n = prev?.key === seenKey ? prev.n + 1 : 1;
  // 到上限：留着记录（at 0 = 不再叫），同一段停顿后面再记也不会从 1 重新数
  return { key: seenKey, at: n > BALL.oweMax ? 0 : at, why: why.slice(0, 120), n };
}

/** 巡查时这笔欠的判断到点了没有（看板换了一段停顿就作废） */
export function oweDue(o: Owe | undefined, seenKey: string, now: number): boolean {
  return !!o && o.at > 0 && now >= o.at && o.key === seenKey;
}

/** 她这次的决定算不算把球传出去了：推执行 AI、问你、重启、收尾，或者定了回头看的时间 */
export function passedBall(d: { action: string; lookAgainMin?: number }): boolean {
  return d.action !== 'none' || !!d.lookAgainMin;
}

/** 兜底到点了没有：球在她手里够久、这段停顿没兜过底、这段停顿里没在聊天里提过这件事 */
export function fallbackDue(b: TaskBoardState | undefined, m: Manager | undefined, now: number, mentionedSince: (since: number) => boolean): boolean {
  if (!awenHolds(b) || now - b!.since < BALL.fallbackMs) return false;
  const seenKey = b!.key + '@' + b!.since;
  if (m?.fellBack === seenKey) return false;
  return !mentionedSince(b!.since);
}

/**
 * 兜底那条消息（系统写的，不是 Awen 的口气）。只说一句人话：哪件事、从几点起停着、停在哪；
 * 版本号、提交号、电脑进程这些是给 Awen 判断用的材料，不贴给你（12-19 #291 #294 的兜底提醒带着一串提交号）
 */
export function fallbackMessage(o: { no?: number; title: string; stateText: string; since: string; lastReport?: string }): { title: string; text: string } {
  const name = (o.no ? `#${o.no}` : '') + `「${o.title.length > 24 ? o.title.slice(0, 23) + '…' : o.title}」`;
  const last = o.lastReport ? (o.lastReport.length > 80 ? o.lastReport.slice(0, 79) + '…' : o.lastReport) : '';
  const lines = [`${name}从 ${o.since} 起停着没人推进，现在${o.stateText.replace(/^现在[：:]?/, '')}。`, ...(last ? [`最后进展：${last}`] : [])];
  return { title: `${name}停着没人动`, text: lines.join('\n') };
}

/** 挂一个回头看：after = restart 等这台电脑的电脑端以新进程连上；minutes 过多少分钟 */
export function followUpOf(o: { id: string; note: string; at: number; after: 'restart' | 'minutes'; minutes?: number; machineId?: string; machineName?: string; boot?: number; user?: boolean }): FollowUp {
  const note = o.note.replace(/\s+/g, ' ').trim().slice(0, 300);
  const user = o.user ? { user: true } : {};
  if (o.after === 'restart') return { ...user, id: o.id, at: o.at, note, after: 'restart', machineId: o.machineId, machineName: o.machineName, boot: o.boot, due: o.at + BALL.restartWaitMs };
  const min = Math.min(Math.max(Math.round(Number.isFinite(o.minutes) ? o.minutes! : 30), 1), 7 * 24 * 60);
  return { ...user, id: o.id, at: o.at, note, after: 'minutes', due: o.at + min * 60_000 };
}

/** 新进程连上后再等几秒叫她（让会话状态先报上来，和 Awen 自己重启的回调一样） */
export const FOLLOW_SETTLE_MS = 5_000;

/**
 * 回头看走一步：到点了的拿出来（fire），剩下的留着（list；restart 的第一次看到新进程时记下 seenAt，过几秒再叫）。
 * restart：新进程连上了，或者等太久；minutes：到点。
 */
export function followUpsStep(list: FollowUp[] | undefined, now: number, bootOf: (machineId: string) => number | undefined): { list: FollowUp[]; fire: { f: FollowUp; why: string }[] } {
  const keep: FollowUp[] = [], fire: { f: FollowUp; why: string }[] = [];
  for (const f of list ?? []) {
    if (f.after === 'restart') {
      const boot = f.machineId ? bootOf(f.machineId) : undefined;
      if (boot && f.boot && boot !== f.boot) {
        if (!f.seenAt) keep.push({ ...f, seenAt: now });
        else if (now - f.seenAt >= FOLLOW_SETTLE_MS) fire.push({ f, why: `电脑端「${f.machineName ?? ''}」以新进程连上了` });
        else keep.push(f);
      } else if (now >= f.due) fire.push({ f, why: `等了 ${Math.round((now - f.at) / 60_000)} 分钟，电脑端「${f.machineName ?? ''}」还没以新进程连上` });
      else keep.push(f);
    } else if (now >= f.due) fire.push({ f, why: `到了你定的回头看的时间` });
    else keep.push(f);
  }
  return { list: keep, fire };
}
