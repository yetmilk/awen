// Codex 工人：按能力分工把活交给 OpenAI 的型号时（run 的 model 是 OpenAI 型号），用这台电脑的 Codex 命令行跑一轮，
// 把它的事件（codex exec --json 的 JSONL）换成 Awen 的时间线事件，最后的结论按 --output-schema 交回，变成 report（和 Claude 工人的 report_status 一样）。
// - 续聊：thread_id 当作 claudeSessionId 存（claudeAccountId 记 'codex'），下一轮 codex exec … resume <thread_id>。
// - 鉴权：Codex 自己的登录（ChatGPT 订阅，~/.codex/auth.json）；没登录、只有 API Key 时把 Key 作为 CODEX_API_KEY 给 codex 进程。
// - 美术：带 imageModel 时挂上 generate_image（image-mcp.mjs）；画图型号是 codex-image-gen（订阅画图）时不挂，直接用 Codex 自带的 image_gen。
// 工作目录、快照、内存保护都在 runner.ts 里照旧做，这里只管跑这一轮。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReportStatus, SessionEventBody, SessionState } from '../../shared/protocol';
import { CODEX_IMAGE, providerOf } from '../../shared/routing';
import { codexEffort, type EffortLevel } from '../../shared/effort';
import type { AgentConfig } from './config';
import { codexEnv, findCodex, type CodexCmd } from './codex';
import { openAiAuth } from './providers';

export const CODEX_ACCOUNT = 'codex';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const IMAGE_MCP = path.join(HERE, 'image-mcp.mjs');

/** 这个型号要交给 Codex 跑 */
export const isCodexModel = (model: string | undefined) => !!model && providerOf(model) === 'openai';

/** 让 Codex 自带的画图工具一定开着（默认就开；不认识的配置 Codex 只是忽略） */
export const IMAGE_FEATURE_ARGS = ['-c', 'features.image_generation=true'];

/**
 * 画图工具的启动方式（Claude 工人用 mcpServers，Codex 工人用 -c mcp_servers.*）。
 * 画图型号是 codex-image-gen 时，generate_image 改成调这台电脑的 codex exec 用订阅画（要传 cfg 才找得到 codex）。
 */
export function imageMcp(imageModel: string, cwd: string, cfg?: AgentConfig) {
  const codex = imageModel === CODEX_IMAGE && cfg ? findCodex(cfg) : undefined;
  const home = cfg ? codexEnv(cfg).CODEX_HOME : undefined;
  return {
    command: process.execPath,
    args: [IMAGE_MCP],
    env: {
      ERRAND_IMAGE_MODEL: imageModel,
      ERRAND_IMAGE_CWD: cwd,
      ...(process.env.ERRAND_SECRETS_DIR ? { ERRAND_SECRETS_DIR: process.env.ERRAND_SECRETS_DIR } : {}),
      ...(process.env.ERRAND_HOME ? { ERRAND_HOME: process.env.ERRAND_HOME } : {}),
      ...(process.env.ERRAND_OPENAI_BASE ? { ERRAND_OPENAI_BASE: process.env.ERRAND_OPENAI_BASE } : {}),
      ...(codex ? { ERRAND_CODEX_CMD: JSON.stringify(codex) } : {}),
      ...(codex && home ? { CODEX_HOME: home } : {}),
    },
  };
}

