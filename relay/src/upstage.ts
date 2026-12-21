// 手机上传“收完就回”：relay 把文件先存到自己的磁盘（data/uploads/staging），一收完就把电脑上的保存路径回给手机，
// 发送按钮马上能点；转给电脑、视频分析在后台做（边收边转，收完不用再等）。
//
// 保证电脑用到附件时文件已经在：消息发给电脑之前（工人开始一轮、插话、秘书 / 负责 AI 开轮、复制给别的电脑）先 settle()，
// 等这条消息里提到的附件转完（视频还要等分析完，把附件行换成带时间线的那一行）；转失败的自动重试，
// 最后还是失败才在消息末尾写明“附件没能传到电脑”。relay 重启：收完的文件和清单都在磁盘上，启动时接着转。
//
// 电脑端要支持 upload_dest（照 relay 定的路径存）；旧版电脑端照旧走 server.ts 里“等电脑存好再回”的老路。
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { UploadChunkHeader, UploadResult } from '../../shared/protocol';
import { ATT_MARK, parseAttachments } from '../../shared/attachments';

export const STAGE_CHUNK = 1024 * 1024;

export interface StageCfg {
  /** 发完最后一段后等电脑回复最多多久（视频要分析，按大小再加） */
  replyMs: number;
  /** 电脑断开多久算这次转失败（电脑重连后会补发回复，短暂断开不算） */
  reconnectMs: number;
  /** 一个文件最多转几次 */
  maxTries: number;
  /** 收完以后最多折腾多久，还没转成就放弃 */
  giveUpMs: number;
  /** 重试前等多久（第 n 次失败后用第 n 个，超出用最后一个） */
  backoffMs: number[];
  /** 暂存文件总共最多占多少（超了就走老路：不暂存、等电脑存好再回） */
  totalMax: number;
  /** 磁盘至少留多少空闲 */
  diskReserve: number;
}

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
export const STAGE_CFG: StageCfg = {
  replyMs: num(process.env.STAGE_REPLY_MS, 180_000),
  reconnectMs: num(process.env.UPLOAD_RECONNECT_MS, 45_000),
  maxTries: num(process.env.STAGE_MAX_TRIES, 6),
  giveUpMs: num(process.env.STAGE_GIVEUP_MS, 30 * 60_000),
  backoffMs: (process.env.STAGE_BACKOFF_MS ?? '2000,5000,15000,30000,60000').split(',').map(Number),
  totalMax: num(process.env.STAGE_TOTAL_MAX, 2 * 1024 ** 3),
  diskReserve: num(process.env.STAGE_DISK_RESERVE, 1024 ** 3),
};

/** 一条等附件转到电脑的消息 */
export interface Gate {
  sid: string;
  tok: string;
  text: string;
  source?: string;
  at: number;
}

export interface StageDeps {
  /** 发一段给电脑（电脑不在线、连接断了就抛错；积压太多时自己等一等） */
  sendChunk(machineKey: string, header: UploadChunkHeader, body: Buffer): Promise<void>;
  isOnline(machineKey: string): boolean;
  machineName(machineKey: string): string;
  /** 电脑存好了（视频分析完了）：登记帧、时间线等 */
  onDone(s: Staged, r: UploadResult): void;
  log(line: string): void;
}

export interface Staged {
  id: string;
  acc: string;
  uid: string;
  /** 电脑上的完整路径（回给手机的就是它） */
  path: string;
  /** 上传目录下的相对路径（发给电脑的 dest） */
  dest: string;
  name: string;
  kind: 'image' | 'video' | 'other';
  machineKey: string;
  projectId: string;
  /** relay 上的暂存文件 */
  file: string;
  written: number;
  size?: number;
  received: boolean;
  state: 'receiving' | 'pushing' | 'analyzing' | 'done' | 'failed';
  tries: number;
  error?: string;
  result?: UploadResult;
  t: { start: number; recv?: number; firstSent?: number; lastSent?: number; reply?: number; analyzeMs?: number };
  ready: Promise<UploadResult>;
}

