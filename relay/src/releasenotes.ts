// 更新公告（2026-12-18，用户选的方案 B：换上新版后弹一张公告卡，看过不再弹，设置里能翻历史）。
//
// 改动从哪来：每个用户能感知的改动，提交时在 relay/src/release-notes/ 下加一个 JSON（一件事一个文件，不会互相冲突）：
//   { "group": "跨账号协作", "items": ["授权页改成按人管理：……"] }
// 文件名就是这条的 id（建议 日期-简短英文.json）。group 是归类（按事项 / 主题），items 是给用户看的大白话，不写提交号和技术细节。
//
// 怎么分成“一次次更新”：relay 每次启动（部署会重启）把还没发过的文件归成一次更新，记下当时的版本号、提交和部署时间，
// 存在数据目录的 release-notes.json；没有新文件的部署不产生公告。每个账号记“看到第几次”，
// 网页打开 / 刷新时拿从那之后的全部更新（攒了好几次就一起列出来），点“知道了”记成看过。
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { RelayRelease } from './release';

export interface NoteItem {
  group: string;
  text: string;
}
export interface Release {
  seq: number;
  version?: string;
  commit?: string;
  at: number;
  ids: string[];
  items: NoteItem[];
  /** 不是 deploy.sh 部署的（本地开发、测试，没有版本号）：记进历史，但不弹 */
  quiet?: boolean;
}
interface State {
  releases: Release[];
  /** 账号 → 看过的最后一次更新的 seq */
  seen: Record<string, number>;
  /** 账号 → 关掉了“有更新时弹公告” */
  off: Record<string, boolean>;
}

/** 记多少次更新（再早的丢掉） */
export const KEEP_RELEASES = 200;
/** 接口一次最多给多少次 */
export const VIEW_RELEASES = 60;
const MAX_TEXT = 300;

/** 读改动目录：文件名排序，坏文件跳过 */
export function readNoteFiles(dir: string): { id: string; items: NoteItem[] }[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: { id: string; items: NoteItem[] }[] = [];
  for (const name of names) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const group = String(v.group ?? '').trim().slice(0, 40) || '其他';
      const items = (Array.isArray(v.items) ? v.items : [v.text])
        .map((t: unknown) => String(t ?? '').trim().slice(0, MAX_TEXT))
        .filter(Boolean)
        .map((text: string) => ({ group, text }));
      if (items.length) out.push({ id: name.replace(/\.json$/, ''), items });
    } catch {}
  }
  return out;
}

export class ReleaseNotes {
  private file: string;
  private s: State = { releases: [], seen: {}, off: {} };

  constructor(dataDir: string, notesDir: string, rel: RelayRelease, now = Date.now()) {
    this.file = path.join(dataDir, 'release-notes.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<State>;
      this.s = { releases: Array.isArray(raw.releases) ? raw.releases : [], seen: raw.seen ?? {}, off: raw.off ?? {} };
    } catch {}
    this.sync(readNoteFiles(notesDir), rel, now);
  }

  /** 没发过的改动归成这一次更新 */
  private sync(notes: { id: string; items: NoteItem[] }[], rel: RelayRelease, now: number) {
    const known = new Set(this.s.releases.flatMap((r) => r.ids));
    const fresh = notes.filter((n) => !known.has(n.id));
    if (!fresh.length) return;
    this.s.releases.push({
      seq: this.latest() + 1,
      ...(rel.version ? { version: rel.version } : {}),
      ...(rel.commit ? { commit: rel.commit.slice(0, 12) } : {}),
      at: rel.deployedAt ?? now,
      ids: fresh.map((n) => n.id),
      items: fresh.flatMap((n) => n.items),
      ...(rel.version ? {} : { quiet: true }),
    });
    if (this.s.releases.length > KEEP_RELEASES) this.s.releases.splice(0, this.s.releases.length - KEEP_RELEASES);
    this.save();
  }

  latest(): number {
    return this.s.releases.at(-1)?.seq ?? 0;
  }

  /** 看过的最后一次；没记过的账号当作只差最新这一次（新账号不会被历史淹没） */
  seen(acc: string): number {
    const quiet = Math.max(0, ...this.s.releases.filter((r) => r.quiet).map((r) => r.seq));
    return Math.max(quiet, this.s.seen[acc] ?? Math.max(0, this.latest() - 1));
  }

  view(acc: string) {
    return {
      latest: this.latest(),
      seen: this.seen(acc),
      popup: !this.s.off[acc],
      releases: this.s.releases
        .slice(-VIEW_RELEASES)
        .reverse()
        .map(({ seq, version, commit, at, items }) => ({ seq, version, commit, at, items })),
    };
  }

  markSeen(acc: string, seq: number) {
    const v = Math.min(Math.max(0, Math.floor(seq)), this.latest());
    if (v <= this.seen(acc) && this.s.seen[acc] !== undefined) return;
    this.s.seen[acc] = v;
    this.save();
  }

  setPopup(acc: string, on: boolean) {
    if (on) delete this.s.off[acc];
    else this.s.off[acc] = true;
    this.save();
  }

  private save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.s, null, 1));
    } catch (err) {
      console.error('[release-notes] 保存失败', err);
    }
  }
}

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/** GET /api/release-notes；POST /api/release-notes/seen {seq}；POST /api/release-notes/popup {on} */
export async function handleReleaseNotesApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  acc: string,
  notes: ReleaseNotes,
  readBody: (req: http.IncomingMessage) => Promise<any>,
  json: Json,
): Promise<boolean> {
  if (!url.pathname.startsWith('/api/release-notes')) return false;
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/release-notes') return json(res, 200, notes.view(acc)), true;
  if (route === 'POST /api/release-notes/seen') {
    const { seq } = await readBody(req);
    if (!Number.isFinite(Number(seq))) return json(res, 400, { error: 'seq 不对' }), true;
    notes.markSeen(acc, Number(seq));
    return json(res, 200, notes.view(acc)), true;
  }
  if (route === 'POST /api/release-notes/popup') {
    const { on } = await readBody(req);
    notes.setPopup(acc, !!on);
    return json(res, 200, notes.view(acc)), true;
  }
  return false;
}
