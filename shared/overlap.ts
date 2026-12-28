// 事项做重（relay/src/overlap.ts）记在事项 workLog 上的。
export interface OverlapLog {
  /** 开事项时和它目标相近的在跑事项 */
  near?: string[];
}
