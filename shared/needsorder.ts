// 「待你处理」按用户自己规矩里写的优先级排（relay/src/needsorder.ts 算，网页 relay/public/needsorder.js 照着排）。
export interface NeedsOrderView {
  /** 哪一件（rankKey）在用户定的第几档：1 最先；0 规矩没说到它；没有这个键是还没判断出来 */
  ranks: Record<string, number>;
  /** 用户要同一档里等得久的在前（默认新的在前） */
  old?: true;
}
