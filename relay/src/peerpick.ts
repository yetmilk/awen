// 别人授权给你的型号（跨账号协作，collaboration.ts）给 Awen 用：
// - 输入里列一节“别人授权给你的型号”（谁的、哪个型号、现在能不能用）；
// - create_task 的 peer 参数（授权人用户名或授权 id，可带 model）→ 具体哪一份授权；用不了就报原因、不开事项。
import type { Borrowable } from './collaboration';

const until = (b: Borrowable) => (b.expires === null ? '持续到对方撤销' : `到 ${new Date(b.expires).toISOString().slice(0, 16).replace('T', ' ')}（UTC）`);

/** Awen 输入里的一节；没有授权就是空串 */
export function peerModelsSection(list: Borrowable[], D: (t: unknown) => string): string {
  if (!list.length) return '';
  return (
    '## 别人授权给你的型号（create_task 的 peer 写授权人用户名，model 写型号；用的是对方的订阅额度，项目工具在你的电脑上跑，' +
    '项目名、事项消息、读到的文件（含这个项目以往事项的，只读）和工具输出会交给对方电脑和模型）\n' +
    list
      .map((b) => `- ${D(b.owner)} · ${D(b.model)} · 对方电脑「${D(b.machine || '未知')}」 · ${until(b)}${b.automatic ? '' : ' · 每轮要对方确认'} · ${b.scope === 'full' ? '能跑命令、联网、读写文件，不用问用户' : b.scope === 'ask' ? '能跑命令、联网、读写文件，每次要用户在事项里点允许' : `只能读写项目文件和跑 npm test${b.trusted ? '，不用问用户' : '，改动要用户在事项里点允许'}；用户在事项页同意新范围后能跑命令、联网`} · ${b.problem ? `现在用不了：${b.problem}` : '现在能用'}`)
      .join('\n')
  );
}

/** create_task 的 peer / model → 一份能用的授权；找不到、有歧义、用不了都抛出原因 */
export function pickBorrowed(list: Borrowable[], peer: string, model?: string): Borrowable {
  const who = peer.trim();
  const want = model?.trim();
  const mine = list.filter((b) => b.id === who || b.owner === who);
  if (!mine.length) {
    const names = [...new Set(list.map((b) => b.owner))];
    throw new Error(`没有「${who}」授权给你的型号，没有开事项。${names.length ? `现在授权给你的人：${names.join('、')}` : '现在没有人授权型号给你'}`);
  }
  const hit = want ? mine.filter((b) => b.model === want) : mine;
  if (!hit.length) throw new Error(`「${who}」没有授权 ${want} 给你，没有开事项。他授权给你的：${mine.map((b) => b.model).join('、')}`);
  if (hit.length > 1) {
    const usable = hit.filter((b) => !b.problem);
    if (usable.length === 1) return usable[0];
    throw new Error(`「${who}」授权给你的型号不止一个，没有开事项：model 写其中一个（${hit.map((b) => b.model).join('、')}）`);
  }
  const b = hit[0];
  if (b.problem) throw new Error(`「${who}」的 ${b.model} 现在用不了：${b.problem}。没有开事项`);
  return b;
}
