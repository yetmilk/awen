// 语音通话实时流式分句：
// - VoiceChunker：把模型流式吐出的文本增量实时切成适合立刻朗读的语义段（首句尽量短小，遇到句末标点或 ≥9 字遇逗号就发；后续按句末标点发），
//   跳过代码块、纯 JSON 对象，避免把内部结构念出来。
// - PostMessageJsonStreamer：针对 Claude 流式调用 post_message 工具时的 input_json_delta，增量提取 title / detail 字段喂给 VoiceChunker，
//   不等整个工具参数生成完就能先播第一句。

const READABLE = /[\p{L}\p{N}]/u;
const SENT_END = /[。！？!?；;\n]/;
const SOFT_END = /[，,、：:]/;

export class VoiceChunker {
  private buf = '';
  private seq = 0;
  private inCode = false;
  private fenceCarry = '';
  private skipJson = false;
  private started = false;

  constructor(private emit: (seq: number, text: string) => void) {}

  get emitted(): number {
    return this.seq;
  }

  /** 喂入一段增量文本 */
  push(delta: string): void {
    if (!delta) return;
    let text = this.fenceCarry + delta;
    this.fenceCarry = '';
    while (text.length) {
      const idx = text.indexOf('```');
      if (idx >= 0) {
        const before = text.slice(0, idx);
        if (!this.inCode && before) this.append(before);
        this.inCode = !this.inCode;
        text = text.slice(idx + 3);
        if (this.inCode) {
          const nl = text.indexOf('\n');
          text = nl >= 0 ? text.slice(nl + 1) : '';
        }
        continue;
      }
      if (text.endsWith('``')) {
        this.fenceCarry = '``';
        text = text.slice(0, -2);
      } else if (text.endsWith('`')) {
        this.fenceCarry = '`';
        text = text.slice(0, -1);
      }
      if (!this.inCode && text) this.append(text);
      break;
    }
  }

  /** 强制切分边界（例如 post_message 的 title 结束、准备输出 detail） */
  boundary(): void {
    if (this.fenceCarry && !this.inCode) {
      this.append(this.fenceCarry);
      this.fenceCarry = '';
    }
    this.flushBuf();
  }

  /** 本轮结束，把剩余有效文本全部发出 */
  flush(): void {
    this.boundary();
  }

  private append(s: string): void {
    if (this.skipJson) return;
    this.buf += s;
    if (!this.started) {
      const trimmed = this.buf.trimStart();
      if (!trimmed) return;
      this.started = true;
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        this.skipJson = true;
        this.buf = '';
        return;
      }
    }
    this.drain();
  }

  private drain(): void {
    while (this.buf.length) {
      const isFirst = this.seq === 0;
      const minSent = isFirst ? 4 : 10;
      const softAt = isFirst ? 9 : 32;
      const hardAt = isFirst ? 24 : 64;

      let cut = -1;
      for (let i = 0; i < this.buf.length; i++) {
        const ch = this.buf[i];
        if (SENT_END.test(ch)) {
          const sub = this.buf.slice(0, i + 1).trim();
          if (sub.length >= minSent && READABLE.test(sub)) {
            cut = i + 1;
            break;
          }
        }
        if (i + 1 >= softAt && SOFT_END.test(ch)) {
          const sub = this.buf.slice(0, i + 1).trim();
          if (READABLE.test(sub)) {
            cut = i + 1;
            break;
          }
        }
      }
      if (cut < 0 && this.buf.length >= hardAt) {
        cut = hardAt;
      }
      if (cut < 0) break;
      const chunk = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (chunk && READABLE.test(chunk)) {
        this.seq++;
        this.emit(this.seq, chunk);
      }
    }
  }

  private flushBuf(): void {
    const rest = this.buf.trim();
    this.buf = '';
    if (rest && READABLE.test(rest)) {
      this.seq++;
      this.emit(this.seq, rest);
    }
  }
}

/**
 * 增量解析 post_message 工具调用的 JSON 参数，实时把 "title" 和 "detail" 字符串内容喂给 VoiceChunker。
 * 只关心顶层对象的 "title" / "detail" 字符串字段，容错各种空白与转义（\n、\"、\uXXXX）。
 */
export class PostMessageJsonStreamer {
  private depth = 0;
  private inStr = false;
  private esc = false;
  private uni: string | null = null;
  private curStr = '';
  private phase: 'key' | 'colon' | 'val' = 'key';
  private curKey = '';
  private streamingField: '' | 'title' | 'detail' = '';

  constructor(private chunker: VoiceChunker) {}

  push(jsonDelta: string): void {
    for (let i = 0; i < jsonDelta.length; i++) {
      const ch = jsonDelta[i];
      if (this.inStr) {
        if (this.uni !== null) {
          this.uni += ch;
          if (this.uni.length === 4) {
            const code = parseInt(this.uni, 16);
            this.onStrChar(Number.isFinite(code) ? String.fromCharCode(code) : '');
            this.uni = null;
          }
          continue;
        }
        if (this.esc) {
          this.esc = false;
          if (ch === 'u') {
            this.uni = '';
            continue;
          }
          const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', n: '\n', r: '', t: ' ', b: '', f: '' };
          this.onStrChar(map[ch] ?? ch);
          continue;
        }
        if (ch === '\\') {
          this.esc = true;
          continue;
        }
        if (ch === '"') {
          this.inStr = false;
          if (this.depth === 1 && this.phase === 'key') {
            this.curKey = this.curStr;
            this.phase = 'colon';
          } else if (this.depth === 1 && this.phase === 'val') {
            if (this.streamingField === 'title' || this.streamingField === 'detail') {
              this.chunker.boundary();
            }
            this.streamingField = '';
          }
          this.curStr = '';
          continue;
        }
        this.onStrChar(ch);
        continue;
      }

      if (ch === '"') {
        this.inStr = true;
        this.curStr = '';
        if (this.depth === 1 && this.phase === 'val' && (this.curKey === 'title' || this.curKey === 'detail')) {
          this.streamingField = this.curKey;
        }
        continue;
      }
      if (ch === '{' || ch === '[') {
        this.depth++;
        if (this.depth === 1 && ch === '{') this.phase = 'key';
        continue;
      }
      if (ch === '}' || ch === ']') {
        this.depth = Math.max(0, this.depth - 1);
        continue;
      }
      if (this.depth === 1) {
        if (ch === ':' && this.phase === 'colon') this.phase = 'val';
        else if (ch === ',' && this.phase === 'val') {
          this.phase = 'key';
          this.curKey = '';
          this.streamingField = '';
        }
      }
    }
  }

  private onStrChar(c: string): void {
    if (!c) return;
    if (this.streamingField) {
      this.chunker.push(c);
    } else if (this.depth === 1 && this.phase === 'key' && this.curStr.length < 64) {
      this.curStr += c;
    }
  }
}
