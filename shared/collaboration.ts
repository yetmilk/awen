// 两端只交换本轮必要的文本。会话、账号、机器、项目的路由完全由 Relay 决定。
/** trusted：被授权方选了“以后这个人的型号改文件、跑测试都不用问我”（也不再问共享） */
export interface PeerChoice { id: string; owner: string; model: string; automatic?: true; trusted?: true;
  /** agreed：同意过共享事项内容；machine：对方电脑名；problem：现在用不了的原因 */
  agreed?: true; machine?: string; problem?: string;
  /** Awen 借它回话现在用不了的原因（对方没开放、电脑端太旧、逐轮确认的授权……）；能借 = 没有 */
  awenProblem?: string;
  /** 我同意的范围：full 不用每次问，ask 每次问我；没有 = 还没看过新范围，只能用老的项目工具 */
  scope?: PeerScope;
  /** problem 只是因为我的这个会话正在对方电脑上跑：在这个会话里换型号不受影响 */ busyIn?: string }
export interface PeerView {
  incoming: PeerChoice[];
  outgoing: { id: string; member: string; machine: string; model: string; expires: number | null; automatic: boolean; machineId: string;
    /** 授权方关了“也给对方的 Awen 用” */ noAwen?: true; /** 今天对方的 Awen 借它回了几轮 */ awenToday?: number }[];
  turns: { id: string; member: string; model: string; project: string; prompt?: string; running: boolean }[];
  reviews: { id: string; sessionId: string; tool: string; args: Record<string, unknown>; /** 等到什么时候就停（没点的话） */ until?: number }[];
  /** 被授权方：选了“这个事项里都允许”的会话 */
  allowed?: string[];
  /** 其中按新范围（能跑命令、联网）同意的 */
  allowedFull?: string[];
}
export type PeerRequest =
  | { t: 'peer_offer'; reqId: string; member: string; machineId: string; model: string; authorization?: 'until_revoked' | 'day' }
  | { t: 'peer_revoke'; reqId: string; id: string }
  | { t: 'peer_decide'; reqId: string; id: string; allow: boolean; /** 被授权方允许时：session 这个事项里都允许，always 以后这个人的都允许 */ scope?: 'session' | 'always' }
  | { t: 'peer_lookup'; reqId: string; member: string }
  | { t: 'peer_models'; reqId: string; machineId: string }
  /** 被授权方改“要不要问我”：id 给一份授权（以后这个人的都不问），sessionId 给一个事项 */
  | { t: 'peer_trust'; reqId: string; id?: string; sessionId?: string; trust: boolean }
  /** 被授权方定范围：对这个人的所有型号；带 sessionId 只管一个事项（full 不用问，ask 收回） */
  | { t: 'peer_scope'; reqId: string; id: string; scope: PeerScope; sessionId?: string }
  /** 被授权方提醒授权方（推送给对方：谁想用哪个型号、现在为什么用不了），10 分钟一次 */
  | { t: 'peer_nudge'; reqId: string; id: string }
  /** 授权方开 / 关“也给对方的 Awen 用”（ids：同一个人同一台电脑的几份授权） */
  | { t: 'peer_awen_allow'; reqId: string; ids: string[]; allow: boolean };

/**
 * 用户给事项换型号（relay/src/peerswitch.ts）：peerId = 换成别人授权的；不带 = 换成自己电脑上的 model（空 = 自己的默认）。
 * agree：第一次用这份授权时同意过共享内容；go：上一轮没跑成，换好马上接着跑
 */
export type PeerSwitchRequest = { t: 'peer_switch'; reqId: string; sessionId: string; peerId?: string; model?: string; effort?: import('./effort').EffortLevel; agree?: boolean; go?: boolean;
  /** 看过新范围后定的（PEER_SCOPE_TEXT） */ peerScope?: PeerScope };

