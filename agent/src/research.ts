// “让 AI 重新调研并推荐”分工（设置 → 按能力分工）：relay 发 research_run，用这台电脑上用户自己的某家模型联网调研，
// 按 shared/routing.ts 的格式交回（research_done），中间报进度（research_progress）。
// - Claude：起一个 Claude Code 进程，只开 WebSearch / WebFetch 和一个提交工具 submit_research，不读写文件、不加载用户设置；
// - OpenAI：调 Responses API（要 API Key），开它自带的 web_search，结构化输出按 RESEARCH_SCHEMA。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AgentToRelay, RelayToAgent } from '../../shared/protocol';
import { RESEARCH_SCHEMA, cleanResearchOutput, researchPrompt, type Avail, type ProviderId, type ResearchOutput, type ResearchStep } from '../../shared/routing';
import type { ClaudeAccounts } from './accounts';
import type { AgentConfig } from './config';
import { openAiAuth } from './providers';

const RESEARCH_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.local/research');
const TIMEOUT_MS = 15 * 60_000;
const CLAUDE_MODEL = 'opus';
/** OpenAI 调研用的型号：config 里 openai.researchModel 指定，否则用 API Key 列表里第一个 gpt 文字型号（列表按新的在前） */
const OPENAI_FALLBACK = 'gpt-5.5';

type Send = (msg: AgentToRelay) => void;
type Progress = (step: ResearchStep) => void;

const SYSTEM = `你在帮 Awen 的用户调研“什么活交给哪个 AI 模型最合适”。只做联网调研，用中文写理由。
不要偏向你自己的公司，拿不准的如实标低可信度。最后必须交结果。`;

const SourceZ = z.object({ title: z.string(), url: z.string(), date: z.string() });
const RecZ = z.object({
  role: z.string().describe('活的 id'),
  model: z.string().describe('模型 id（只能从给的列表里选）'),
  reason: z.string().describe('一句理由，40 字以内'),
  confidence: z.enum(['high', 'mid', 'low']),
  sources: z.array(SourceZ).describe('1–3 个来源'),
});

export class Research {
  private jobs = new Map<string, AbortController>();

