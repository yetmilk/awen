// 自动唤醒的灵活周期：标准 5 段 cron（分 时 日 月 周），按账号时区解释（todowake.ts 用）。
// 只放解析、算下一次 / 上一次、翻成中文；不管存盘和叫醒。
// 防刷屏：同一天里相邻两次至少隔 CRON.minGapMin 分钟（每次叫醒都是 Awen 跑一整轮）。

export const CRON = {
  /** 相邻两次最少隔几分钟 */
  minGapMin: 30,
  /** 往后找下一次最多找几天（2 月 29 号这类四年一次的也能找到） */
  searchDays: 366 * 5 + 2,
};

export interface CronSpec {
  expr: string;
  min: number[];
  hour: number[];
  dom: number[];
  mon: number[];
  /** 0=周日 … 6=周六 */
  dow: number[];
  /** 日 / 周写的是 *：两个都限定时按“日或周”算（标准 cron 的规则），否则按“且” */
  domStar: boolean;
  dowStar: boolean;
}

const MACRO: Record<string, string> = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };
const MON_N = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOW_N = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const FIELDS: { name: string; lo: number; hi: number; names?: string[]; base?: number }[] = [
  { name: '分', lo: 0, hi: 59 },
  { name: '时', lo: 0, hi: 23 },
  { name: '日', lo: 1, hi: 31 },
  { name: '月', lo: 1, hi: 12, names: MON_N, base: 1 },
  { name: '周', lo: 0, hi: 7, names: DOW_N, base: 0 },
];

function field(text: string, f: (typeof FIELDS)[number]): number[] {
  const val = (s: string) => {
    const k = s.toLowerCase();
    const i = f.names ? f.names.indexOf(k) : -1;
    const n = i >= 0 ? i + (f.base ?? 0) : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!(n >= f.lo && n <= f.hi)) throw new Error(`cron 的「${f.name}」认不出：${s}（${f.lo}-${f.hi}）`);
    return n;
  };
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = part.match(/^([^/]+)(?:\/(\d+))?$/);
    if (!m) throw new Error(`cron 的「${f.name}」认不出：${part}`);
    const step = m[2] != null ? Number(m[2]) : 1;
    if (!(step >= 1)) throw new Error(`cron 的「${f.name}」步长要大于 0：${part}`);
    let lo: number, hi: number;
    if (m[1] === '*') [lo, hi] = [f.lo, f.hi];
    else if (m[1].includes('-')) {
      const [a, b] = m[1].split('-');
      [lo, hi] = [val(a), val(b)];
      if (lo > hi) throw new Error(`cron 的「${f.name}」范围写反了：${part}`);
    } else [lo, hi] = [val(m[1]), m[2] != null ? f.hi : val(m[1])];
    for (let x = lo; x <= hi; x += step) out.add(x);
  }
  return [...out].sort((a, b) => a - b);
}

/** 解析 5 段 cron（也认 @daily / @weekly 这类简写）；永远不会到点、或者相邻两次太近的报错 */
export function parseCron(raw: string): CronSpec {
  const s0 = String(raw ?? '').trim().replace(/\s+/g, ' ');
  const s = MACRO[s0.toLowerCase()] ?? s0;
  const p = s.split(' ');
  if (p.length !== 5) throw new Error(`cron 要写 5 段：分 时 日 月 周（例如 "0 18 * * 1" 是每周一 18:00）：${s0}`);
  const [min, hour, dom, mon, dow0] = p.map((x, i) => field(x, FIELDS[i]));
  const dow = [...new Set(dow0.map(x => x % 7))].sort((a, b) => a - b);
  const spec: CronSpec = { expr: s0, min, hour, dom, mon, dow, domStar: p[2].startsWith('*'), dowStar: p[4].startsWith('*') };
  const mins = dayMinutes(spec);
  const gaps = mins.map((x, i) => (i ? x - mins[i - 1] : x + 1440 - mins[mins.length - 1]));
  if (Math.min(...gaps) < CRON.minGapMin) throw new Error(`cron 相邻两次至少隔 ${CRON.minGapMin} 分钟：${s0}`);
  // 永远不会到点（2 月 30 号这种）
  let ok = false;
  for (let y = 2024; y < 2032 && !ok; y++) for (const m of spec.mon) for (let d = 1; d <= 31 && !ok; d++) {
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCMonth() === m - 1 && dayMatch(spec, t)) ok = true;
  }
  if (!ok) throw new Error(`这个 cron 永远不会到点：${s0}`);
  return spec;
}

/** 一天里会叫的那些分钟（0-1439，升序） */
function dayMinutes(c: CronSpec): number[] {
  return c.hour.flatMap(h => c.min.map(m => h * 60 + m));
}

/** 这一天（UTC 日期当本地日期用）对不对得上日 / 月 / 周 */
function dayMatch(c: CronSpec, t: Date): boolean {
  if (!c.mon.includes(t.getUTCMonth() + 1)) return false;
  const d = c.dom.includes(t.getUTCDate()), w = c.dow.includes(t.getUTCDay());
  return c.domStar || c.dowStar ? d && w : d || w;
}

