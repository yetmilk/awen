// Awen 在聊天里说的话，什么时候自动引用用户的原话（12-24 用户：“这个为什么没有带着引用我说的话？”）。
// 起因：他问了一句，Awen 先发了 #608 的中途结果、再回答他，中间隔了一条，看不出在回哪句。
//  1. 回答用户的：和它回的那句之间隔了别的消息才引；紧挨着的不引。
//  2. 事项中途的结果：引用当初交代这件事的那句（Awen 自己起的不引）。
// 只按已有的记录认（post_message 的 handled、这一轮带了哪几条、这一轮交回的事项），对不上是哪句就不引：引错比不引更糟。
// 交差（finalQuote）、查询结果（quickQuote）照旧，server.ts 只做接线。
import type { SessionEvent } from '../../shared/protocol';
import { ownPicked } from './chatasks';
import { msgKind } from './userturn';

type Said = { seq: number; text: string; source?: string };

const latest = (list: readonly Said[]) => list.reduce<Said | undefined>((a, b) => (!a || b.seq > a.seq ? b : a), undefined);

/**
 * 这条话回的是用户哪几句。handled 她标的（对过编号的）；没标的，这一轮只为用户这一句话叫的她才算（mixed：还有查询 / 事项结果、待办、收件箱等着她说，说不清）
 */
export function answered(items: readonly Said[], o: { handled?: readonly number[]; mixed: boolean }): number[] {
  if (o.handled?.length) return [...o.handled];
  const real = items.filter((x) => msgKind(x) !== 'ack');
  return !o.mixed && real.length === 1 ? [real[0].seq] : [];
}

/** 聊天里看得见的一条（“正在查”那行、系统小字不算） */
const isMessage = (e: SessionEvent) => (e.kind === 'user' && !e.taskId) || (e.kind === 'sup_msg' && e.quick?.state !== 'running');

/**
 * 要引用用户的哪一句；不用引的返回 undefined。to：这条话回的几句（一起回几句的看最后一句，“好的”、光发附件的让给正经话）；
 * after：某条之后的聊天；mine：这一轮前面几条各回的哪几句（接着回同一句的不算隔开，也不重复引）
 */
export function answerQuote(items: readonly Said[], to: readonly number[], after: (seq: number) => SessionEvent[], mine: ReadonlyMap<number, readonly number[]> = new Map()): number | undefined {
  const mentioned = items.filter((x) => to.includes(x.seq) && ownPicked(x.source) && msgKind(x) !== 'ack');
  const target = latest(mentioned.filter((x) => msgKind(x) === 'normal')) ?? latest(mentioned);
  if (!target) return undefined;
  const later = after(target.seq).filter((e) => isMessage(e) && !to.includes(e.seq));
  const again = later.filter((e) => mine.get(e.seq)?.includes(target.seq)).at(-1);
  return later.length && later.at(-1) !== again ? target.seq : undefined;
}

/**
 * 这条话说的是哪个事项的中途结果：pool 这一轮交给她的（没关的）事项，cited 她带的事项卡片。
 * only：这一轮就为这一件叫的她，没带卡片也算。说到好几件的不引
 */
export function midTask(pool: readonly string[], cited: readonly string[], only: boolean): string | undefined {
  const about = [...new Set(cited)];
  if (about.length) return about.length === 1 && pool.includes(about[0]) ? about[0] : undefined;
  return only && new Set(pool).size === 1 ? pool[0] : undefined;
}

const flat = (s: string) => s.replace(/\s+/g, '');

/** 开事项 / 转话时说的是用户哪一条：只有一条正经话就是它；好几条的，只认写着这段原话的那条 */
export function sureSaid(own: readonly Said[], part = ''): number | undefined {
  const real = own.filter((x) => msgKind(x) === 'normal');
  const list = real.length ? real : own;
  if (list.length <= 1) return list[0]?.seq;
  const hit = flat(part) ? list.filter((x) => flat(x.text).includes(flat(part))) : [];
  return latest(hit)?.seq;
}
