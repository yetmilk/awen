// 我的代表（方案见 docs/proposals/awen-delegate/README.md）：别人在飞书等渠道直接找用户的 Awen 说需求，她开事项把活干了、回给对方。
// 外部的人是使用方，不是学习方：他们说的话只管自己发起的那个事项，不进用户的规矩，也不算用户的决策。

export interface DelegatePerson { uid: string; name: string; at: number; /** 所有人都能用时自动记下的，不是用户点过同意的 */ auto?: true }
/** 网页看到的一个代表（不带 App Secret） */
export interface DelegateView {
  id: string;
  name: string;
  channel: 'feishu';
  on: boolean;
  appId: string;
  /** 能在哪些项目里干活（项目名） */
  projects: string[];
  /** answer 只回答问题 / work 能开事项干活 */
  mode: 'answer' | 'work';
  /** 自己做到哪一步：local 本地、测试环境 / main 合进主分支 */
  upto: 'local' | 'main';
  /** all 所有能找到它的人都能用 / ask 第一次来的人先问用户 */
  who: 'all' | 'ask';
  /** 点过同意的人（所有人都能用时，用过的也记在这里，带 auto） */
  people: DelegatePerson[];
  /** 等用户点同意的人 */
  asks: (DelegatePerson & { text: string })[];
  /** 点过“不用”的人 */
  blocked: DelegatePerson[];
  /** 对方说可以以后，用户也看一眼再关 */
  look: boolean;
  link: { state: 'off' | 'connecting' | 'on' | 'error'; error?: string };
  /** 最近发起的：谁、哪个事项 */
  recent: { name: string; at: number; text: string; taskId?: string }[];
}
export type DelegatePatch = Partial<Pick<DelegateView, 'name' | 'on' | 'appId' | 'projects' | 'mode' | 'upto' | 'who' | 'look'>> & { appSecret?: string };

/** 网页 → relay */
export type DelegateOp = { t: 'delegate'; reqId?: string } & (
  | { op: 'list' }
  | { op: 'create'; patch: DelegatePatch }
  | { op: 'set'; id: string; patch: DelegatePatch }
  | { op: 'remove'; id: string }
  | { op: 'person'; id: string; uid: string; act: 'allow' | 'deny' | 'drop' });

/** 事项是谁通过代表发起的 */
export interface TaskInitiator { rep: string; uid: string; name: string; via: string }
