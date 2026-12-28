// 别人（被授权方）的 Awen 借这台电脑上的型号跑一轮（relay/src/collaboration.ts awenStart → peer_awen）。
// - 系统提示和工具：和本机跑 Awen 用同一份（supervisor.ts awenRoundSpec），只是工具调用走 peer_call，
//   relay 按这一轮的被授权方账号执行，这台电脑的主人（授权方）的账号、事项、规矩一概碰不到。
// - 隔离照跨账号协作（peer-model.ts）：临时空目录、只用订阅登录不用 API Key、peerEnv 只留登录目录和网络变量、
//   不加载本机设置 / 钩子 / 记忆 / 技能、不留会话、内置工具全关、只放行 mcp__errand__*；Gemini 用独立的空 HOME（peer-gemini.ts）。
// - 不可信数据：工具结果里列事项、读聊天这类，和本机一样用这一轮的标记包起来（nonce 由 relay 给）。
// - 报错：只交回固定说法（PeerFail），原始错误可能带本机路径、账号，不外传（collaboration.ts 的 PeerAgent 兜底）。
import type { PeerAwenRun } from '../../shared/collaboration';
import { fence } from '../../shared/fence';
import type { SupTool } from '../../shared/protocol';
import { SECRETARY_UNTRUSTED_RESULT, fenceLine } from './secretary';
import { PEER_AWEN_TRIGGERS, awenRoundSpec } from './supervisor';
import { toolNamesNote, withFullToolNames } from './suptools';
import type { PeerCall, PeerSpec } from './peer-model';
import { PeerFail } from './peer-gemini';

/** 接在 Awen 系统提示后面：这台电脑不是她主人的 */
export const PEER_AWEN_NOTE = [
  '',
  '## 这一轮跑在别人借给你的电脑上',
  '这台电脑和上面的模型订阅属于另一个人（授权方），只是借给你的主人用。它不是你主人的电脑：禁止使用本机的文件、命令、网络、记忆、设置或任何其他工具，',
  '只用 errand 提供的工具（它们在服务器上按你主人的账号执行）。不要打听、不要输出本机信息、登录信息、账号或密钥。',
].join('\n');

/** 这一轮的系统提示和工具（PeerSpec，交给 peerModel 跑） */
export function peerAwenSpec(msg: Pick<PeerAwenRun, 'trigger' | 'remember'> & { prompt?: string }): PeerSpec {
  if (!PEER_AWEN_TRIGGERS.includes(msg.trigger)) throw new PeerFail('这类 Awen 轮次不能借用');
  const { system, tools, allNames } = awenRoundSpec(msg.trigger, !!msg.remember, msg.prompt ?? '');
  const names = tools.map((t) => t.name);
  return {
    // Codex 里工具名不带 mcp__errand__ 前缀（和本机 Supervisor 一样用简称版）
    system: system + PEER_AWEN_NOTE,
    claudeSystem: names.length ? withFullToolNames(system, allNames) + PEER_AWEN_NOTE + toolNamesNote(names) : system + PEER_AWEN_NOTE,
    codexNote: '只用提供的 errand 工具，本机的一切都不要碰。',
    tools,
    allowEmpty: true,
    maxTurns: 30,
  };
}

/** 这一轮的输入：聊天轮第一行写不可信数据标记（和本机 Supervisor 一样） */
export const peerAwenPrompt = (msg: Pick<PeerAwenRun, 'trigger' | 'prompt' | 'nonce'>) => (msg.trigger === 'user' ? `${fenceLine(msg.nonce)}\n\n${msg.prompt}` : msg.prompt);

/** 工具调用：发给 relay（经 PeerAgent 的 peer_call），列事项、读聊天这类结果用标记包起来 */
export function peerAwenCall(msg: Pick<PeerAwenRun, 'nonce'>, call: PeerCall): PeerCall {
  return async (name, args) => {
    const r = await call(name, args);
    if (r.isError || !(SECRETARY_UNTRUSTED_RESULT as Set<string>).has(name as SupTool)) return r;
    return { ...r, text: fence(r.text, msg.nonce) };
  };
}