// ---- 时区 ----
const fmts = new Map<string, Intl.DateTimeFormat>();
function parts(ts: number, tz: string): Record<string, string> {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  return Object.fromEntries(f.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
}
/** 账号时区里 ts 这一刻比 UTC 快多少毫秒 */
function offsetOf(ts: number, tz: string): number {
  try {
    const p = parts(ts, tz);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
  } catch {
    return 0;
  }
}
/** 账号时区里 ts 这一刻的日期（y, m 从 1 起, d） */
function localDate(ts: number, tz: string): [number, number, number] {
  const t = new Date(ts + offsetOf(ts, tz));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}

/** 账号时区里某天（y-m-d，月份 1 起）的第 min 分钟是哪一刻（毫秒）。
 *  夏令时拨快跳过的钟点：按拨快前的偏移算（落到拨快后同样的钟点 +1 小时）；回拨重复的钟点：取第一次 */
export function zoned(y: number, m: number, d: number, min: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, 0, min);
  const offs = [...new Set([-86400_000, 0, 86400_000].map(x => offsetOf(guess + x, tz)))];
  const ok = offs.map(o => guess - o).filter(t => t + offsetOf(t, tz) === guess);
  return ok.length ? Math.min(...ok) : guess - Math.min(...offs);
}

/** now 附近的那一次：dir -1 是 now 及之前最近的，+1 是 now 之后最近的；maxDays 天里没有就 undefined */
export function cronAt(c: CronSpec, now: number, tz: string, dir: -1 | 1, maxDays = CRON.searchDays): number | undefined {
  const [y, mo, d] = localDate(now, tz);
  const mins = dayMinutes(c);
  for (let k = 0; k <= maxDays; k++) {
    const t = new Date(Date.UTC(y, mo - 1, d + dir * k));
    if (!dayMatch(c, t)) continue;
    const ts = mins.map(m => zoned(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), m, tz)).filter(x => (dir < 0 ? x <= now : x > now));
    if (ts.length) return dir < 0 ? Math.max(...ts) : Math.min(...ts);
  }
  return undefined;
}

/** 是不是就是“每天某个钟点”（这样的存成 daily） */
export function cronDaily(c: CronSpec): string | undefined {
  const p = (MACRO[c.expr.toLowerCase()] ?? c.expr).split(' ');
  if (c.min.length !== 1 || c.hour.length !== 1 || p[2] !== '*' || p[3] !== '*' || p[4] !== '*') return undefined;
  return `${pad(c.hour[0])}:${pad(c.min[0])}`;
}

// ---- 翻成中文 ----
const pad = (n: number) => String(n).padStart(2, '0');
const WD = '日一二三四五六';
const nums = (xs: number[]) => xs.join('、');
/** 等差数列：{ start, end, step } */
function ap(xs: number[]): { start: number; end: number; step: number } | undefined {
  if (xs.length < 2) return undefined;
  const step = xs[1] - xs[0];
  return xs.every((x, i) => !i || x - xs[i - 1] === step) ? { start: xs[0], end: xs[xs.length - 1], step } : undefined;
}

function dayText(c: CronSpec): string | undefined {
  const allMon = c.mon.length === 12, allDom = c.dom.length === 31, allDow = c.dow.length === 7;
  const order = [1, 2, 3, 4, 5, 6, 0].filter(x => c.dow.includes(x));
  const week = c.dow.join() === '1,2,3,4,5' ? '工作日' : c.dow.join() === '0,6' ? '每周末' : '每周' + order.map(x => WD[x]).join('、');
  const months = `${nums(c.mon)} 月`;
  const days = `${nums(c.dom)} 号`;
  const domOn = !allDom, dowOn = !allDow;
  const or = !c.domStar && !c.dowStar;
  // 日和周按“或”，其中一个是全部：就是每天
  if ((!domOn && !dowOn) || (or && (!domOn || !dowOn))) return allMon ? '每天' : `每年 ${months}每天`;
  if (domOn && dowOn) return or ? `${allMon ? '每月' : `每年 ${months}`} ${days}和${week}` : undefined; // “且”的（*/2 号的周一）不好说，给原式
  if (domOn && !dowOn) return allMon ? `每月 ${days}` : `每年 ${months} ${days}`;
  return allMon ? week : `${months}的${week}`;
}

function timeText(c: CronSpec): { text: string; every: boolean } | undefined {
  const mins = dayMinutes(c);
  const list = () => ({ text: mins.map(x => `${pad(Math.floor(x / 60))}:${pad(x % 60)}`).join('、'), every: false });
  if (mins.length <= 4) return list();
  const h = ap(c.hour), allH = c.hour.length === 24;
  if (c.min.length === 1) {
    const m = c.min[0];
    if (allH) return { text: m ? `每小时第 ${m} 分` : '每小时整点', every: true };
    if (h) {
      const n = h.step === 1 ? '每小时' : `每 ${h.step} 小时`;
      if (h.start < h.step && h.end + h.step > 23) return { text: n + (h.start || m ? `（${pad(h.start)}:${pad(m)} 起）` : ''), every: true };
      return { text: `${pad(h.start)}:${pad(m)} 到 ${pad(h.end)}:${pad(m)} ${n}`, every: true };
    }
  }
  const mm = ap(c.min);
  if (mm && mm.start < mm.step && mm.end + mm.step >= 60 && (allH || (h && h.step === 1))) {
    const n = `每 ${mm.step} 分钟`;
    return { text: allH ? n : `${c.hour[0]} 点到 ${c.hour[c.hour.length - 1]} 点${n}`, every: true };
  }
  if (mins.length <= 6) return list();
  return undefined;
}

/** 给人看的周期：每天 09:00 / 每周一 18:00 / 工作日 09:30 / 每月 1 号 10:00 / 每 2 小时；认不出的写原式 */
export function cronText(c: CronSpec): string {
  const t = timeText(c);
  const d = dayText(c);
  if (!t || !d) return `按 cron「${c.expr}」`;
  return d === '每天' && t.every ? t.text : `${d} ${t.text}`;
}
