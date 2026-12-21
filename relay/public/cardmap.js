'use strict';
// 聊天消息里的卡片：已经没有“工人”这个概念了，消息里提到的会话（cards，会话 id）属于哪个事项就显示那个事项的卡片；
// 不属于事项的会话（普通对话、快速查询）照旧显示会话卡片。旧消息也按这个显示（不改数据）。
// 纯逻辑，不碰 DOM、不读全局状态（ownerOf 由 app.js 传进来），方便在 node 里测（relay/src/cardmap.test.ts）。
(function (root) {
  /**
   * tcards：消息自己的事项卡片；cards：消息里的会话卡片。
   * o.ownerOf(会话 id) → 所属事项 id；o.inTask / o.taskId：在事项页里看时不显示这个事项自己的卡片；
   * o.rowIds：已经在汇报分段里显示过的事项不再重复。
   */
  function cardsAsTasks(tcards, cards, o) {
    const outT = [...(tcards ?? [])];
    const outS = [];
    const skip = new Set([...(o.rowIds ?? [])]);
    for (const sid of cards ?? []) {
      const tid = o.ownerOf(sid);
      if (!tid) {
        outS.push(sid);
        continue;
      }
      if (o.inTask && tid === o.taskId) continue;
      if (skip.has(tid) || outT.includes(tid)) continue;
      outT.push(tid);
    }
    return { tcards: outT, cards: outS };
  }
  root.awenCardMap = { cardsAsTasks };
})(typeof window !== 'undefined' ? window : globalThis);
