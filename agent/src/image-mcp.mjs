// 美术工人的画图工具（MCP，stdio）：按能力分工里“美术 / 画图”那一行选的 OpenAI 画图型号。
// Claude 工人（runner.ts 的 mcpServers）和 Codex 工人（codexrun.ts 的 -c mcp_servers.*）都用这一个。
// 环境变量：ERRAND_IMAGE_MODEL 型号（原始 ID），ERRAND_IMAGE_CWD 工作目录（图存进 out/images/），
//          ERRAND_SECRETS_DIR（可选）凭据目录；ERRAND_OPENAI_BASE（测试用）接口地址。
//          ERRAND_CODEX_CMD（型号是 codex-image-gen 时）这台电脑 codex 的启动方式 {cmd, pre}，CODEX_HOME（可选）。
// 型号是 codex-image-gen：用 ChatGPT 订阅画，跑一次 codex exec 让它用自带的 image_gen 画、复制到 out/images/（不要 API Key）。
// API Key 从这台电脑的 ~/.errand/secrets/openai.json（设置 → AI 模型 → 模型账号和额度 → 选择这台电脑 里填的）或环境变量 OPENAI_API_KEY 读，不写进任何输出。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const MODEL = process.env.ERRAND_IMAGE_MODEL || '';
const CWD = process.env.ERRAND_IMAGE_CWD || process.cwd();
const BASE = process.env.ERRAND_OPENAI_BASE || 'https://api.openai.com';
const SIZES = ['1024x1024', '1536x1024', '1024x1536', 'auto'];

function apiKey() {
  const dir = process.env.ERRAND_SECRETS_DIR || path.join(process.env.ERRAND_HOME || path.join(os.homedir(), '.errand'), 'secrets');
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'openai.json'), 'utf8'));
    if (typeof j?.apiKey === 'string' && j.apiKey) return j.apiKey;
  } catch {}
  return process.env.OPENAI_API_KEY || '';
}

