// 上手约好放权、定期一起过规矩（relay/src/together.ts，网页 relay/public/together.js；12-23 用户选的 B：在聊天里一句一句过）

/** 按钮：relay 直接处理，不叫醒 Awen */
export interface TogetherOpt { run: string; i: number; act: string }

/** 这条聊天消息是过规矩的哪一步。同一趟（run）里后面又有消息的，前面的收成一行 */
export interface TogetherMsg { run: string; i: number; /** 第几条 / 一共几条（开场、结尾没有） */ n?: number; of?: number; /** 结尾那条：前面的不因为它收起来的都已经答过 */ end?: true }

/** 一类事现在归谁定：ask 还在问用户 / given 用户放给 Awen 了 / guard 花钱、给权限、对外发、删东西，一直先问 */
export type ClassState = 'ask' | 'given' | 'guard';
export interface ClassView { key: string; name: string; project?: string; state: ClassState; /** 连着几次照推荐选的 */ n: number; /** 再照推荐选几次就问放不放 */ left?: number; /** 够次数了，等用户说放不放 */ offer?: true }

/** “替你定了 N 件”里哪几条用户点过赞、哪几条改过主意（决策的 id） */
export interface MineMarks { liked: string[]; changed: string[] }

/** 用户说这类放不放 */
export interface ClassOp { t: 'class_op'; key: string; give: boolean; reqId?: string }
