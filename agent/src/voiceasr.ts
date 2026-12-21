// 语音消息转文字：relay 把手机 / 网页录的一段话（webm / mp4 / ogg）发过来，用本机装好的 whisper（和视频旁白同一个常驻进程，
// 见 video.ts）转成文字回给 relay。只在本机识别，不联网；录音用完就删，不留在这台电脑上（原声存在 relay）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findWhisper, transcribe } from './video';

/** 语音消息的提示词：只放用户跟 Awen 说话时常说到的词（帮 whisper 认对专有名词） */
const VOICE_PROMPT = '这是用户发给 Awen 的语音消息，普通话为主。常用词：Awen、事项、待办、备忘录、电脑端、Claude、Codex、Gemini、合并、推送、部署、上线。';
/** 一段语音最多多大（base64 解出来以后） */
const MAX_BYTES = 8 * 1024 * 1024;

const EXT = /^(webm|ogg|mp4|m4a|aac|wav|mp3)$/;

/** 这台电脑能不能转语音（装了 whisper） */
export function voiceAsrReady(): boolean {
  return !!findWhisper();
}

/** 转一段语音，返回文字（没人说话是空串）。没装 whisper、格式不对、太大都抛错 */
export async function transcribeVoice(data: string, ext: string, duration = 60): Promise<string> {
  const w = findWhisper();
  if (!w) throw new Error('这台电脑没装转文字（whisper）');
  const e = String(ext || '').toLowerCase();
  if (!EXT.test(e)) throw new Error('录音格式不对');
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) throw new Error('录音是空的');
  if (buf.length > MAX_BYTES) throw new Error('录音太长');
  const file = path.join(os.tmpdir(), `errand-voice-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${e}`);
  fs.writeFileSync(file, buf);
  try {
    const segs = await transcribe(file, Math.max(1, Math.min(600, Number(duration) || 60)), w, VOICE_PROMPT);
    return segs
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('，')
      .replace(/([。！？，、!?,.])，/g, '$1')
      // 中文里夹的英文标点换成中文的
      .replace(/([一-鿿])[,，]\s*/g, '$1，')
      .replace(/([一-鿿])\?\s*/g, '$1？')
      .replace(/([一-鿿])!\s*/g, '$1！');
  } finally {
    fs.rmSync(file, { force: true });
  }
}
