// 自动推进不设轮数上限（用户要求：不是要用户确认 / 拍板 / 亲自动手的停住，一律自动继续）。
// 以前“非用户发消息的轮次每小时 12 轮，超了暂停、等用户回一句继续”（以及暂停后交给秘书代继续，continue_task）都去掉了。这里放取代它们的规则：
//   1. 负责 AI 说“这一轮系统没给我派活的工具”“回我一句‘继续’我再派”：工具每一轮都齐，这不是在等用户。
//      拦下这句话（不发给用户），让它这一轮直接接着做；这一轮结束了还没派活，系统自动再开一轮。
//   2. 一轮派活到了每轮上限（开 2 个工人 / 发 4 条消息）：这一轮结束后自动再开一轮接着派，不用用户说继续。
//   3. 原地打转：连续好几轮自动推进现状、工人、成品都没变（或者每轮同样报错）——先让负责 AI 换办法；
//      还不行就在事项聊天里告诉用户原因（只是告知，不暂停、不要用户回“继续”）。
//   4. 旧数据：以前因轮数上限暂停的事项（leadHold），relay 启动时解除并接着推进。
// 这里是不依赖 server 状态的规则，server.ts 负责执行。

import type { TaskInfo } from '../../shared/protocol';

const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return process.env[k] != null && process.env[k] !== '' && Number.isFinite(v) && v >= 0 ? v : d;
};

export const AUTO = {
  /** 连续几轮自动推进没进展算原地打转（先让负责 AI 换办法；到两倍还没进展就告诉用户原因） */
  spinRounds: num('LEAD_SPIN_ROUNDS', 6),
  /** “这一轮没派活工具 / 让用户回继续”之后系统连续自动再开几轮（之后还是这样就告诉用户原因，不再自动开） */
  moreMax: num('LEAD_MORE_MAX', 3),
};

// ---------- 1. “没有派活的工具 / 回我一句继续” ----------

/** 说自己没有派活的工具（工具每一轮都齐，这句话一定不对） */
const NO_TOOLS = [
  /没(有)?(给|开放|提供|带)?(我)?[^。！\n]{0,10}(派活|派工人|开工人|create_worker|send_to_worker)[^。！\n]{0,6}(的)?工具/,
  /(派活|派工人|开工人)的?工具[^。！\n]{0,8}(没有|不可用|用不了|没给|缺|不在)/,
  /这一轮[^。！\n]{0,10}(没有|没给|缺)[^。！\n]{0,6}工具/,
];

