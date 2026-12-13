// React / TSX 交互稿：工人交单个 .tsx / .jsx 文件，relay 在收稿时编译成单文件 HTML，之后和 HTML 稿一样存版本、预览、标注。
// - 只许 import 白名单里的库（React、lucide-react、recharts），从 relay 自己的 node_modules 打包进去，不连外网；
// - 样式用 Tailwind 的 class：按源码里出现的 class 生成 CSS（Tailwind v3，纯 JS，不用 CDN）；
// - 编译失败的稿不显示，错误整理成一段话由 server.ts 自动发回给交稿的工人，让它改好再交（同一会话一小时内最多发回几次，防止来回打转）。
// 在 relay 编：依赖只装在服务器上（部署时 npm ci），各台电脑的 agent 不用装 React / esbuild。
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import type { DeliverItem } from '../../shared/protocol';
import { cleanItem } from './deliver';

/** relay 目录（node_modules 在这里） */
const RELAY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 稿子里能 import 的库（给工人看的说明也用它） */
export const TSX_LIBS = ['react', 'react-dom', 'lucide-react', 'recharts'];
/** 编出来的 HTML 最大（和存一版的上限一样） */
export const TSX_OUT_MAX = 2 * 1024 * 1024;

const allowedImport = (spec: string) => TSX_LIBS.some((l) => spec === l || spec.startsWith(`${l}/`));

const NS = 'errand-artifact';

/** 编译错误：message 是给工人看的（带行号和那一行代码） */
export class TsxError extends Error {}

