// 跨账号协作：这一轮能只读哪些以往事项（FB-1222-59f8：在上一个事项的基础上接着做，却读不到它留下的文件）。
// 授权人电脑上只有模型，文件都在发起人自己的电脑上读，要守的是发起人的数据：读到的内容会交给授权人的电脑和模型。
// 所以范围由 relay 按归属定，模型和授权人指定不了：同一个账号、同一台电脑的同一个项目（projectId 带电脑 id）、
// 有自己 worktree 的会话；别人委托来的事项（initiator）里有别人的内容，不带。目录由项目电脑自己推算（agent/src/peer-refs.ts）。
import type { PeerRef } from '../../shared/collaboration';
import type { SessionMeta, TaskInfo } from '../../shared/protocol';

export const PEER_REFS_MAX = 20;

/** sessions 必须是 me 所属账号的会话；text 里提到的（#编号、会话 id 开头、分支名）排前面，其余按最近更新 */
export function peerRefs(me: SessionMeta, sessions: SessionMeta[], taskOf: (id: string) => Pick<TaskInfo, 'no' | 'title' | 'initiator'> | undefined, text: string): PeerRef[] {
  const low = text.toLowerCase();
  const list = sessions
    .filter((s) => s.id !== me.id && s.accountId === me.accountId && s.projectId === me.projectId && s.workspace?.mode === 'worktree' && !s.quick && (s.type ?? 'worker') === 'worker')
    .map((s) => ({ s, t: taskOf(s.id) }))
    .filter(({ t }) => !t?.initiator)
    .map(({ s, t }) => {
      const id = s.id.replace(/-/g, '').toLowerCase();
      const said = new RegExp(`(?<![0-9a-z])${id.slice(0, 8)}`).test(low) || low.includes(s.id.toLowerCase()) || (!!s.workspace!.branch && text.includes(s.workspace!.branch)) ||
        (!!t?.no && new RegExp(`#\\s*${t.no}(?!\\d)`).test(text));
      return { s, t, id, said };
    })
    .sort((a, b) => Number(b.said) - Number(a.said) || b.s.updatedAt - a.s.updatedAt)
    .slice(0, PEER_REFS_MAX);
  const used = new Set<string>();
  return list.map(({ s, t, id }) => {
    let key = t?.no ? String(t.no) : id.slice(0, 8);
    if (used.has(key)) key = id.slice(0, 16); // 老事项一个编号下有几个会话
    used.add(key);
    const w = s.workspace!;
    return { key, sessionId: s.id, title: (t?.title || s.title || '').replace(/\s+/g, ' ').slice(0, 60),
      ...(w.branch ? { branch: w.branch } : {}), ...(w.removed && w.restore ? { restore: w.restore } : {}) };
  });
}

/** 接在这一轮输入前面的说明（授权人电脑端是老版本也看得到） */
export function peerRefsSection(refs: PeerRef[]): string {
  return [
    '本项目里可以只读的以往成果（路径写 @名字/相对路径，用 list_files、read_file 读；对话里出现的这些目录的绝对路径也可以直接读）：',
    '- @main：项目主目录（可能有还没提交的文件；本事项就在主目录里干活时没有这一项）',
    ...refs.map((r) => `- @${r.key}：${r.title}${r.branch ? `（分支 ${r.branch}）` : ''}`),
    '要在以往文件的基础上改：先复制进本事项（有 copy_file 就用它，没有就读出来用 apply_patch 新建），再改本事项里的那份。',
  ].join('\n');
}

export const peerRefsNotice = (refs?: PeerRef[]) =>
  !refs ? '' : `可以只读这个项目的主目录${refs.length ? `和你最近 ${refs.length} 个事项的文件` : ''}，读到的内容会交给对方的模型。`;
