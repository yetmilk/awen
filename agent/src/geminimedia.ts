// Gemini (agy) 执行器媒体防超限与超限自愈切线程工具：
// 1. 事前：向本轮临时 --add-dir 的 .agents/hooks.json 合并写入 errand-media PreToolUse 钩子（media-guard-hook.mjs），
//    只在 read_file / view_file 读取大图时自动生成压缩预览版，不动原文件，防止多图长会话撑爆 24MB 预算；
//    同时提供 compressSupImage 给 Awen 主聊天（leadgemini.ts / agyacp.ts）压缩入参大图。
// 2. 事后：识别 mediaresolve / inline media budget exceeded 锁死报错，拼出简短交接提示供自动切新线程无缝续跑。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMediaBudgetError, terminalMediaBudgetError } from '../../shared/gemini';
import type { SupImage } from '../../shared/protocol';
import { nodeBin } from './nodeenv';
import { findFfmpeg } from './preview';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GEMINI_MEDIA_HOOK = path.join(HERE, 'media-guard-hook.mjs');

/** 触发自动切新线程续跑时给用户看的时间线提示 */
export const MEDIA_HANDOFF_NOTICE = '会话里的历史图片累计超过 Gemini 24MB 上限，已自动带短交接切到新线程继续处理';

/** 从各报错通道中识别媒体预算超限锁死错误（显式错误优先，普通回复文本严格匹配系统终止提示） */
export function mediaBudgetError(o: { error?: string; last?: string; errTail?: string }): string | undefined {
  if (isMediaBudgetError(o.error)) return o.error!.trim();
  if (isMediaBudgetError(o.errTail)) return o.errTail!.trim();
  if (terminalMediaBudgetError(o.last)) return o.last!.trim();
  return undefined;
}

/**
 * 在临时目录 dir/.agents/hooks.json 中合并写入 errand-media 的 PreToolUse 钩子（只匹配 read_file / view_file）。
 * 若已存在 errand-readonly 等其他钩子会原样保留；返回 dir 供 --add-dir 使用。
 */
export function installGeminiMediaHook(dir: string, hookScript = GEMINI_MEDIA_HOOK): string {
  const agentsDir = path.join(dir, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const hooksFile = path.join(agentsDir, 'hooks.json');
  let hooks: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) hooks = parsed as Record<string, unknown>;
  } catch {}
  const ff = findFfmpeg();
  const ffArg = ff ? ` --ffmpeg ${JSON.stringify(ff)}` : '';
  const command = `${JSON.stringify(nodeBin())} ${JSON.stringify(hookScript)}${ffArg}`;
  hooks['errand-media'] = {
    PreToolUse: [
      { matcher: 'read_file', hooks: [{ type: 'command', command, timeout: 20 }] },
      { matcher: 'view_file', hooks: [{ type: 'command', command, timeout: 20 }] },
    ],
  };
  fs.writeFileSync(hooksFile, JSON.stringify(hooks, null, 2));
  return dir;
}

/** 构造切新线程后的短交接提示，保留近期记录、本轮已完成工具和中途插话 */
export function buildMediaHandoffPrompt(o: { freshPrompt: string; turnTools?: readonly string[]; steeredTexts?: readonly string[] }): string {
  const lines = [
    '【系统短交接：原会话因累计图片超过 Gemini 24MB 媒体上限已自动切到新线程，仍属同一事项】',
    '- 下方近期记录仅供文字上下文参考，已完成的操作不要重做，不要重新读取不再需要的历史旧图。',
    '- 如需查看截图或大图，优先读压缩预览图（控制单张体积），避免再次触发 24MB 上限。',
  ];
  const tools = (o.turnTools ?? []).filter(Boolean).slice(-15);
  if (tools.length) lines.push(`- 切线程前本轮刚执行过的步骤（请核对后只继续未完成部分）：${tools.join('；')}`);
  const steers = (o.steeredTexts ?? []).map((s) => s.trim()).filter(Boolean);
  if (steers.length) lines.push(`- 切线程前用户中途补充的消息：\n${steers.map((s) => `  > ${s}`).join('\n')}`);
  return `${lines.join('\n')}\n\n${o.freshPrompt}`;
}

const SUP_IMG_COMPRESS_MIN = 400 * 1024;
const SUP_IMG_SIDE = 1568;

/** Awen 主聊天传入 agy 的大图落盘前先压缩成清晰 JPEG，避免多轮对话迅速撑爆 24MB */
export function writeCompressedSupImage(img: SupImage, dir: string, baseName: string): string | undefined {
  if (!img || typeof img.data !== 'string' || !/^image\/(jpeg|png|gif|webp)$/.test(img.mediaType)) return undefined;
  const raw = Buffer.from(img.data, 'base64');
  const ext = img.mediaType.split('/')[1].replace('jpeg', 'jpg');
  const out = path.join(dir, `${baseName}.${ext}`);
  if (raw.length <= SUP_IMG_COMPRESS_MIN || img.mediaType === 'image/gif') {
    fs.writeFileSync(out, raw);
    return out;
  }
  const tmpSrc = path.join(dir, `.src-${crypto.randomBytes(4).toString('hex')}.${ext}`);
  const jpgOut = path.join(dir, `${baseName}.jpg`);
  try {
    fs.writeFileSync(tmpSrc, raw);
    const ff = findFfmpeg();
    const ways: [string, string[]][] = [];
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      ways.push(['/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(SUP_IMG_SIDE), tmpSrc, '--out', jpgOut]]);
    }
    if (ff) {
      ways.push([ff, ['-y', '-loglevel', 'error', '-i', tmpSrc, '-vf', `scale='min(${SUP_IMG_SIDE},iw)':'min(${SUP_IMG_SIDE},ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', '5', jpgOut]]);
    }
    for (const [cmd, args] of ways) {
      const r = spawnSync(cmd, args, { windowsHide: true, timeout: 15_000, stdio: 'ignore' });
      if (r.status === 0 && fs.existsSync(jpgOut)) {
        const sz = fs.statSync(jpgOut).size;
        if (sz > 0 && sz < raw.length * 0.9) return jpgOut;
        fs.rmSync(jpgOut, { force: true });
      }
    }
  } catch {
    fs.rmSync(jpgOut, { force: true });
  } finally {
    fs.rmSync(tmpSrc, { force: true });
  }
  fs.writeFileSync(out, raw);
  return out;
}
