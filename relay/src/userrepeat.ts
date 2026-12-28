// 用户在秘书聊天里“又交代了一遍”：认出来、记摩擦（user_repeat），并在秘书输入里标出来让秘书先查上次办到哪。
// 以前的误报（2026-12-12、12-13 复盘查到的）：比相似度时把“📎 附件：- 图片 `长路径`”也算进去了，
// 两条只有几个字、各带一张截图的不同反馈（“这个icon有问题” vs “出现了两个刷新”）因为路径几乎一样被当成重复交代。
// 现在只比用户亲口说的字（去掉附件行）；去掉后太短的（只发了图、“这个”）不比。
// 这里是纯函数（方便测试）；接线在 server.ts 的 checkSecretaryUser、secretary.ts 的“用户的新消息”。
import type { SessionEvent } from '../../shared/protocol';
import { ATT_MARK } from '../../shared/attachments';
import { FRICTION, findSimilar } from './friction';
import { clip, dedupeHead, fmtTime, supBody } from './supervisor';

/** 用户亲口说的字：去掉末尾的附件段和单独的附件行 */
export function spokenText(text: unknown): string {
  const s = String(text ?? '');
  const i = s.indexOf(ATT_MARK.trim());
  return (i >= 0 ? s.slice(0, i) : s)
    .split('\n')
    .filter((l) => !/^- (图片|视频|文件) `[^`\n]+`/.test(l))
    .join('\n')
    .trim();
}

/** 在 earlier 里找 window 内和 text 说的差不多的那条（只比亲口说的字） */
export function findUserRepeat<T extends { at: number; text: string }>(text: string, earlier: T[], now: number, windowMs = FRICTION.userRepeatMs): T | undefined {
  const said = spokenText(text);
  const list = earlier.map((e) => ({ at: e.at, text: spokenText(e.text) }));
  const hit = findSimilar(said, list, now, windowMs);
  return hit ? earlier[list.indexOf(hit)] : undefined;
}

type UserEv = Extract<SessionEvent, { kind: 'user' }>;

/**
 * 秘书输入里这条新消息后面附的提示：像是在重复之前说过的话时，带上那次的原话和你那次怎么回的，
 * 让秘书先查上次为什么没办成（看对应事项的现状），转回原事项接着办，不要再开一个重复的事项。
 */
export function repeatHint(chat: SessionEvent[], msg: UserEv, tz: string): string {
  if (msg.source) return '';
  const before = chat.filter((e): e is UserEv => e.kind === 'user' && !e.source && e.seq < msg.seq).map((e) => ({ at: e.ts, text: e.text, ev: e }));
  const hit = findUserRepeat(msg.text, before, msg.ts);
  if (!hit) return '';
  const prev = hit.ev;
  // 那条之后你的第一条回复（到下一条用户的话为止）
  let reply: SessionEvent | undefined;
  for (const e of chat) {
    if (e.seq <= prev.seq) continue;
    if (e.kind === 'user' && !e.source) break;
    if (e.kind === 'sup_msg' && !e.result && e.quick?.state !== 'running') {
      reply = e;
      break;
    }
  }
  const replied = reply?.kind === 'sup_msg' ? `你那次回的是：“${clip(dedupeHead(reply.text) || supBody(reply), 160)}”` : '那次之后你没有回复';
  return (
    `（像是在重复 ${fmtTime(prev.ts, tz)} 说过的“${clip(spokenText(prev.text), 80)}”；${replied}。` +
    '用户又说一遍多半是上次没办成或没看到结果：先查上次开 / 转的那个事项现在怎样（read_task），再处理——还在办的转给它并说明用户又问了，' +
    '办不成 / 已关闭的转回原事项接着办（会自动重新打开），上次漏了的现在补办；不要另开重复的事项。回复时先说上次办到哪、为什么没办成，再说这次怎么办。' +
    '如果其实是另一件事（只是说法像），照常处理）'
  );
}
