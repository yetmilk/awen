// 桌面端聊天消息本机路径识别、存在性校验与轻量打开/定位测试（localpath.js + pathref.js + app.js markdown）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const pub = (f: string) => fs.readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');

class FakeEl {
  tagName: string;
  className = '';
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  title = '';
  innerHTML = '';
  isConnected = true;
  nextElementSibling: FakeEl | null = null;
  removed = false;

  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') this.className = v;
      else if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = v;
      } else this.attrs[k] = v;
    }
  }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const save = (s: Set<string>) => { this.className = [...s].join(' '); };
    return {
      contains: (c: string) => getSet().has(c),
      add: (...cs: string[]) => { const s = getSet(); cs.forEach((c) => s.add(c)); save(s); },
      remove: (...cs: string[]) => { const s = getSet(); cs.forEach((c) => s.delete(c)); save(s); },
    };
  }

  setAttribute(k: string, v: string) {
    if (k === 'title') this.title = v;
    else this.attrs[k] = v;
  }

  removeAttribute(k: string) {
    if (k === 'title') this.title = '';
    else if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[key];
    } else delete this.attrs[k];
  }

  insertAdjacentElement(pos: string, el: FakeEl) {
    if (pos === 'afterend') this.nextElementSibling = el;
  }

  remove() {
    this.removed = true;
  }

  closest() {
    return null;
  }
}

function loadEnv(desktop: Record<string, any> | null) {
  const toasts: [string, string | undefined][] = [];
  const ctx: Record<string, any> = {
    document: {
      readyState: 'complete',
      body: null,
      addEventListener() {},
      querySelectorAll: () => [],
      createElement: (tag: string) => new FakeEl(tag),
    },
    addEventListener() {},
    Element: FakeEl,
    console,
    setTimeout,
    clearTimeout,
    toast: (msg: string, type?: string) => toasts.push([msg, type]),
    errandDesktop: desktop || undefined,
    S: { projects: [], sessions: new Map(), tasks: [] },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['taskdetail.js', 'mdview.js', 'localpath.js', 'pathref.js']) {
    vm.runInContext(pub(f), ctx);
  }
  const app = pub('app.js');
  const cut = app.slice(app.indexOf('/** 行内代码；像文件路径的'), app.indexOf('// ============ 事件绑定'));
  vm.runInContext(
    `const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); const mediaKind = () => null;\n${cut}\nwindow.markdown = markdown;`,
    ctx,
  );
  return {
    ctx,
    toasts,
    md: ctx.markdown as (s: string) => string,
    LP: ctx.AwenLocalPath,
    PR: ctx.AwenPathRef,
  };
}

