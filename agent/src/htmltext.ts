// 网页 → 给模型看的文字：去掉脚本、样式，留标题、正文、链接和图片的完整地址（不引第三方库，够用就行）。
// 从头到尾只扫一遍，不用整页的正则：网页是外面来的，没闭合的标签能让正则回溯上几分钟，电脑端是单线程，一卡全卡。
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', middot: '·', hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', times: '×' };
/** 最多花多久（毫秒），到了就用已经扫到的 */
const BUDGET_MS = 1500;
/** 一个标签里只看前面这么长（图片直接写在 src 里的会很长） */
const TAG_MAX = 4000;

const SKIP = new Set(['script', 'style', 'template', 'svg', 'iframe', 'select', 'noembed', 'noframes']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'ul', 'ol', 'table', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'form', 'figure', 'dl', 'dt', 'dd', 'br', 'hr', 'body']);

export function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-z][\w:-]{0,40})\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) out[m[1].toLowerCase()] ??= entities(m[2] ?? m[3] ?? m[4] ?? '').trim();
  return out;
}

const abs = (u: string | undefined, base: string): string => {
  if (!u || /^(javascript|data|about|blob):/i.test(u) || u.startsWith('#')) return '';
  try {
    return new URL(u, base).href;
  } catch {
    return '';
  }
};

/** 标签在哪里结束：引号里的 > 不算（只往后看有限的长度，看不出来就用第一个 >） */
function tagEnd(html: string, lt: number, gt: number): number {
  let q = '';
  for (let i = lt + 1; i < html.length && i < lt + TAG_MAX; i++) {
    const c = html[i];
    if (q) q = c === q ? '' : q;
    else if ((c === '"' || c === "'") && html[i - 1] === '=') q = c;
    else if (c === '>') return i;
  }
  return gt;
}

export function htmlToText(html: string, url: string): string {
  const until = Date.now() + BUDGET_MS;
  const lower = html.replace(/[A-Z]+/g, (x) => x.toLowerCase());
  /** 从 from 往后第一个 what 的位置；位置只往后走，每种只扫一遍 */
  const seen = new Map<string, number>();
  const next = (what: string, from: number): number => {
    const at = seen.get(what);
    if (at === -1 || (at !== undefined && at >= from)) return at;
    const p = lower.indexOf(what, from);
    seen.set(what, p);
    return p;
  };
  let base = url;
  let title = '';
  let desc = '';
  let og = '';
  let out: string[] = [];
  let link: { href: string; before: string[] } | undefined;
  const text = (s: string) => s && out.push(entities(s).replace(/\s+/g, ' '));
  const closeLink = () => {
    if (!link) return;
    const t = out.join('').replace(/\s+/g, ' ').trim();
    out = link.before;
    if (t) out.push(link.href ? ` [${t}](${link.href}) ` : ` ${t} `);
    link = undefined;
  };
  let i = 0;
  let n = 0;
  while (i < html.length) {
    if ((++n & 255) === 0 && Date.now() > until) break;
    const lt = next('<', i);
    if (lt < 0) {
      text(html.slice(i));
      break;
    }
    if (lt > i) text(html.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const e = next('-->', lt + 4);
      if (e < 0) break;
      i = e + 3;
      continue;
    }
    if (!/[a-z/!?]/.test(lower[lt + 1] ?? '')) {
      text('<');
      i = lt + 1;
      continue;
    }
    const gt0 = next('>', lt);
    if (gt0 < 0) break;
    const gt = tagEnd(html, lt, gt0);
    i = gt + 1;
    const tag = html.slice(lt + 1, Math.min(gt, lt + TAG_MAX));
    const name = /^\/?([a-z][a-z0-9-]{0,30})/i.exec(tag)?.[1].toLowerCase();
    if (!name) continue;
    const closing = tag[0] === '/';
    if (!closing && (SKIP.has(name) || name === 'title')) {
      const e = tag.endsWith('/') ? -1 : next(`</${name}`, i);
      if (e < 0) continue;
      if (name === 'title' && !title) title = entities(html.slice(i, Math.min(e, i + 500))).replace(/\s+/g, ' ').trim();
      i = e;
      continue;
    }
    if (name === 'a') {
      closeLink();
      if (!closing) {
        link = { href: abs(attrs(tag).href, base), before: out };
        out = [];
      }
    } else if (name === 'img') {
      const a = attrs(tag);
      // 懒加载的图真地址在 data-* 里，src 是占位图
      const src = ['data-original', 'data-src', 'data-lazy-src', 'data-actualsrc', 'src'].map((k) => abs(a[k], base)).find(Boolean);
      if (src) out.push(` ![${(a.alt ?? '').replace(/[[\]\s]+/g, ' ').slice(0, 80)}](${src}) `);
    } else if (name === 'base') base = abs(attrs(tag).href, url) || base;
    else if (name === 'meta') {
      const a = attrs(tag);
      if (a.property === 'og:image' || a.name === 'og:image') og ||= abs(a.content, base);
      if (a.name?.toLowerCase() === 'description') desc ||= a.content ?? '';
    } else if (closing && (name === 'td' || name === 'th')) out.push(' | ');
    else if (!closing && name === 'li') out.push('\n- ');
    else if (!closing && /^h[1-6]$/.test(name)) out.push(`\n${'#'.repeat(Number(name[1]))} `);
    else if (BLOCK.has(name)) out.push('\n');
  }
  closeLink();
  const body = out
    .join('')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((l) => l && !/^[-|# ]+$/.test(l))
    .join('\n');
  return [title && `标题：${title}`, desc && `简介：${desc}`, og && `封面图：${og}`, body].filter(Boolean).join('\n');
}