/** 最后一条消息的格式（--output-schema；OpenAI 的严格模式要求每个字段都写，没有的填 null / 空数组） */
export const CODEX_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'message', 'options', 'tests', 'commit', 'deliverables'],
  properties: {
    status: { type: 'string', enum: ['done', 'needs_decision', 'blocked', 'waiting'] },
    message: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    tests: { type: ['string', 'null'] },
    commit: { type: ['string', 'null'] },
    deliverables: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const CODEX_NOTE = `
你是 Awen 派来干活的工人（用户通过手机远程看结果，看不到终端，也没法中途回答你）。
- 小的决策按合理的默认做法继续，在最后的总结里说明；只有真正需要用户拍板时才用 needs_decision。
- 只改当前工作目录里的文件，不要切换 git 分支；除非任务明确要求，不要 git push、合并、部署。
- 结束时最后一条消息只输出一个 JSON（格式已规定）：status 是 done 做完了 / needs_decision 需要用户决定（options 给 2–4 个选项）/ blocked 卡住了 / waiting 在等外部的事；
  message 用中文一两句话说做了什么或缺什么；跑了测试 tests 写一句结果，否则 null；提交了 commit 写 sha，否则 null；
  deliverables 列出要给用户看的图片 / 交互稿（工作目录里的相对路径），没有就空数组。
- 交互稿（单文件 HTML 可点原型）按功能实际会出现的端画：只在手机用的画手机竖屏（390 宽），只在电脑用的画电脑端（1280 宽，<head> 里写 <meta name="errand-viewport" content="desktop">）；手机电脑都用的同一方案交两份，标题以“·手机”“·电脑”结尾，各按那一端真实布局画，不要互相放大缩小（用户明确只要一种时只交一种）；画已有产品的界面先看前端代码里那一端的真实布局，Awen 自己的界面照 errand 仓库 docs/artifact-desktop.md 和骨架 docs/artifact-desktop-skeleton.html。`;

/** 美术活的说明：订阅画图用 Codex 自带的 image_gen（图先存在 $CODEX_HOME/generated_images/，要复制进工作目录），否则用 generate_image */
export function artNote(imageModel: string | undefined): string {
  if (!imageModel) return '';
  if (imageModel === CODEX_IMAGE)
    return `\n- 这是美术活：用你自带的画图工具 image_gen 画位图（ChatGPT 订阅就能用，不要 API Key，不要用代码 / SVG 代替）。每张图调用一次；画好后把 $CODEX_HOME/generated_images/ 下这次生成的 png 复制到工作目录的 out/images/<英文短名>.png，再把这个相对路径写进 deliverables。`;
  return `\n- 这是美术活：用 generate_image 工具画图（型号 ${imageModel}），画好的图写进 deliverables。`;
}

export interface CodexTurn {
  cfg: AgentConfig;
  cwd: string;
  model: string;
  prompt: string;
  /** 上一轮的 thread_id（续聊） */
  resume?: string;
  imageModel?: string;
  /** 用户选的推理强度（-c model_reasoning_effort） */
  effort?: EffortLevel;
  /** 追加给工人的说明（项目规则、worktree 说明等） */
  note?: string;
  signal: AbortSignal;
  emit: (e: SessionEventBody) => void;
  /** 测试用 */
  cmd?: CodexCmd;
}

const MAX_OUT = 4000;
const clip = (s: unknown, n = MAX_OUT) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}\n…（共 ${t.length} 字）` : t;
};
const tomlStr = (s: string) => JSON.stringify(s);

/** codex exec 的参数 */
export function codexArgs(t: Pick<CodexTurn, 'cwd' | 'model' | 'resume' | 'imageModel' | 'effort'>, schemaFile: string): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-C', t.cwd, '-m', t.model, '--output-schema', schemaFile];
  // 用户选的推理强度（不选跟随 Codex 自己的 config）
  if (t.effort) args.push('-c', `model_reasoning_effort="${codexEffort(t.effort)}"`);
  if (t.imageModel === CODEX_IMAGE) args.push(...IMAGE_FEATURE_ARGS);
  else if (t.imageModel) {
    const m = imageMcp(t.imageModel, t.cwd);
    args.push('-c', `mcp_servers.errand_image.command=${tomlStr(m.command)}`, '-c', `mcp_servers.errand_image.args=[${m.args.map(tomlStr).join(',')}]`);
    for (const [k, v] of Object.entries(m.env)) args.push('-c', `mcp_servers.errand_image.env.${k}=${tomlStr(v)}`);
  }
  if (t.resume) args.push('resume', t.resume);
  args.push('-');
  return args;
}

/** 解析最后的 JSON 结论 */
export function parseFinal(text: string): Extract<SessionEventBody, { kind: 'report' }> | undefined {
  const m = text.trim().match(/\{[\s\S]*\}$/);
  if (!m) return;
  try {
    const j = JSON.parse(m[0]);
    const status = ['done', 'needs_decision', 'blocked', 'waiting'].includes(j.status) ? (j.status as ReportStatus) : undefined;
    const msg = String(j.message ?? '').trim().slice(0, 500);
    if (!status || !msg) return;
    const opts = Array.isArray(j.options) ? j.options.map((o: unknown) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 4) : [];
    const commit = typeof j.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(j.commit.trim()) ? j.commit.trim().toLowerCase() : undefined;
    const tests = typeof j.tests === 'string' && j.tests.trim() ? j.tests.trim().slice(0, 300) : undefined;
    // needs_decision 选项不够：当成卡住了，让用户看见原话
    const st: ReportStatus = status === 'needs_decision' && opts.length < 2 ? 'blocked' : status;
    return { kind: 'report', status: st, text: msg, ...(st === 'needs_decision' ? { options: opts } : {}), ...(commit ? { commit } : {}), ...(tests ? { tests } : {}) };
  } catch {
    return;
  }
}

/** 一行 JSONL 事件 → 时间线事件 */
export function mapCodexEvent(ev: any, model: string, emit: (e: SessionEventBody) => void, st: { thread?: string; last?: string; error?: string; usage?: any }) {
  switch (ev?.type) {
    case 'thread.started':
      st.thread = String(ev.thread_id ?? '');
      if (st.thread) emit({ kind: 'init', claudeSessionId: st.thread, claudeAccountId: CODEX_ACCOUNT, model });
      return;
    case 'item.started':
    case 'item.updated':
    case 'item.completed': {
      const it = ev.item ?? {};
      const id = String(it.id ?? '');
      const done = ev.type === 'item.completed';
      switch (it.type) {
        case 'agent_message':
          if (done && typeof it.text === 'string' && it.text.trim()) {
            st.last = it.text;
            if (!parseFinal(it.text)) emit({ kind: 'text', text: it.text });
          }
          return;
        case 'command_execution':
          if (ev.type === 'item.started') emit({ kind: 'tool', id, name: 'Bash', input: { command: clip(it.command, 2000) } });
          else if (done) emit({ kind: 'tool_result', id, ok: it.exit_code === 0 || it.status === 'completed', output: clip(it.aggregated_output) });
          return;
        case 'file_change':
          if (done)
            for (const [i, c] of (Array.isArray(it.changes) ? it.changes : []).entries()) {
              emit({ kind: 'tool', id: `${id}-${i}`, name: c?.kind === 'add' ? 'Write' : 'Edit', input: { file_path: String(c?.path ?? '') } });
              emit({ kind: 'tool_result', id: `${id}-${i}`, ok: it.status !== 'failed', output: `${c?.kind ?? 'update'} ${c?.path ?? ''}` });
            }
          return;
        case 'mcp_tool_call':
          if (ev.type === 'item.started') emit({ kind: 'tool', id, name: `mcp__${it.server ?? ''}__${it.tool ?? ''}`, input: (it.arguments && typeof it.arguments === 'object' ? it.arguments : {}) as Record<string, unknown> });
          else if (done) emit({ kind: 'tool_result', id, ok: it.status !== 'failed', output: clip(typeof it.result === 'string' ? it.result : JSON.stringify(it.result ?? it.error ?? '')) });
          return;
        case 'web_search':
          if (done) emit({ kind: 'tool', id, name: 'WebSearch', input: { query: String(it.query ?? '') } });
          return;
        case 'error':
          if (done) emit({ kind: 'notice', text: `Codex：${clip(it.message, 500)}` });
          return;
      }
      return;
    }
    case 'turn.completed':
      st.usage = ev.usage;
      return;
    case 'turn.failed':
      st.error = String(ev.error?.message ?? 'Codex 这一轮失败了');
      return;
    case 'error':
      st.error = String(ev.message ?? 'Codex 出错了');
      return;
  }
}

/** 跑一轮；返回最终状态 */
export async function runCodexTurn(t: CodexTurn): Promise<SessionState> {
  const cmd = t.cmd ?? findCodex(t.cfg);
  if (!cmd) throw new Error('这台电脑没装 Codex（设置 → 模型账号 → 这台电脑 → 在电脑上安装 Codex），按分工交给 ChatGPT 的活跑不了');
  const auth = openAiAuth(t.cfg);
  if (!auth.chatgpt && !auth.apiKey) throw new Error('这台电脑的 Codex 没登录 ChatGPT，也没有 OpenAI API Key（设置 → 模型账号 里接入）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-codex-'));
  const schemaFile = path.join(tmp, 'report.schema.json');
  fs.writeFileSync(schemaFile, JSON.stringify(CODEX_REPORT_SCHEMA));
  const started = Date.now();
  const st: { thread?: string; last?: string; error?: string; usage?: any } = {};
  try {
    const env = codexEnv(t.cfg, !auth.chatgpt && auth.apiKey ? { CODEX_API_KEY: auth.apiKey } : {});
    const child = spawn(cmd.cmd, [...cmd.pre, ...codexArgs(t, schemaFile)], { cwd: t.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => child.kill();
    t.signal.addEventListener('abort', kill);
    child.stdin.end(`${t.resume ? '' : `${CODEX_NOTE}${t.note ? `\n${t.note}` : ''}${artNote(t.imageModel)}\n\n---\n`}${t.prompt}`);
    let buf = '';
    let errTail = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          mapCodexEvent(JSON.parse(line), t.model, t.emit, st);
        } catch {}
      }
    });
    child.stderr.on('data', (d: Buffer) => (errTail = (errTail + d.toString('utf8')).slice(-2000)));
    const code: number | null = await new Promise((resolve, reject) => {
      child.once('error', (e) => reject(new Error(`启动 Codex 失败：${e.message}`)));
      child.once('close', resolve);
    });
    t.signal.removeEventListener('abort', kill);
    if (t.signal.aborted) return 'stopped';
    const report = st.last ? parseFinal(st.last) : undefined;
    if (report) t.emit(report);
    const ok = code === 0 && !st.error;
    t.emit({ kind: 'result', ok, summary: report?.text ?? st.last ?? st.error ?? (errTail.trim().split('\n').slice(-3).join(' ') || `Codex 退出（${code}）`), durationMs: Date.now() - started, turns: 1 });
    if (!ok) {
      const why = st.error ?? (errTail.trim().split('\n').slice(-3).join(' ').slice(0, 300) || `Codex 退出（${code}）`);
      t.emit({ kind: 'error', message: /not logged in|401|unauthorized/i.test(why) ? `Codex 登录失效：${why}（设置 → 模型账号 里重新登录）` : why });
      return 'error';
    }
    return 'idle';
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