function formatMessages(msgs: esbuild.Message[], name: string): string {
  return msgs
    .slice(0, 8)
    .map((m) => {
      const loc = m.location;
      if (!loc) return m.text;
      const file = loc.namespace === NS || loc.file.startsWith(`${NS}:`) || loc.file === 'app.tsx' ? name : loc.file;
      return `${file} 第 ${loc.line} 行第 ${loc.column + 1} 列：${m.text}${loc.lineText ? `\n    ${loc.lineText.trim().slice(0, 200)}` : ''}`;
    })
    .join('\n');
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** 运行时出错（组件渲染时抛异常）：页面上显示红字，用户和截图都看得到 */
const RUNTIME_GUARD = `(function(){function show(m){var d=document.getElementById('__errand_err');if(!d){d=document.createElement('pre');d.id='__errand_err';d.style.cssText='position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;margin:0;padding:10px 12px;background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;border-radius:8px;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;max-height:40vh;overflow:auto';document.body.appendChild(d);}d.textContent='稿子运行出错：'+m;}window.addEventListener('error',function(e){show(e.message||String(e.error))});window.addEventListener('unhandledrejection',function(e){show(String(e.reason&&e.reason.message||e.reason))});})();`;

/** 入口：渲染稿子默认导出的组件 */
const ENTRY = `import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import * as M from '${NS}:app';
const App = M.default || M.App;
createRoot(document.getElementById('root')).render(createElement(App));
`;

/** 按源码里出现的 class 生成 Tailwind CSS（含 preflight） */
async function tailwindCss(source: string): Promise<string> {
  const r = await postcss([tailwind({ content: [{ raw: source, extension: 'tsx' }], theme: { extend: {} }, plugins: [] })]).process(
    '@tailwind base;@tailwind components;@tailwind utilities;',
    { from: undefined },
  );
  return (await esbuild.transform(r.css, { loader: 'css', minify: true, legalComments: 'none' })).code;
}

/**
 * 把一个 TSX / JSX 源码编译成单文件 HTML。失败抛 TsxError（消息给工人看）。
 * name：工人的文件名（错误里显示），title：写进 <title>。
 */
/**
 * React 稿怎么声明是电脑端宽屏稿（编出来的 HTML 带上 <meta name="errand-viewport" content="desktop">，见 artifacts.ts 的 htmlViewport）：
 * 源码里写一行注释 `// errand-viewport: desktop`（或者 `export const errandViewport = 'desktop'`）。
 */
export function tsxViewport(source: string): 'desktop' | 'phone' {
  const m = /errand-?viewport\b\s*[:=]?\s*['"`]?\s*(desktop|phone)/i.exec(source.slice(0, 50000));
  return m?.[1].toLowerCase() === 'desktop' ? 'desktop' : 'phone';
}

export async function compileTsx(source: string, opts: { name?: string; title?: string; jsx?: boolean } = {}): Promise<string> {
  const name = opts.name || 'App.tsx';
  if (!/\bexport\s+default\b|\bas\s+default\b|\bexport\s+(function|const|class)\s+App\b/.test(source))
    throw new TsxError(`${name}：没有默认导出的组件。请写 export default function App() { … }`);
  let built: esbuild.BuildResult & { outputFiles: esbuild.OutputFile[] };
  try {
    built = await esbuild.build({
      stdin: { contents: ENTRY, resolveDir: RELAY_DIR, loader: 'js', sourcefile: 'entry.js' },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      minify: true,
      legalComments: 'none',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
      absWorkingDir: RELAY_DIR,
      plugins: [
        {
          name: 'errand-artifact',
          setup(b) {
            b.onResolve({ filter: new RegExp(`^${NS}:app$`) }, () => ({ path: 'app.tsx', namespace: NS }));
            b.onLoad({ filter: /.*/, namespace: NS }, () => ({ contents: source, loader: opts.jsx ? 'jsx' : 'tsx', resolveDir: RELAY_DIR }));
            // 稿子自己的 import 只许白名单里的库；库内部的依赖照常解析
            b.onResolve({ filter: /.*/ }, (args) => {
              if (args.namespace !== NS) return undefined;
              if (allowedImport(args.path)) return undefined;
              return {
                errors: [
                  {
                    text: /^(\.|\/)/.test(args.path)
                      ? `不能 import 别的文件（"${args.path}"）：交互稿只能是一个 .tsx 文件，组件、数据都写在里面`
                      : /^https?:/.test(args.path)
                        ? `不能从网上 import（"${args.path}"）：稿子在沙箱里跑，不连外网`
                        : `不能 import "${args.path}"：只能用 ${TSX_LIBS.join('、')}`,
                  },
                ],
              };
            });
          },
        },
      ],
    });
  } catch (err) {
    const e = err as esbuild.BuildFailure;
    if (Array.isArray(e.errors) && e.errors.length) throw new TsxError(formatMessages(e.errors, name));
    throw new TsxError(`编译出错：${(err as Error).message.slice(0, 500)}`);
  }
  const js = built.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
  let css = '';
  try {
    css = await tailwindCss(source);
  } catch (err) {
    throw new TsxError(`生成 Tailwind 样式出错：${(err as Error).message.slice(0, 500)}`);
  }
  const title = opts.title || name.split('/').pop()!.replace(/\.[jt]sx$/i, '');
  const vp = tsxViewport(source) === 'desktop' ? `<meta name="errand-viewport" content="desktop">` : '';
  const html =
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${vp}` +
    `<title>${esc(title)}</title><meta name="generator" content="errand-tsx"><style>${css.replace(/<\/(style)/gi, '<\\/$1')}</style></head>` +
    `<body><div id="root"></div><script>${RUNTIME_GUARD}</script><script>${js}</script></body></html>`;
  if (Buffer.byteLength(html) > TSX_OUT_MAX)
    throw new TsxError(`编出来的 HTML 太大（${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)}MB，最大 2MB）：图片别内联太大的，或者少用几个大库`);
  return html;
}

/** 一次只编一个（服务器不大，recharts 打包要几百毫秒） */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

/** 同样的源码编过一次就记下结果（工人重复交、重连重发都不用再编） */
const cache = new Map<string, string>();
const CACHE_MAX = 20;

export interface CompileFail {
  name: string;
  title?: string;
  error: string;
}

/** deliver 事件里有没有要编译的稿 */
export const hasTsx = (items: unknown): boolean => Array.isArray(items) && items.some((x) => x && typeof x === 'object' && (x as DeliverItem).kind === 'html' && !!(x as DeliverItem).src);

/**
 * 把 deliver 事件里的 TSX / JSX 稿编成 HTML 稿（别的原样留着）；编不过的去掉，放进 failed。
 */
export async function compileDeliver(raw: unknown[]): Promise<{ items: unknown[]; failed: CompileFail[] }> {
  const items: unknown[] = [];
  const failed: CompileFail[] = [];
  for (const x of raw) {
    const it = cleanItem(x);
    if (!it || it.kind !== 'html' || !it.src) {
      items.push(x);
      continue;
    }
    const title = it.title || it.name.split('/').pop()!.replace(/\.[jt]sx$/i, '') || '交互稿';
    const key = crypto.createHash('sha256').update(`${it.src}\0${title}\0${it.html}`).digest('hex');
    try {
      let html = cache.get(key);
      if (!html) {
        html = await serial(() => compileTsx(it.html!, { name: it.name, title, jsx: it.src === 'jsx' }));
        cache.set(key, html);
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      }
      const { src: _src, ...rest } = it;
      items.push({ ...rest, title, html });
    } catch (err) {
      failed.push({ name: it.name, title: it.title, error: err instanceof TsxError ? err.message : `编译出错：${(err as Error).message.slice(0, 500)}` });
    }
  }
  return { items, failed };
}

/** 编译失败发回给工人的话 */
export function compileFailText(failed: CompileFail[]): string {
  const parts = failed.map((f) => `- ${f.name}${f.title ? `（「${f.title}」）` : ''}：\n${f.error.replace(/^/gm, '  ')}`);
  return (
    `【系统自动检查】你刚才在 report_status 里交的 React/TSX 交互稿编译失败，没有显示给用户：\n${parts.join('\n')}\n\n` +
    `请改好后再用 report_status 交一次（沿用同一个 title，就是同一份稿的新版本）。` +
    `TSX 稿的要求：单个 .tsx（或 .jsx）文件，export default 一个组件；只能 import ${TSX_LIBS.join('、')}；样式用 Tailwind 的 class；不能 import 别的文件，也不能连外网。`
  );
}

/** 同一会话一小时内最多自动发回几次（工人一直改不好时别来回打转） */
export const FEEDBACK_MAX_PER_HOUR = 3;
const feedbackLog = new Map<string, number[]>();

/** 这次还能不能自动发回（能就记一次） */
export function takeFeedbackSlot(sessionId: string, now = Date.now()): boolean {
  const recent = (feedbackLog.get(sessionId) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= FEEDBACK_MAX_PER_HOUR) {
    feedbackLog.set(sessionId, recent);
    return false;
  }
  recent.push(now);
  feedbackLog.set(sessionId, recent);
  return true;
}