interface Inner extends Staged {
  resolve: (r: UploadResult) => void;
  reject: (e: Error) => void;
  wake: (() => void)[];
  /** 这一次转发收到了电脑的失败回复 / 被放弃 */
  attemptErr?: Error;
  replyWait?: { reqId: string; resolve: (r: UploadResult) => void; reject: (e: Error) => void };
  /** 正在进行的这次转发 */
  curReq?: string;
  /** 收完以后失败了几次（到 maxTries 就放弃；收完前的失败不算） */
  fails?: number;
  reqIds: Set<string>;
  wfd?: number;
}

const secs = (ms: number | undefined) => (ms == null || !Number.isFinite(ms) ? '-' : `${(Math.max(0, ms) / 1000).toFixed(1)}s`);
const mb = (n: number | undefined) => `${((n ?? 0) / 1048576).toFixed(2)}MB`;
/** 已经有结果了（成功或放弃）。写成函数：后台随时会改 state，免得 TS 按前面的判断收窄类型 */
const over = (s: Staged): boolean => s.state === 'done' || s.state === 'failed';

/** 文件名只留安全字符（和电脑端 upload.ts 的 safeName 一样），保留扩展名 */
export function safeUploadName(name: string): string {
  const base = path.basename(String(name || 'file')).replace(/[^\w.\-一-鿿]+/g, '_');
  const ext = path.extname(base).slice(0, 10);
  const stem = base.slice(0, base.length - ext.length).slice(0, 50) || 'file';
  return stem + ext.toLowerCase();
}

/** 电脑上的保存位置：上传目录 + 日期 / 时分秒-uid-文件名（tz：账号时区，日期和电脑上看到的一致） */
export function destFor(uploadDir: string, name: string, uid: string, now: number, tz: string): { dest: string; path: string } {
  let day: string;
  let hms: string;
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(now))
        .map((x) => [x.type, x.value]),
    );
    day = `${p.year}-${p.month}-${p.day}`;
    hms = `${p.hour}${p.minute}${p.second}`;
  } catch {
    const d = new Date(now);
    day = d.toISOString().slice(0, 10);
    hms = d.toISOString().slice(11, 19).replace(/:/g, '');
  }
  const tag = uid.replace(/[^\w]/g, '').slice(-8) || crypto.randomBytes(4).toString('hex');
  const file = `${hms}-${tag}-${safeUploadName(name)}`;
  const win = /^[A-Za-z]:\\/.test(uploadDir) || (uploadDir.includes('\\') && !uploadDir.includes('/'));
  const sep = win ? '\\' : '/';
  return { dest: `${day}/${file}`, path: `${uploadDir.replace(/[\\/]+$/, '')}${sep}${day}${sep}${file}` };
}

export class UploadStage {
  private dir: string;
  private items = new Map<string, Inner>();
  private byPath = new Map<string, Inner>();
  private byReq = new Map<string, Inner>();