  constructor(
    private cfg: AgentConfig,
    private accounts: ClaudeAccounts,
    private send: Send,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  get busy() {
    return this.jobs.size > 0;
  }

  onMessage(msg: Extract<RelayToAgent, { t: 'research_run' | 'research_stop' }>) {
    if (msg.t === 'research_stop') return void this.jobs.get(msg.reqId)?.abort();
    if (this.jobs.has(msg.reqId)) return;
    const abort = new AbortController();
    this.jobs.set(msg.reqId, abort);
    const timer = setTimeout(() => abort.abort(new Error('调研超时')), TIMEOUT_MS);
    const progress: Progress = (step) => this.send({ t: 'research_progress', reqId: msg.reqId, step });
    const av: Avail = { providers: msg.providers?.length ? msg.providers : [msg.provider], lists: msg.lists ?? [] };
    void this.run(msg.provider, av, msg.today, abort.signal, progress)
      .then(({ output, model }) => this.send({ t: 'research_done', reqId: msg.reqId, ok: true, output, model }))
      .catch((err) =>
        this.send({ t: 'research_done', reqId: msg.reqId, ok: false, error: abort.signal.aborted ? (abort.signal.reason instanceof Error && abort.signal.reason.message === '调研超时' ? '调研超时' : '已取消') : String((err as Error)?.message ?? err) }),
      )
      .finally(() => {
        clearTimeout(timer);
        this.jobs.delete(msg.reqId);
      });
  }

  disconnected() {
    for (const a of this.jobs.values()) a.abort();
  }

  run(provider: ProviderId, av: Avail, today: string, signal: AbortSignal, progress: Progress): Promise<{ output: ResearchOutput; model?: string }> {
    const prompt = researchPrompt(av, today);
    return provider === 'openai' ? this.runOpenAi(prompt, av, signal, progress) : this.runClaude(prompt, av, signal, progress);
  }

  private async runClaude(prompt: string, providers: Avail, signal: AbortSignal, progress: Progress) {
    if (this.cfg.claude === false) throw new Error('这台电脑没有开 Claude');
    fs.mkdirSync(RESEARCH_DIR, { recursive: true });
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    signal.addEventListener('abort', onAbort);
    try {
      return await this.accounts.run(CLAUDE_MODEL, abort.signal, async (account, attempt) => {
        let submitted: ResearchOutput | undefined;
        const server = createSdkMcpServer({
          name: 'errand',
          version: '1.0.0',
          alwaysLoad: true,
          tools: [
            tool('submit_research', '提交调研结果（每种活一条推荐）。调研完调用一次。', { summary: z.string().describe('整体一两句话'), recs: z.array(RecZ) }, async (args) => {
              attempt.didWork = true;
              submitted = cleanResearchOutput(args, providers);
              if (!submitted.recs.length) return { content: [{ type: 'text' as const, text: '没有一条有效推荐：role / model 必须用给的 id' }], isError: true };
              return { content: [{ type: 'text' as const, text: `已收到 ${submitted.recs.length} 条` }] };
            }),
          ],
        });
        let model: string | undefined;
        let searched = 0;
        const q = query({
          prompt,
          options: {
            cwd: RESEARCH_DIR,
            env: account.env,
            abortController: abort,
            model: CLAUDE_MODEL,
            systemPrompt: SYSTEM,
            tools: ['WebSearch', 'WebFetch'],
            mcpServers: { errand: server },
            strictMcpConfig: true,
            allowedTools: ['WebSearch', 'WebFetch', 'mcp__errand__submit_research'],
            permissionMode: 'dontAsk',
            settingSources: [],
            persistSession: false,
            maxTurns: 60,
            pathToClaudeCodeExecutable: this.cfg.claudePath,
          },
        });
        progress('search');
        try {
          for await (const m of q) {
            if (!attempt.observe(m)) continue;
            if (m.type === 'system' && m.subtype === 'init') model = m.model;
            if (m.type === 'assistant' && !m.parent_tool_use_id)
              for (const b of m.message.content as { type: string; name?: string }[]) {
                if (b.type !== 'tool_use') continue;
                attempt.didWork = true;
                if (b.name === 'WebFetch' && searched++ === 0) progress('official');
                if (b.name === 'mcp__errand__submit_research') progress('write');
              }
            if (m.type === 'result') break;
          }
        } finally {
          q.close();
        }
        if (!submitted?.recs.length) throw new Error('Claude 没有交回调研结果');
        return { output: submitted, model };
      });
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private async runOpenAi(prompt: string, providers: Avail, signal: AbortSignal, progress: Progress) {
    const { apiKey } = openAiAuth(this.cfg);
    if (!apiKey) throw new Error('OpenAI 联网调研要 API Key（设置 → AI 模型 → 模型账号和额度 → 这台电脑 → 填 API Key）');
    const listed = providers.lists.find((l) => l.source === 'openai_api')?.models.find((m) => m.kind === 'text' && /^gpt-/i.test(m.id) && !/mini|nano/i.test(m.id))?.id;
    const model = this.cfg.openai?.researchModel || listed || OPENAI_FALLBACK;
    progress('search');
    const res = await this.fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        instructions: SYSTEM,
        input: prompt,
        tools: [{ type: 'web_search' }],
        text: { format: { type: 'json_schema', name: 'routing_research', strict: true, schema: RESEARCH_SCHEMA } },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) throw new Error(`OpenAI 调用失败（${res.status}）：${String(body?.error?.message ?? '').slice(0, 200) || res.statusText}`);
    progress('write');
    const text = outputText(body);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('OpenAI 交回的结果不是要求的格式');
    }
    const output = cleanResearchOutput(parsed, providers);
    if (!output.recs.length) throw new Error('OpenAI 没有交回有效的推荐');
    return { output, model: typeof body.model === 'string' ? body.model : model };
  }
}

/** Responses API 的输出文字（output 里 message 的 output_text） */
export function outputText(body: Record<string, any>): string {
  if (typeof body?.output_text === 'string') return body.output_text;
  for (const item of Array.isArray(body?.output) ? body.output : [])
    if (item?.type === 'message') for (const c of Array.isArray(item.content) ? item.content : []) if (c?.type === 'output_text' && typeof c.text === 'string') return c.text;
  return '';
}