export type PeerAgentMessage =
  | { t: 'peer_ready'; turn: string; /** 项目电脑的样子（系统、命令行、工作目录），接在给模型的输入前面 */ env?: string }
  | { t: 'peer_call'; turn: string; call: string; tool: string; args: Record<string, unknown>; /** relay 加的：按发起人的选择执行，full = 文件不限在项目里、ask = 点了允许的这一次；没有 = 老范围 */ scope?: PeerScope; /** relay 加的：最多多少秒要有回音（等确认用掉的已经扣了），没做完先回编号 */ limit?: number }
  | { t: 'peer_reply'; turn: string; call: string; text: string; error?: boolean; /** 读图片时的画面（base64） */ image?: PeerImage }
  | { t: 'peer_end'; turn: string; text: string; error?: boolean };

export type PeerCommand =
  | { t: 'peer_prepare'; turn: string; projectId: string; sessionId: string; workspace?: import('./protocol').WorkspaceSpec; /** 这一轮能只读的以往事项（电脑端有 peer_refs_v1 才带） */ refs?: PeerRef[] }
  | { t: 'peer_model'; turn: string; model: string; prompt: string; /** 发起人同意的范围：有就给全部工具（没有 = 只给老的项目工具） */ scope?: PeerScope }
  | { t: 'peer_cancel'; turn: string }
  | PeerAwenRun
  | PeerHeld
  | Extract<PeerAgentMessage, { t: 'peer_call' | 'peer_reply' | 'peer_end' }>;

/**
 * 协作这一轮能只读的一个以往事项：被授权方自己、同一台电脑、同一个项目（relay/src/peerrefs.ts 挑）。
 * 只给会话 id，目录由项目电脑自己推算、核对（agent/src/peer-refs.ts）；key 是模型写路径用的名字（@key/相对路径）。
 */
export interface PeerRef { key: string; sessionId: string; title: string; branch?: string; /** 工作目录清理时留的快照 */ restore?: string }
/** 项目电脑能让协作模型只读以往事项和项目主目录、能复制进本事项（copy_file） */
export const PEER_REFS_FEATURE = 'peer_refs_v1';

/** 电脑端能用 Gemini（Antigravity CLI）跑协作（agent/src/peer-gemini.ts）；没报这个的老电脑端不能把 Gemini 型号授权出去 */
export const PEER_GEMINI_FEATURE = 'peer_gemini_v1';

/** 电脑端能把被授权方的 Awen 回合跑在本机（agent/src/peer-awen.ts）；没报这个的老电脑端不借给 Awen */
export const PEER_AWEN_FEATURE = 'peer_awen_v1';
/**
 * 被授权方的 Awen 借授权方电脑上的型号跑一轮（只有模型电脑、没有项目电脑）：
 * 电脑端按 trigger 用自己代码里 Awen 那一类的系统提示和工具，隔离照协作（临时空目录、只订阅登录、只放行 errand 工具），
 * 工具调用走 peer_call → relay 按这一轮的被授权方账号执行 → peer_reply。nonce：这一轮不可信数据的标记。
 */
export type PeerAwenRun = { t: 'peer_awen'; turn: string; model: string; prompt: string; trigger: import('./protocol').SupTrigger; nonce: string; remember?: boolean };

/** 等项目主人确认超时（10 分钟）：两端和网页（relay/public/peerneeds.js 按开头认）用同一句 */
export const PEER_REVIEW_LATE = '等你确认超时：借来的型号要改文件或跑测试，10 分钟没等到你点允许，这一轮先停了，已经改好的都还在。点“不用问我，接着做”就继续，这个事项里不再问；想每次确认就点“再试一次”';

/** 电脑端认得全部工具（跑命令、联网、MCP……，agent/src/peer-exec.ts）；两边电脑都报了才给 */
export const PEER_TOOLS_FEATURE = 'peer_tools_v2';
/** 被授权方同意的范围：full = 能跑命令、联网、读写文件，不用每次问；ask = 同样的工具，动手前每次问 */
export type PeerScope = 'full' | 'ask';
export interface PeerImage { data: string; mediaType: string }
/** 给模型看的图最大多少（base64 字数）；缩过的一般几百 KB */
export const PEER_IMAGE_MAX = 6_000_000;