  constructor(
    dataDir: string,
    private deps: StageDeps,
    private cfg: StageCfg = STAGE_CFG,
  ) {
    this.dir = path.join(dataDir, 'uploads', 'staging');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** relay 重启：收完、还没转成的接着转；没收完的（手机那边会重传）删掉 */
  resume() {
    let n = 0;
    for (const f of fs.readdirSync(this.dir)) {
      const full = path.join(this.dir, f);
      if (f === 'gates.json') continue;
      if (!f.endsWith('.json')) {
        if (!fs.existsSync(full.replace(/\.bin$/, '.json'))) fs.rmSync(full, { force: true });
        continue;
      }
      try {
        const m = JSON.parse(fs.readFileSync(full, 'utf8')) as Staged;
        const st = fs.statSync(m.file);
        if (st.size !== m.size) throw new Error('暂存文件不完整');
        const s = this.make({ ...m, written: m.size!, received: true, state: 'pushing', tries: 0, t: { ...m.t } });
        this.deps.log(`[upload] resume uid=${s.uid} kind=${s.kind} size=${mb(s.size)} machine=${this.deps.machineName(s.machineKey)}`);
        void this.run(s);
        n++;
      } catch {
        fs.rmSync(full, { force: true });
        fs.rmSync(full.replace(/\.json$/, '.bin'), { force: true });
      }
    }
    return n;
  }

  /** 这次上传能不能暂存（磁盘够不够） */
  canStage(size: number): boolean {
    let used = 0;
    for (const s of this.items.values()) if (!over(s)) used += s.size ?? s.written;
    if (used + size > this.cfg.totalMax) return false;
    try {
      const st = fs.statfsSync(this.dir);
      return st.bavail * st.bsize - size > this.cfg.diskReserve;
    } catch {
      return true;
    }
  }

  private make(base: Omit<Staged, 'ready'>): Inner {
    let resolve!: (r: UploadResult) => void;
    let reject!: (e: Error) => void;
    const ready = new Promise<UploadResult>((a, b) => ((resolve = a), (reject = b)));
    ready.catch(() => {});
    const s: Inner = { ...base, ready, resolve, reject, wake: [], reqIds: new Set() };
    this.items.set(s.id, s);
    this.byPath.set(`${s.acc}\0${s.path}`, s);
    return s;
  }

  /** 开始收一个文件：建暂存文件，马上开始往电脑转（边收边转） */
  begin(o: { acc: string; uid: string; name: string; kind: Staged['kind']; machineKey: string; projectId: string; path: string; dest: string }): Staged {
    const id = crypto.randomUUID();
    const file = path.join(this.dir, `${id}.bin`);
    const s = this.make({ ...o, id, file, written: 0, received: false, state: 'receiving', tries: 0, t: { start: Date.now() } });
    s.wfd = fs.openSync(file, 'w');
    void this.run(s);
    return s;
  }

  append(st: Staged, chunk: Buffer) {
    const s = st as Inner;
    if (s.wfd == null || over(s)) throw new Error(s.state === 'failed' ? `这次上传已放弃：${s.error}` : '上传已结束');
    fs.writeSync(s.wfd, chunk);
    s.written += chunk.length;
    this.poke(s);
  }

  /** 收完了：记下清单（relay 重启后接着转），之后的事都在后台 */
  finish(st: Staged) {
    const s = st as Inner;
    if (s.wfd != null) fs.closeSync(s.wfd);
    s.wfd = undefined;
    s.received = true;
    s.size = s.written;
    s.t.recv = Date.now();
    if (s.state === 'receiving') s.state = 'pushing';
    fs.writeFileSync(s.file.replace(/\.bin$/, '.json'), JSON.stringify(this.view(s)));
    this.poke(s);
  }

  /**
   * 收手机上传的请求体：边收边存（边转给电脑），收完返回。超过 max 抛 413；idleMs 没收到新数据就断开（代替 Node 的整体 requestTimeout：
   * 弱网下传大视频可以传很久，只要一直有进展）；手机中途断了抛错。出错时调用方 abort()。
   */
  async receive(req: http.IncomingMessage, st: Staged, max: number, idleMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const idle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => req.destroy(new Error(`${Math.round(idleMs / 1000)} 秒没收到数据`)), idleMs);
    };
    idle();
    try {
      for await (const chunk of req as AsyncIterable<Buffer>) {
        idle();
        if (st.written + chunk.length > max) throw Object.assign(new Error('文件太大'), { status: 413 });
        this.append(st, chunk);
      }
    } finally {
      clearTimeout(timer);
    }
    if (!req.complete) throw new Error('上传中断');
  }

  /** 手机那边断了、没收完：不转了（电脑那边收了一半的临时文件会自己删掉） */
  abort(st: Staged, why: string) {
    const s = st as Inner;
    if (s.wfd != null) fs.closeSync(s.wfd);
    s.wfd = undefined;
    this.fail(s, `手机上传没收完（${why}）`, 'recv');
  }

  /** 这条路径还没转完（或已经转完）的上传 */
  get(acc: string, p: string): Staged | undefined {
    return this.byPath.get(`${acc}\0${p}`);
  }

  /** relay 上暂存的文件（还没转完时可以直接从这里读，不用找电脑要） */
  stagedFile(acc: string, p: string): string | undefined {
    const s = this.byPath.get(`${acc}\0${p}`);
    return s && s.received && !over(s) && fs.existsSync(s.file) ? s.file : undefined;
  }

  /** 电脑的回复（是这里发的上传才处理，返回 true） */
  onReply(machineKey: string, reqId: string, ok: boolean, data: unknown, error?: string): boolean {
    const s = this.byReq.get(reqId);
    if (!s || s.machineKey !== machineKey) return false;
    if (over(s)) return true;
    if (ok) {
      const r = data as UploadResult;
      if (!r || typeof r.path !== 'string') {
        this.attemptFail(s, reqId, new Error('电脑回复的结果不对'));
        return true;
      }
      // 晚到的（上一次转发的）回复也算数：文件已经存好了
      this.complete(s, r);
    } else this.attemptFail(s, reqId, new Error(error || '电脑存文件失败'));
    return true;
  }

  private attemptFail(s: Inner, reqId: string, e: Error) {
    if (s.replyWait?.reqId === reqId) {
      const w = s.replyWait;
      s.replyWait = undefined;
      w.reject(e);
    } else if (s.curReq === reqId) {
      s.attemptErr = e;
      this.poke(s);
    }
    // 以前那次（已经放弃的）晚到的失败回复：不管
  }

  /**
   * 消息发给电脑之前：等 text 里提到的附件转完（视频等分析完；附件行换成带时间线的那一行由 server.ts 按登记做）。
   * 转失败的在末尾写明。still()：等的期间这条消息还要不要发（不发了就不用再等）。
   */
  async settle(acc: string, text: string, still: () => boolean = () => true, maxMs = 0): Promise<string> {
    const atts = parseAttachments(text);
    const mine = atts.map((a) => ({ a, s: this.byPath.get(`${acc}\0${a.path}`) })).filter((x): x is { a: (typeof atts)[number]; s: Inner } => !!x.s);
    const uniq = [...new Map(mine.map((x) => [x.s.id, x])).values()];
    if (!mine.length) return text;
    const waiting = uniq.filter((x) => !over(x.s));
    if (waiting.length) {
      const t0 = Date.now();
      const all = Promise.all(waiting.map((x) => x.s.ready.catch(() => undefined)));
      // maxMs：最多等这么久（调用方再用 busy() 看还有没有没转完的）
      if (maxMs > 0) {
        let t: NodeJS.Timeout | undefined;
        await Promise.race([all, new Promise((ok) => (t = setTimeout(ok, maxMs)))]);
        clearTimeout(t);
      } else await all;
      if (!still()) return text;
      this.deps.log(`[upload] gate waited=${secs(Date.now() - t0)} n=${waiting.length} ${waiting.map((x) => `uid=${x.s.uid}:${x.s.state}`).join(' ')}`);
    }
    let out = text;
    const fails: string[] = [];
    for (const { a, s } of mine)
      if (s.state === 'failed' && !out.includes(`\`${a.path}\`（没能传到电脑`)) fails.push(`\`${a.path}\`（没能传到电脑：${s.error ?? '失败'}）`);
    if (fails.length) out += `\n\n（系统说明：这些附件读不到，请告诉用户重新上传：${[...new Set(fails)].join('、')}）`;
    return out;
  }

  // ---- 等附件的消息（会话的 run）：记在磁盘上，relay 重启后电脑连上时接着等、接着发（见 server.ts runOnAgent / resumeGates） ----
  private gateFile() {
    return path.join(this.dir, 'gates.json');
  }
  private gatesMap?: Map<string, Gate>;
  private gatesAll(): Map<string, Gate> {
    if (!this.gatesMap) {
      this.gatesMap = new Map();
      try {
        for (const g of JSON.parse(fs.readFileSync(this.gateFile(), 'utf8')) as Gate[]) if (g?.sid && g.tok) this.gatesMap.set(g.sid, g);
      } catch {}
    }
    return this.gatesMap;
  }
  private gatesSave() {
    try {
      fs.writeFileSync(this.gateFile(), JSON.stringify([...this.gatesAll().values()]));
    } catch (err) {
      this.deps.log(`[upload] warn 存等附件的消息失败：${(err as Error).message}`);
    }
  }
  /** 记下一条等附件的消息，返回它的记号（同一个会话后来的会顶掉以前的） */
  gateAdd(sid: string, text: string, source?: string): string {
    const tok = crypto.randomUUID();
    this.gatesAll().set(sid, { sid, tok, text, ...(source ? { source } : {}), at: Date.now() });
    this.gatesSave();
    return tok;
  }
  /** 这条（tok 不写就是这个会话任何一条）还在等 */
  gateHas(sid: string, tok?: string): boolean {
    const g = this.gatesAll().get(sid);
    return !!g && (tok == null || g.tok === tok);
  }
  /** 取走（要发了 / 不发了）；tok 对不上返回 false */
  gateTake(sid: string, tok?: string): boolean {
    if (!this.gateHas(sid, tok)) return false;
    this.gatesAll().delete(sid);
    this.gatesSave();
    return true;
  }
  gates(): Gate[] {
    return [...this.gatesAll().values()];
  }

  /** 这段文字里有没有还在转的附件 */
  busy(acc: string, text: string): boolean {
    if (!text.includes(ATT_MARK.trim())) return false;
    return parseAttachments(text).some((a) => {
      const s = this.byPath.get(`${acc}\0${a.path}`);
      return !!s && !over(s);
    });
  }

  private poke(s: Inner) {
    const w = s.wake.splice(0);
    for (const f of w) f();
  }

  private waitMore(s: Inner, ms: number) {
    return new Promise<void>((ok) => {
      const t = setTimeout(ok, ms);
      t.unref();
      s.wake.push(() => (clearTimeout(t), ok()));
    });
  }

  /** 后台：转给电脑，失败了重试，直到成功或放弃 */
  private async run(s: Inner) {
    while (!over(s)) {
      // 等电脑在线
      while (!this.deps.isOnline(s.machineKey) && !over(s)) {
        if (this.expired(s)) return this.fail(s, `${this.deps.machineName(s.machineKey)} 一直不在线`, 'push');
        await this.waitMore(s, 1000);
      }
      if (over(s)) return;
      // 手机还没传完时的失败（比如手机断了一阵、电脑等不到下一段把半个文件扔了）不算次数：收完再从头转
      s.tries++;
      try {
        const r = await this.attempt(s);
        return this.complete(s, r);
      } catch (err) {
        if (over(s)) return;
        const msg = (err as Error).message;
        if (!s.received) {
          this.deps.log(`[upload] retry uid=${s.uid} try=0 wait=recv err=${msg}`);
          s.state = s.received ? 'pushing' : 'receiving';
          await this.waitMore(s, 2000);
          continue;
        }
        s.fails = (s.fails ?? 0) + 1;
        if (s.fails >= this.cfg.maxTries || this.expired(s)) return this.fail(s, msg, s.state === 'analyzing' ? 'agent' : 'push');
        const wait = this.cfg.backoffMs[Math.min(s.fails - 1, this.cfg.backoffMs.length - 1)] ?? 5000;
        this.deps.log(`[upload] retry uid=${s.uid} try=${s.tries} wait=${secs(wait)} err=${msg}`);
        s.state = s.received ? 'pushing' : 'receiving';
        await this.waitMore(s, wait);
        // 等的时候收到了上一次的（晚到的）成功回复
      }
    }
  }

  private expired(s: Inner) {
    return s.received && Date.now() - (s.t.recv ?? s.t.start) > this.cfg.giveUpMs;
  }

  /** 转一次：从暂存文件按 1MB 一段发（还没收完的跟着收的进度发），发完等电脑回复 */
  private async attempt(s: Inner): Promise<UploadResult> {
    const reqId = crypto.randomUUID();
    s.reqIds.add(reqId);
    this.byReq.set(reqId, s);
    s.curReq = reqId;
    s.attemptErr = undefined;
    s.state = s.received ? 'pushing' : s.state;
    const fd = fs.openSync(s.file, 'r');
    let off = 0;
    try {
      for (;;) {
        if (s.state === 'failed' || s.state === 'done') throw new Error('已结束');
        if (s.attemptErr) throw s.attemptErr;
        const avail = s.written - off;
        if (avail >= STAGE_CHUNK || s.received) {
          const len = Math.min(STAGE_CHUNK, avail);
          const buf = Buffer.alloc(len);
          if (len) fs.readSync(fd, buf, 0, len, off);
          const final = s.received && off + len === s.size;
          await this.deps.sendChunk(s.machineKey, { t: 'upload', reqId, name: s.name, offset: off, final, video: 'timeline', dest: s.dest }, buf);
          s.t.firstSent ??= Date.now();
          off += len;
          if (final) break;
        } else await this.waitMore(s, 5000);
      }
    } finally {
      fs.closeSync(fd);
    }
    s.t.lastSent = Date.now();
    s.state = 'analyzing';
    return await new Promise<UploadResult>((resolve, reject) => {
      // 电脑在线就一直等（视频分析可能很久；重推会让它再分析一遍），断开太久才算失败；最多等到放弃时间
      const limit = Math.max(this.cfg.replyMs, this.cfg.giveUpMs);
      let offSince = 0;
      const tick = setInterval(() => {
        if (this.deps.isOnline(s.machineKey)) offSince = 0;
        else if (!offSince) offSince = Date.now();
        else if (Date.now() - offSince > this.cfg.reconnectMs) done(new Error(`${this.deps.machineName(s.machineKey)} 断开了`));
        if (Date.now() - s.t.lastSent! > limit) done(new Error('电脑响应超时'));
      }, Math.min(1000, this.cfg.reconnectMs));
      tick.unref();
      const done = (e: Error | null, r?: UploadResult) => {
        clearInterval(tick);
        if (s.replyWait?.reqId === reqId) s.replyWait = undefined;
        if (e) reject(e);
        else resolve(r!);
      };
      s.replyWait = { reqId, resolve: (r) => done(null, r), reject: (e) => done(e) };
      if (s.attemptErr) done(s.attemptErr);
    });
  }

  private complete(s: Inner, r: UploadResult) {
    if (over(s)) return;
    if (r.path !== s.path) this.deps.log(`[upload] warn uid=${s.uid} 电脑存的路径和预定的不一样：${r.path} ≠ ${s.path}`);
    s.state = 'done';
    s.t.reply = Date.now();
    s.t.analyzeMs = r.ms?.analyze;
    const { ms: _ms, pending: _p, ...clean } = r;
    s.result = { ...clean, path: s.path };
    if (s.replyWait) {
      const w = s.replyWait;
      s.replyWait = undefined;
      w.resolve(s.result);
    }
    this.poke(s);
    try {
      this.deps.onDone(s, s.result);
    } catch (err) {
      this.deps.log(`[upload] warn uid=${s.uid} 登记失败：${(err as Error).message}`);
    }
    this.logLine(s, 'done');
    s.resolve(s.result);
    this.cleanup(s);
  }

  private fail(s: Inner, error: string, stage: 'recv' | 'push' | 'agent') {
    if (over(s)) return;
    if (s.wfd != null) fs.closeSync(s.wfd);
    s.wfd = undefined;
    s.state = 'failed';
    s.error = error;
    if (s.replyWait) {
      const w = s.replyWait;
      s.replyWait = undefined;
      w.reject(new Error(error));
    }
    this.poke(s);
    this.logLine(s, 'fail', `stage=${stage} err=${JSON.stringify(error)}`);
    s.reject(new Error(error));
    this.cleanup(s);
  }

  /** 一行日志，方便 grep 改前改后对比：[upload] done|fail mode=async … */
  private logLine(s: Inner, what: 'done' | 'fail', extra = '') {
    const t = s.t;
    const end = t.reply ?? Date.now();
    const xfer = t.lastSent != null && t.reply != null ? t.reply - t.lastSent - (t.analyzeMs ?? 0) : undefined;
    this.deps.log(
      `[upload] ${what} mode=async uid=${s.uid} kind=${s.kind} size=${mb(s.size ?? s.written)} machine=${JSON.stringify(this.deps.machineName(s.machineKey))} ` +
        `recv=${secs(t.recv != null ? t.recv - t.start : undefined)} ready=${secs(t.recv != null ? t.recv - t.start : undefined)} ` +
        `push=${secs(t.lastSent != null && t.recv != null ? t.lastSent - t.recv : undefined)} xfer=${secs(xfer)} analyze=${secs(t.analyzeMs)} ` +
        `total=${secs(end - t.start)} tries=${s.tries}${extra ? ' ' + extra : ''}`,
    );
  }

  /** 转完（成功或放弃）：删暂存文件；登记留 30 分钟（settle 要看结果），之后忘掉 */
  private cleanup(s: Inner) {
    fs.rmSync(s.file, { force: true });
    fs.rmSync(s.file.replace(/\.bin$/, '.json'), { force: true });
    setTimeout(() => {
      this.items.delete(s.id);
      if (this.byPath.get(`${s.acc}\0${s.path}`) === s) this.byPath.delete(`${s.acc}\0${s.path}`);
      for (const r of s.reqIds) this.byReq.delete(r);
    }, 30 * 60_000).unref();
  }

  private view(s: Inner): Staged {
    const { resolve: _a, reject: _b, wake: _c, attemptErr: _d, replyWait: _e, reqIds: _f, wfd: _g, ready: _h, ...rest } = s;
    return rest as unknown as Staged;
  }
}