/** 从 markdown 渲染出的 HTML 提取所有 .lp-ref 节点用于测试 scan() */
function extractLpRefs(html: string): FakeEl[] {
  const out: FakeEl[] = [];
  const re = /<(code|span)\s+([^>]*class="[^"]*\blp-ref\b[^"]*"[^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs: Record<string, string> = {};
    for (const am of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) {
      attrs[am[1]] = am[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    }
    out.push(new FakeEl(m[1], attrs));
  }
  return out;
}

test('手机端与纯网页端：保持原样，不渲染本机路径芯片，不报错', () => {
  const { md, LP } = loadEnv(null);
  assert.equal(LP.isLocalPathCandidate('/Users/alice/Documents/demo-docs/2026-项目演示稿.html'), false);
  assert.equal(LP.isLocalPathCandidate('~/Documents/demo-docs'), false);

  const h = md(
    '看 ~/Documents/demo-docs 和 `/Users/alice/Documents/demo-docs/2026-项目演示稿.html` 以及 /Users/alice/.errand/wt/a/_deliverables/示例角色设定.md',
  );
  assert.doesNotMatch(h, /\blp-ref\b|\blp-reveal\b/);
  assert.match(h, /~\/Documents\/demo-docs/);
});

test('桌面端 macOS：识别行内代码与正文中的中文路径、目录路径与 ~/ 路径，不误伤 URL/API/代码块', () => {
  const { md, LP } = loadEnv({ isDesktopApp: true, platform: 'darwin' });

  // 三个真实反馈路径（裸文本 & 行内代码 & 中文紧贴）
  const msg = [
    '演示稿在 /Users/alice/Documents/demo-docs/2026-项目演示稿.html里，目录在 ~/Documents/demo-docs。',
    '交付物保存在`/Users/alice/.errand/wt/errand/4453/_deliverables/示例角色设定.md`里。',
    '直接写中文紧贴~/Documents/demo-docs 也能认。',
    '不要误伤 https://example.com/Users/alice/demo.html 和 /api/version 与 `/v1/users/list`。',
    '```bash\ncat /Users/alice/Documents/in-codeblock.txt\n```',
  ].join('\n\n');

  const h = md(msg);
  const refs = extractLpRefs(h);
  const paths = refs.map((r) => r.dataset.path);

  assert.ok(paths.includes('/Users/alice/Documents/demo-docs/2026-项目演示稿.html'), `应识别含中文绝对路径，实际: ${paths}`);
  assert.ok(paths.includes('~/Documents/demo-docs'), `应识别 ~/ 目录路径，实际: ${paths}`);
  assert.ok(
    paths.includes('/Users/alice/.errand/wt/errand/4453/_deliverables/示例角色设定.md'),
    `应识别行内代码中文路径，实际: ${paths}`,
  );
  assert.equal(paths.filter((p) => p === '~/Documents/demo-docs').length, 2, '带空格与中文紧贴两处 ~/ 目录都应识别');

  // 不误伤 URL、API 路由、代码块
  assert.match(h, /<a[^>]*href="https:\/\/example\.com\/Users\/alice\/demo\.html"/);
  assert.ok(!paths.some((p) => p.includes('example.com')));
  assert.ok(!paths.some((p) => p.includes('/api/version') || p.includes('/v1/users')));
  assert.ok(!paths.some((p) => p.includes('in-codeblock.txt')));

  // 危险协议与路径穿越不识别
  assert.equal(LP.isLocalPathCandidate('javascript:alert(1)'), false);
  assert.equal(LP.isLocalPathCandidate('~/Documents/../../etc/passwd'), false);
  assert.equal(LP.isLocalPathCandidate('C:\\Users\\alice\\a.txt'), false, 'Mac 平台不把 Windows 路径当本机路径');
});

test('桌面端 Windows：识别盘符路径与 ~\\ 路径，不误伤 Mac 路径', () => {
  const { md, LP } = loadEnv({ isDesktopApp: true, platform: 'win32' });
  assert.equal(LP.isLocalPathCandidate('C:\\Users\\alice\\Documents\\汇报2026.html'), true);
  assert.equal(LP.isLocalPathCandidate('~\\Documents\\demo-docs'), true);
  assert.equal(LP.isLocalPathCandidate('/Users/alice/Documents/a.html'), false);
  assert.equal(LP.isLocalPathCandidate('\\\\server\\share\\a.txt'), false);

  const h = md('文件在 C:\\Users\\alice\\Documents\\汇报2026.html，目录在 `~\\Documents\\demo-docs`');
  const paths = extractLpRefs(h).map((r) => r.dataset.path);
  assert.deepEqual(paths, ['C:\\Users\\alice\\Documents\\汇报2026.html', '~\\Documents\\demo-docs']);
});

test('存在性校验 scan() 与点击交互：仅本机存在且允许的路径激活，不存在/敏感路径还原纯文本，可执行文件提示定位', async () => {
  const calls: any[] = [];
  const { md, LP, toasts } = loadEnv({
    isDesktopApp: true,
    platform: 'darwin',
    statLocalPaths: async (paths: string[]) => {
      calls.push(['stat', paths]);
      return {
        '/Users/alice/Documents/demo-docs/2026-项目演示稿.html': { exists: true, allowed: true, isDir: false, executable: false },
        '~/Documents/demo-docs': { exists: true, allowed: true, isDir: true, executable: false },
        '~/Documents/run.sh': { exists: true, allowed: true, isDir: false, executable: true },
        '~/Documents/missing.html': { exists: false, allowed: false, isDir: false, executable: false },
        '~/.ssh/id_rsa': { exists: false, allowed: false, isDir: false, executable: false },
      };
    },
    openLocalPath: async (p: string) => {
      calls.push(['open', p]);
      if (p === '~/Documents/run.sh') return { ok: true, action: 'revealed', reason: 'executable', path: '/Users/alice/Documents/run.sh' };
      if (p === '~/Documents/deleted.html') throw new Error("Error invoking remote method 'errand:openLocalPath': Error: 这台电脑上没有这个文件（可能在别的电脑上，或已被删除）");
      return { ok: true, action: 'opened', path: p };
    },
    revealInFinder: async (p: string, opts: any) => {
      calls.push(['reveal', p, opts]);
      return true;
    },
  });

  const h = md(
    [
      '演示稿 /Users/alice/Documents/demo-docs/2026-项目演示稿.html',
      '目录 ~/Documents/demo-docs',
      '脚本 `~/Documents/run.sh`',
      '缺失 ~/Documents/missing.html',
      '密钥 `~/.ssh/id_rsa`',
    ].join('\n'),
  );
  const refs = extractLpRefs(h);
  const root = { querySelectorAll: () => refs };

  await LP.scan(root);

  const byPath = Object.fromEntries(refs.map((el) => [el.dataset.path, el]));
  // 存在的普通文件、目录、脚本激活，并附带访达小按钮
  assert.equal(byPath['/Users/alice/Documents/demo-docs/2026-项目演示稿.html'].classList.contains('lp-ready'), true);
  assert.equal(byPath['/Users/alice/Documents/demo-docs/2026-项目演示稿.html'].nextElementSibling?.className, 'lp-reveal');
  assert.equal(byPath['~/Documents/demo-docs'].classList.contains('lp-dir'), true);
  assert.equal(byPath['~/Documents/run.sh'].classList.contains('lp-exec'), true);

  // 不存在和敏感路径退回纯文本（无 lp-ready、无 data-action、无访达按钮）
  assert.equal(byPath['~/Documents/missing.html'].classList.contains('lp-ready'), false);
  assert.equal(byPath['~/Documents/missing.html'].dataset.action, undefined);
  assert.equal(byPath['~/Documents/missing.html'].nextElementSibling, null);
  assert.equal(byPath['~/.ssh/id_rsa'].classList.contains('lp-ready'), false);
  assert.equal(byPath['~/.ssh/id_rsa'].dataset.action, undefined);

  // 点击普通文件、可执行脚本、不存在文件、定位按钮
  await LP.openLocal('/Users/alice/Documents/demo-docs/2026-项目演示稿.html');
  await LP.openLocal('~/Documents/run.sh');
  assert.ok(toasts.some(([m]) => /安全起见.*访达.*未直接运行/.test(m)), `应提示脚本未直接运行: ${JSON.stringify(toasts)}`);

  await LP.openLocal('~/Documents/deleted.html');
  assert.ok(toasts.some(([m, t]) => /没有这个文件/.test(m) && t === 'err'), `不存在文件应给轻量错误提示: ${JSON.stringify(toasts)}`);

  await LP.revealLocal('~/Documents/demo-docs');
  assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(['reveal', '~/Documents/demo-docs', { homeOnly: true }]));
});

test('旧版桌面壳兼容：无 statLocalPaths / openLocalPath 时优雅降级为 revealInFinder，不崩溃', async () => {
  const revealed: string[] = [];
  const { md, LP } = loadEnv({
    isDesktopApp: true,
    platform: 'darwin',
    revealInFinder: async (p: string) => { revealed.push(p); return true; },
  });
  const refs = extractLpRefs(md('看 ~/Documents/demo-docs'));
  await LP.scan({ querySelectorAll: () => refs });
  assert.equal(refs[0].classList.contains('lp-ready'), true);
  await LP.openLocal('~/Documents/demo-docs');
  assert.deepEqual(revealed, ['~/Documents/demo-docs']);
});