/** 以前就有的项目工具：没同意新范围时只有这些 */
export const PEER_OLD_READ = ['list_files', 'search_files', 'read_file', 'git_diff'];
export const PEER_OLD_REVIEW = ['apply_patch', 'copy_file', 'run_test'];
/** 新范围多出来的：REVIEW 选了“每次问我”时要点允许，READ 不用（看命令输出、技能说明、报结果） */
export const PEER_NEW_REVIEW = ['run_command', 'open_page', 'download_file', 'mcp_call'];
export const PEER_NEW_READ = ['command_output', 'command_stop', 'use_skill', 'mcp_tools', 'report_status', 'ask_awen', 'withdraw_ask', 'remember_rule'];
/** 选了“每次问我”时要不要点允许：连 MCP 服务器会在本机起程序，看它有哪些工具也要问 */
export const peerNeedsReview = (tool: string, args: Record<string, unknown>) => PEER_OLD_REVIEW.includes(tool) || PEER_NEW_REVIEW.includes(tool) || (tool === 'mcp_tools' && !!args?.server);
/** 出借方的电脑从发出调用起最多等多久（秒，含等确认）；比各家命令行自己的 660 秒短 */
export const PEER_CALL_MAX_S = 640;
/** 选了“每次问我”的，允许以后命令最多等多久就先返回（接着用 command_output 看），免得等人 + 等命令超过各家命令行自己的工具超时 */
export const PEER_ASK_WAIT_S = 30;
/** 不用问的，一次调用最多等命令多久 */
export const PEER_WAIT_S = 540;

/** 断线打断的一轮怎么说（网页显示，relay 按开头认出来自动接着跑，见 relay/src/peerresume.ts） */
export const PEER_CUT = {
  server: '你的电脑与服务器连接断开了，本轮协作已中断。已经改的文件都在你项目里，不会丢；连上后会自动接着做，没动静就发一句“继续”。',
  host: '协作停下了：对方电脑断开了',
  guest: '协作停下了：你的电脑断开了',
};
/** 老电脑端、老服务器的说法开头也一样 */
export const isPeerCut = (text: string) => /^(?:你的电脑与服务器连接断开了|协作停下了：(?:对方电脑(?:离线|断开了)|你的电脑断开了))/.test(text ?? '');

/** 短暂断线时这一轮先不掐：电脑端连回来报还在跑的（hello 的 peerTurns），服务器回 peer_held，两边把断线时丢的消息补发一遍，接着跑。两头都认得才用，不认得的照旧掐掉、连上后另开一轮 */
export const PEER_HOLD_FEATURE = 'peer_hold_v1';
/** 等多久（毫秒）。relay 比 machinedrop.ts 的 30 秒短；agent 从电脑端发现断线算起，比 relay 短：到点自己先收尾，再连回来时没有收到一半的旧轮次。reply：连上后等服务器回 peer_held（老服务器不回） */
export const PEER_HOLD = { relay: 25_000, agent: 20_000, reply: 10_000 };
/** hello 之后服务器回：turns 里的接着跑，电脑端报了但不在里面的已经结束了 */
export type PeerHeld = { t: 'peer_held'; turns: string[] };
type PeerReply = Extract<PeerAgentMessage, { t: 'peer_reply' }>;
/** 刚发出去的工具结果留一会儿：断线时可能丢在路上，对方再问同一次调用时补发，不重新执行 */
export class PeerReplies {
  private ids = new Set<string>();
  private kept = new Map<string, { msg: PeerReply; at: number; size: number }>();
  private size = 0;
  constructor(private max = { count: 64, size: 8_000_000, ms: 3 * 60_000 }) {}
  add(msg: PeerReply) {
    this.ids.add(msg.call);
    const size = msg.text.length + (msg.image?.data.length ?? 0);
    this.kept.set(msg.call, { msg, at: Date.now(), size });
    this.size += size;
    for (const [id, k] of this.kept) {
      if (this.kept.size <= this.max.count && this.size <= this.max.size && Date.now() - k.at <= this.max.ms) break;
      this.kept.delete(id);
      this.size -= k.size;
    }
  }
  /** 这次调用已经有结果了就给出要补发的；还没结果 = undefined */
  again(turn: string, call: string): PeerReply | undefined {
    if (!this.ids.has(call)) return undefined;
    return this.kept.get(call)?.msg ?? { t: 'peer_reply', turn, call, error: true, text: '这次已经执行过，但结果在断线时丢了。先核对现在的样子，再决定要不要重做' };
  }
}