export function imageFileName(name, now = Date.now()) {
  const base = String(name ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w一-龥-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${base || `image-${now}`}.png`;
}

export const CODEX_IMAGE = 'codex-image-gen';
const SIZE_HINT = { '1024x1024': '方图', '1536x1024': '横图', '1024x1536': '竖图' };

export const isPng = (buf) => buf?.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

/** 订阅画图：codex exec 用自带的 image_gen 画一张，复制到 abs */
export function codexImagePrompt(prompt, size, abs) {
  return `用你自带的画图工具 image_gen 画一张位图（不要写代码画、不要用 SVG）${SIZE_HINT[size] ? `，${SIZE_HINT[size]}` : ''}。画什么：\n${String(prompt).slice(0, 4000)}\n\n画好后把 $CODEX_HOME/generated_images/ 下这次生成的 png 复制到 ${abs}（目录已经建好），不要改别的文件。最后只回一句话：复制好了的路径。`;
}

function generateWithCodex({ prompt, size, name }) {
  let c;
  try {
    c = JSON.parse(process.env.ERRAND_CODEX_CMD || '');
  } catch {}
  if (!c?.cmd) throw new Error('这台电脑找不到 Codex 命令行，用订阅画不了图；改用 SVG / 网页画');
  const rel = path.posix.join('out', 'images', imageFileName(name));
  const abs = path.join(CWD, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const before = fs.existsSync(abs) ? fs.statSync(abs).mtimeMs : 0;
  const args = [...(c.pre ?? []), 'exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-c', 'features.image_generation=true', '-C', CWD, '-'];
  return new Promise((resolve, reject) => {
    const child = spawn(c.cmd, args, { cwd: CWD, env: process.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (d) => (tail = (tail + d).slice(-1500));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill(), 8 * 60_000);
    child.on('error', (e) => (clearTimeout(timer), reject(new Error(`启动 Codex 失败：${e.message}`))));
    child.on('close', (code) => {
      clearTimeout(timer);
      let buf;
      try {
        if (fs.statSync(abs).mtimeMs > before) buf = fs.readFileSync(abs);
      } catch {}
      if (isPng(buf)) return resolve(`已画好（ChatGPT 订阅，Codex 自带的 image_gen），存在 ${rel}。要给用户看就在 report_status 的 deliverables 里写这个路径。`);
      const why = /usage limit|rate limit|quota/i.test(tail) ? 'ChatGPT 订阅的额度用完了，过一阵再画' : `Codex 没画出图（退出码 ${code}）：${tail.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`;
      reject(new Error(`${why}；改用 SVG / 网页画`));
    });
    child.stdin.end(codexImagePrompt(prompt, size, abs));
  });
}

async function generate({ prompt, size, name }) {
  if (MODEL === CODEX_IMAGE) return generateWithCodex({ prompt, size, name });
  const key = apiKey();
  if (!key) throw new Error('这台电脑没有 OpenAI API Key（设置 → AI 模型 → 模型账号和额度 → 选择这台电脑 里填），画不了图；改用 SVG / 网页画');
  if (!MODEL) throw new Error('没有指定画图型号');
  const res = await fetch(`${BASE}/v1/images/generations`, {
    method: 'POST',
    signal: AbortSignal.timeout(5 * 60_000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, prompt: String(prompt).slice(0, 4000), n: 1, ...(size && size !== 'auto' ? { size } : {}), ...(/^dall-e/i.test(MODEL) ? { response_format: 'b64_json' } : {}) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = String(body?.error?.message ?? res.statusText ?? '').slice(0, 300);
    throw new Error(`画图失败（${res.status}）：${/quota|billing/i.test(m) ? 'OpenAI 账户没有余额，先去 Billing 充值' : m}`);
  }
  const item = Array.isArray(body.data) ? body.data[0] : undefined;
  let buf;
  if (typeof item?.b64_json === 'string') buf = Buffer.from(item.b64_json, 'base64');
  else if (typeof item?.url === 'string') buf = Buffer.from(await (await fetch(item.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
  if (!buf?.length) throw new Error('画图接口没有返回图片');
  const rel = path.posix.join('out', 'images', imageFileName(name));
  const abs = path.join(CWD, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf);
  return `已画好（${MODEL}），存在 ${rel}${item?.revised_prompt ? `；实际提示词：${String(item.revised_prompt).slice(0, 300)}` : ''}。要给用户看就在 report_status 的 deliverables 里写这个路径。`;
}

const TOOL = {
  name: 'generate_image',
  description: `用 ${MODEL === CODEX_IMAGE ? 'ChatGPT 订阅（Codex 自带的画图工具）' : `OpenAI 画图型号 ${MODEL || '（未指定）'}`} 画一张图（按用户在“按能力分工”里给美术定的型号），存到工作目录的 out/images/ 下，返回路径。角色、图标、插图、概念图都用它；要透明背景、矢量图的仍可自己写 SVG。`,
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '画什么：主体、风格、构图、颜色、文字（尽量具体，英文或中文都行）' },
      size: { type: 'string', enum: SIZES, description: '尺寸：方图 1024x1024、横图 1536x1024、竖图 1024x1536，默认 auto' },
      name: { type: 'string', description: '文件名（不含目录和扩展名，比如 hero-idle）' },
    },
    required: ['prompt'],
  },
};

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function fail(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg ?? {};
  if (id === undefined) return; // 通知
  try {
    if (method === 'initialize') return reply(id, { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'errand-image', version: '1.0.0' } });
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools: [TOOL] });
    if (method === 'tools/call') {
      if (params?.name !== 'generate_image') return fail(id, -32602, '没有这个工具');
      try {
        return reply(id, { content: [{ type: 'text', text: await generate(params.arguments ?? {}) }] });
      } catch (err) {
        return reply(id, { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true });
      }
    }
    fail(id, -32601, `不支持 ${method}`);
  } catch (err) {
    fail(id, -32603, String(err?.message ?? err));
  }
});