/** 让用户回一句“继续”（不是要用户回答 / 拍板 / 亲自动手的） */
const ASK_CONTINUE = [
  /回(我|复)?(一)?(句|声|个)[^。！\n]{0,4}[“"‘'「]?继续/,
  /(说|回|发)(一?句|一?声|个)?[“"‘'「]继续[”"’'」]/,
  /(等你|你)(说|回)[^。！\n]{0,3}继续/,
];

/** 要用户亲自动手的（登录、付费、给密钥……）：这种“弄好了回我一句继续”是真在等用户，不拦 */
const USER_ACTION = /登录|登陆|付费|充值|购买|密钥|key|token|验证码|扫码|手机上|插上|USB|账号|密码|亲自|手动|装好|安装好|授权给|打开.{0,6}(App|软件|网页)/i;

/**
 * 负责 AI 的这句话是不是“这一轮没工具 / 回我一句继续”这类不该停下等用户的话：
 * 是就返回拦下时告诉它的原因，不是返回 undefined
 */
export function stallsForContinue(text: string): string | undefined {
  const t = String(text ?? '');
  if (NO_TOOLS.some((r) => r.test(t)))
    return '不要这样说：派活的工具（create_worker / send_to_worker / request_confirm 等）每一轮都有，包括系统催办、工人结果、秘书转来的轮次；自动推进也没有轮数上限。这句话没有发给用户。这一轮直接调用工具接着做';
  if (ASK_CONTINUE.some((r) => r.test(t)) && !USER_ACTION.test(t))
    return '不要让用户回“继续”：自动推进没有轮数上限，派活的工具每一轮都有，能做的这一轮直接调用工具接着做（这句话没有发给用户）。只有真要用户回答 / 拍板 / 亲自动手（登录、付费、给密钥……）的，才 say(awaitUser) 写清楚要用户做什么';
  return undefined;
}

/** 系统自动再开的一轮的说明（放在输入的“系统催办”一节） */
export function moreNote(why: 'cap' | 'continue', n: number): string {
  return why === 'cap'
    ? `系统自动接着开的一轮（第 ${n} 次）：上一轮派活到了每轮的上限（开工人 / 给工人发消息），没派完的这一轮接着派。不用等用户说“继续”。`
    : `系统自动接着开的一轮（第 ${n} 次）：上一轮你说没有派活的工具 / 要用户回“继续”才接着做——这不对，工具每一轮都齐，自动推进没有轮数上限。这一轮直接调用工具接着做（派活、核对、request_confirm、mark_done）；真要用户回答 / 拍板 / 亲自动手的，才 say(awaitUser) 写清楚要用户做什么。`;
}

/** 系统自动再开了几轮还是不接着做：告诉用户（只是告知原因，不要用户回“继续”） */
export function moreGiveUpText(n: number): string {
  return `负责 AI 连续 ${n} 轮说没有派活的工具 / 要你回“继续”才接着做，系统已经自动再开了 ${n} 轮，它还是没接着做。这多半是负责 AI 自己判断错了，不是要你确认的事；下次有工人结果、系统催办时会接着推进。想马上推进的话，在这里直接说要它做什么。`;
}

// ---------- 3. 原地打转 ----------

/** 事项进展的指纹：负责 AI 写的现状、工人数、交过的成品数、在等用户 / 做完了（这些都没变 = 没进展） */
export function progressFp(t: Pick<TaskInfo, 'statusText' | 'sessionIds' | 'awaiting' | 'confirm' | 'done'>, delivers: number): string {
  return [(t.statusText ?? '').trim(), t.sessionIds?.length ?? 0, delivers, t.awaiting ? 'a' : '', t.confirm ? 'c' : '', t.done ? 'd' : ''].join('\u0001');
}

export interface SpinState {
  /** 上一轮结束时的指纹（带这一轮的报错） */
  fp: string;
  /** 指纹连续一样的轮数 */
  n: number;
  /** 已经让负责 AI 换办法了 */
  noted?: boolean;
  /** 已经告诉用户了 */
  told?: boolean;
}

/**
 * 一轮自动推进结束：更新原地打转的计数。user 轮（用户说话了）清零。
 * 返回 note：下一轮输入里让负责 AI 换办法；tell：在事项聊天里告诉用户原因（各只一次，进展变了重新算）
 */
export function spinStep(
  prev: SpinState | undefined,
  r: { trigger: string; fp: string; ok: boolean; error?: string },
  cfg = AUTO,
): { next: SpinState | undefined; note?: string; tell?: string } {
  if (r.trigger === 'user') return { next: undefined };
  const err = r.ok ? '' : oneLine(r.error ?? '出错', 80);
  const fp = `${r.fp}\u0002${err}`;
  const next: SpinState = prev && prev.fp === fp ? { ...prev, n: prev.n + 1 } : { fp, n: 1 };
  const why = err ? `每一轮都出同样的错（${err}）` : '现状、工人、成品都没变';
  if (cfg.spinRounds > 0 && next.n >= cfg.spinRounds * 2 && !next.told) {
    next.told = true;
    return {
      next,
      tell: `负责 AI 连续 ${next.n} 轮自动推进，${why}，像在原地打转。已经让它换办法；要你看看的话在这里说一句（不用回“继续”，系统不会因为这个暂停）。`,
    };
  }
  if (cfg.spinRounds > 0 && next.n >= cfg.spinRounds && !next.noted) {
    next.noted = true;
    return {
      next,
      note: `系统发现你在原地打转：最近 ${next.n} 轮自动推进，${why}。不要重复同样的做法：换个办法（换做法、换工人、read_worker 看清卡点、ask_for_help 交给秘书）；确实要用户才能解决的，用 say(awaitUser) 说清楚原因和要用户做什么（不要只让用户回“继续”）；只是在正常等很久的，用 update_status 写明在等什么。`,
    };
  }
  return { next };
}

const oneLine = (s: string, n: number) => {
  const x = String(s).replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n - 1) + '…' : x;
};

// ---------- 4. 旧数据：轮数上限暂停 ----------

/** 以前因轮数上限暂停、relay 启动时解除的事项：给负责 AI 的说明 */
export const LIFTED_HOLD_NOTE =
  '系统已经取消“每小时自动推进轮数上限”，这个事项之前因为这个上限暂停的自动推进已经恢复。看看现状接着做，不用等用户说“继续”。';
