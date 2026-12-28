// 聊天里「以后照这个做」的卡片：Awen 用 remember 记进规矩的那条，跟着她这一轮的话显示出来，当场能改、能撤、能恢复。
// 收件箱里「Awen 照着办的做法」用同一套操作。做法就是「我的规矩」里的一行（ruleline.ts）。
import type { InboxOp, LearnedRule } from '../../shared/inbox';
import type { SessionEvent } from '../../shared/protocol';
import { ruleItems, where } from './ruleedit';
import { addTo, exactRule } from './rulemerge';
import { cleanRule, findRule, sectionAt } from './ruleline';

export interface LearnDeps {
  doc: () => string;
  save: (doc: string) => void;
  day: string;
  renamed: (from: string, to: string) => void;
  /** 改写聊天里那一条消息 */
  rewrite: (fn: (e: SessionEvent) => SessionEvent | null) => void;
  /** 聊天里那条消息的第几张卡（改回原样要看它记着的原来几条） */
  find?: (seq: number, i: number) => LearnedRule | undefined;
}

export function ruleOp(d: LearnDeps, msg: Extract<InboxOp, { op: 'rule' }>): LearnedRule {
  const doc = d.doc();
  const old = String(msg.text ?? '').trim();
  // 同一句话可能在两节里都有：认卡片上写的那一节
  const hit = exactRule(doc, old, String(msg.section ?? '') || undefined) ?? findRule(doc, old);
  const lineAt = (fn: (l: string) => string[]) => doc.split('\n').flatMap((l, n) => (n === hit!.ln ? fn(l) : [l])).join('\n');
  const setTo = (to: string) => lineAt((l) => [(/^(\s*(?:[-*+•]|\d+[.、)）])\s+)/.exec(l)?.[1] ?? '- ') + to]);
  const putBack = (d0: string, text: string, section: string, day?: string) =>
    ruleItems(d0).some((x) => x.text === text && where(x) === section) ? d0 : addTo(d0, day ? `${text}（${day}）` : text, section);
  const gone = '规矩里找不到这一条（可能已经改过或删了），到 设置 › 我的规矩 › 最近的版本 里看';
  let next: LearnedRule = { text: old, section: hit ? sectionAt(doc, hit.ln) : String(msg.section ?? '').slice(0, 80) || '通用' };
  if (msg.act === 'edit') {
    if (!hit) throw new Error(gone);
    const to = cleanRule(msg.to);
    d.save(setTo(to));
    d.renamed(hit.text, to);
    next = { ...next, text: to, changed: true };
  } else if (msg.act === 'off') {
    if (hit) d.save(lineAt(() => []));
    next.off = true;
  } else if (msg.act === 'on') {
    if (!old) throw new Error('做法不能为空');
    d.save(putBack(doc, old, String(msg.section ?? '').slice(0, 80) || '通用', d.day));
  } else if (msg.act === 'back') {
    const was = d.find?.(Number(msg.seq), Number(msg.i));
    if (was?.text !== old || !was.before?.length) throw new Error('找不到原来的写法，到 设置 › 我的规矩 › 最近的版本 里恢复');
    if (!hit) throw new Error(gone);
    const [first, ...rest] = was.before;
    const stay = first.section === next.section;
    let back = stay ? setTo(first.text) : lineAt(() => []);
    for (const x of stay ? rest : was.before) back = putBack(back, x.text, x.section);
    d.save(back);
    next = { text: was.before.map((x) => x.text).join('\n'), section: first.section, undone: true };
  } else throw new Error('不认识的操作');
  const { seq, i } = msg;
  if (Number.isInteger(seq) && Number.isInteger(i)) d.rewrite((e) => {
    if (e.seq !== seq || e.kind !== 'sup_msg' || e.learned?.[i!]?.text !== old) return null;
    const learned = e.learned.map((x, n) => (n === i ? next.undone ? next : { ...next, section: x.section, ...(next.changed || x.changed ? { changed: true } : {}), ...(x.before && !next.off ? { before: x.before } : {}) } : x));
    return { ...e, learned };
  });
  return next;
}
