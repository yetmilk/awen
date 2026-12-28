import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const SRC = fs.readFileSync(path.resolve(import.meta.dirname, '../public/imgviewer.js'), 'utf8');

/** 最小 DOM + 可控 Image 加载桩：用于精确控制慢网乱序、预载、焦点与键盘事件 */
function createEnv() {
  const winListeners = new Map<string, Array<{ fn: Function; capture: boolean }>>();
  const docListeners = new Map<string, Array<{ fn: Function; capture: boolean }>>();
  const rafQueue: Function[] = [];
  const pendingImages: Array<{
    url: string;
    complete: boolean;
    naturalWidth: number;
    load: () => Promise<void>;
    fail: () => Promise<void>;
  }> = [];

  class FakeClassList {
    set = new Set<string>();
    add(...xs: string[]) { for (const x of xs) if (x) this.set.add(x); }
    remove(...xs: string[]) { for (const x of xs) this.set.delete(x); }
    toggle(x: string, force?: boolean) {
      const on = force === undefined ? !this.set.has(x) : !!force;
      if (on) this.set.add(x);
      else this.set.delete(x);
      return on;
    }
    contains(x: string) { return this.set.has(x); }
  }

  class FakeEl {
    tag: string;
    classList = new FakeClassList();
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    listeners = new Map<string, Function[]>();
    children: FakeEl[] = [];
    parentElement: FakeEl | null = null;
    dataset: Record<string, string> = {};
    textContent = '';
    hidden = false;
    tabIndex = 0;
    clientWidth = 900;
    clientHeight = 700;
    offsetWidth = 600;
    offsetHeight = 400;
    private _disabled = false;
    private _src = '';
    currentSrc = '';
    href = '';
    _t: any;

    constructor(tag: string, classes: string[] = []) {
      this.tag = tag.toLowerCase();
      for (const c of classes) this.classList.add(c);
    }

    set className(v: string) {
      this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean));
    }
    get className() { return [...this.classList.set].join(' '); }

    get disabled() { return this._disabled; }
    set disabled(v: boolean) {
      this._disabled = !!v;
      if (this._disabled && document.activeElement === this) {
        // 真实浏览器行为：当前聚焦按钮变 disabled 时焦点掉到 document.body
        document.activeElement = document.body;
      }
    }

    get src() { return this._src; }
    set src(v: string) {
      this._src = String(v);
      this.attrs.set('src', this._src);
    }

    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
      if (k === 'src') this._src = String(v);
      if (k === 'href') this.href = String(v);
    }
    getAttribute(k: string) { return this.attrs.has(k) ? this.attrs.get(k)! : null; }
    removeAttribute(k: string) {
      this.attrs.delete(k);
      if (k === 'src') this._src = '';
    }

    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
    focus() { document.activeElement = this; }
    addEventListener(t: string, fn: Function) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t)!.push(fn);
    }
    click() {
      if (this.disabled) return;
      this.focus();
      const ev = { target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} };
      for (const fn of this.listeners.get('click') || []) fn(ev);
    }

    set innerHTML(html: string) {
      this.children = [];
      const bg = new FakeEl('div', ['iv-bg']);
      const stage = new FakeEl('div', ['iv-stage']);
      const img = new FakeEl('img', ['iv-img']);
      const spin = new FakeEl('div', ['iv-spin']);
      stage.appendChild(img);
      stage.appendChild(spin);
      this.appendChild(bg);
      this.appendChild(stage);
      if (html.includes('iv-prev')) {
        this.appendChild(new FakeEl('button', ['iv-btn', 'iv-nav', 'iv-prev']));
        this.appendChild(new FakeEl('button', ['iv-btn', 'iv-nav', 'iv-next']));
        this.appendChild(new FakeEl('div', ['iv-count']));
      }
      const bar = new FakeEl('div', ['iv-bar']);
      const full = new FakeEl('button', ['iv-btn', 'iv-full']);
      full.hidden = true;
      const save = new FakeEl('button', ['iv-btn', 'iv-save']);
      save.appendChild(new FakeEl('span'));
      const close = new FakeEl('button', ['iv-btn', 'iv-close']);
      bar.appendChild(full);
      bar.appendChild(save);
      bar.appendChild(close);
      this.appendChild(bar);
    }

    matches(sel: string): boolean {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (s.includes('>')) {
          const [left, right] = s.split('>').map((x) => x.trim());
          return this.matches(right) && !!this.parentElement?.matches(left);
        }
        if (s.includes(' ')) {
          const parts = s.split(/\s+/);
          const last = parts.pop()!;
          if (!this.matches(last)) return false;
          let cur = this.parentElement;
          const rest = parts.join(' ');
          while (cur) {
            if (cur.matches(rest)) return true;
            cur = cur.parentElement;
          }
          return false;
        }
        const tagM = /^[a-z]+/i.exec(s);
        if (tagM && this.tag !== tagM[0].toLowerCase()) return false;
        for (const cls of s.match(/\.[a-z0-9_-]+/gi) || []) {
          if (!this.classList.contains(cls.slice(1))) return false;
        }
        for (const attr of s.match(/\[[^\]]+\]/g) || []) {
          const k = attr.slice(1, -1);
          if (!this.attrs.has(k)) return false;
        }
        return true;
      });
    }

    closest(sel: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (node: FakeEl) => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new FakeEl('body');
  const docEl = new FakeEl('html');
  docEl.appendChild(body);
  const document: any = {
    body,
    documentElement: docEl,
    activeElement: body,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: (t: string, fn: Function, capture = false) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t)!.push({ fn, capture: !!capture });
    },
  };

  const syncUrls = new Set<string>();
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    complete = false;
    naturalWidth = 0;
    private _src = '';
    decode() { return Promise.resolve(); }
    get src() { return this._src; }
    set src(url: string) {
      this._src = url;
      if (syncUrls.has(url)) {
        this.complete = true;
        this.naturalWidth = 800;
        return;
      }
      const rec = {
        url,
        complete: false,
        naturalWidth: 0,
        load: async () => {
          this.complete = true;
          this.naturalWidth = 800;
          rec.complete = true;
          rec.naturalWidth = 800;
          this.onload?.();
          await Promise.resolve();
          await Promise.resolve();
        },
        fail: async () => {
          this.onerror?.();
          await Promise.resolve();
          await Promise.resolve();
        },
      };
      pendingImages.push(rec);
    }
  }

  const historyState: { state: any; depth: number } = { state: null, depth: 0 };
  const windowObj: any = {
    parent: null,
    addEventListener: (t: string, fn: Function, capture = false) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t)!.push({ fn, capture: !!capture });
    },
    removeEventListener: (t: string, fn: Function, capture = false) => {
      const list = winListeners.get(t);
      if (!list) return;
      const idx = list.findIndex((x) => x.fn === fn && x.capture === !!capture);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  windowObj.parent = windowObj;

  const history = {
    get state() { return historyState.state; },
    pushState(st: any) { historyState.state = st; historyState.depth++; },
    back() {
      historyState.depth = Math.max(0, historyState.depth - 1);
      historyState.state = null;
      for (const h of winListeners.get('popstate') || []) h.fn({});
    },
  };

  const sandbox: any = {
    window: windowObj,
    document,
    history,
    location: { href: 'http://127.0.0.1:8787/', origin: 'http://127.0.0.1:8787' },
    navigator: { userAgent: 'Mozilla/5.0' },
    URL,
    Image: FakeImage,
    requestAnimationFrame: (fn: Function) => { rafQueue.push(fn); return rafQueue.length; },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    Promise,
    String,
    Number,
    Error,
    S: { mediaUrls: new Map() },
  };
  vm.runInNewContext(SRC, sandbox);

  const flushRaf = () => {
    const q = rafQueue.splice(0);
    for (const fn of q) fn();
  };

  const fireKey = (key: string, opts: { repeat?: boolean; ctrlKey?: boolean } = {}) => {
    let prevented = false;
    let stopped = false;
    const ev = {
      key,
      repeat: !!opts.repeat,
      ctrlKey: !!opts.ctrlKey,
      metaKey: false,
      altKey: false,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    };
    for (const h of [...(winListeners.get('keydown') || [])]) h.fn(ev);
    return { prevented, stopped };
  };

  const fireDocClick = (target: FakeEl) => {
    let stopped = false;
    let prevented = false;
    const ev = {
      button: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target,
      preventDefault() { prevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() { stopped = true; },
    };
    for (const h of [...(docListeners.get('click') || [])]) {
      h.fn(ev);
      if (stopped) break;
    }
    return prevented;
  };

  return {
    viewer: windowObj.awenImageViewer,
    document,
    body,
    FakeEl,
    syncUrls,
    pendingImages,
    winListeners,
    flushRaf,
    fireKey,
    fireDocClick,
    S: sandbox.S,
  };
}

test('慢网切图先藏旧图绝不做旧图残影滑入，快速连切乱序到达不被旧图覆盖', async () => {
  const env = createEnv();
  env.syncUrls.add('http://127.0.0.1:8787/p1.png');
  env.viewer.open([
    { src: 'http://127.0.0.1:8787/p1.png', full: '' },
    { src: 'http://127.0.0.1:8787/p2.png', full: '' },
    { src: 'http://127.0.0.1:8787/p3.png', full: '' },
    { src: 'http://127.0.0.1:8787/p4.png', full: '' },
  ], 0);
  env.flushRaf();

  const iv = env.document.querySelector('.iv');
  const img = iv.querySelector('.iv-img');
  const cnt = iv.querySelector('.iv-count');
  assert.equal(img.src, 'http://127.0.0.1:8787/p1.png');
  assert.equal(cnt.textContent, '1 / 4');
  // 打开第 1 张后会顺手预载紧邻的第 2 张
  const p2Req = env.pendingImages.find((x) => x.url.endsWith('/p2.png'));
  assert.ok(p2Req, '打开第 1 张后自动预载第 2 张');

  // 第 2 张还在下载中时按右键切到第 2 张：计数立刻变 2/4，旧图立刻隐藏（iv-pending），绝不对旧图做滑入
  env.fireKey('ArrowRight');
  assert.equal(cnt.textContent, '2 / 4');
  assert.equal(img.classList.contains('iv-pending'), true, '新图未就绪前旧图隐藏，无残影');
  assert.equal(img.style.opacity, '0');
  assert.equal(img.src, 'http://127.0.0.1:8787/p1.png', '未就绪前不提前替换触发旧图假动画');

  // 还没等第 2 张回来，又连按一次右键到第 3 张
  env.fireKey('ArrowRight');
  assert.equal(cnt.textContent, '3 / 4');
  const p3Req = env.pendingImages.find((x) => x.url.endsWith('/p3.png'));
  assert.ok(p3Req, '第 3 张开始加载');

  // 乱序：第 3 张先加载完，随后较慢的第 2 张才返回
  await p3Req!.load();
  env.flushRaf();
  assert.equal(img.src, 'http://127.0.0.1:8787/p3.png');
  assert.equal(img.classList.contains('iv-pending'), false);

  await p2Req!.load();
  env.flushRaf();
  assert.equal(img.src, 'http://127.0.0.1:8787/p3.png', '后到达的旧目标 p2 绝不覆盖当前 p3');
  assert.equal(cnt.textContent, '3 / 4');

  // 因为 p2 已进入缓存，此时按左键回看 p2 应瞬间显示且无 iv-pending
  env.fireKey('ArrowLeft');
  assert.equal(cnt.textContent, '2 / 4');
  assert.equal(img.src, 'http://127.0.0.1:8787/p2.png');
  assert.equal(img.classList.contains('iv-pending'), false, '已预载/缓存的图切回瞬间展示');

  env.viewer.close();
  assert.equal(env.winListeners.get('keydown')?.length ?? 0, 0, '关闭后卸载全局 keydown 监听');
});

test('点首尾箭头变 disabled 焦点丢失后方向键和 Esc 仍可用，长按 repeat 不连跳多页', async () => {
  const env = createEnv();
  for (const i of [1, 2, 3]) env.syncUrls.add(`http://127.0.0.1:8787/s${i}.png`);
  env.viewer.open([
    { src: 'http://127.0.0.1:8787/s1.png', full: '' },
    { src: 'http://127.0.0.1:8787/s2.png', full: '' },
    { src: 'http://127.0.0.1:8787/s3.png', full: '' },
  ], 0);
  await Promise.resolve();
  await Promise.resolve();
  env.flushRaf();

  const iv = env.document.querySelector('.iv');
  const prev = iv.querySelector('.iv-prev');
  const next = iv.querySelector('.iv-next');
  const cnt = iv.querySelector('.iv-count');

  // 鼠标点下一张直达末页，next 变 disabled
  next.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cnt.textContent, '2 / 3');
  next.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cnt.textContent, '3 / 3');
  assert.equal(next.disabled, true);
  // 即使人为把焦点丢到 body，方向键和 Esc 依然有效
  env.document.activeElement = env.body;
  env.fireKey('ArrowLeft');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cnt.textContent, '2 / 3', '末页按钮 disabled 丢焦点后 ← 仍能切回上一张');

  // 长按 repeat 不应连跳
  const r = env.fireKey('ArrowLeft', { repeat: true });
  assert.equal(r.prevented, true);
  assert.equal(cnt.textContent, '2 / 3', '长按 repeat 不连跳多页');

  // 点上一张回到首页，prev 变 disabled 后再按 → 和 Esc 仍有效
  prev.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cnt.textContent, '1 / 3');
  assert.equal(prev.disabled, true);
  env.document.activeElement = env.body;
  env.fireKey('ArrowRight');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cnt.textContent, '2 / 3', '首页按钮 disabled 丢焦点后 → 仍有效');

  env.fireKey('Escape');
  assert.equal(env.viewer.isOpen(), false, '丢焦点后 Esc 仍可关闭查看器');
});

test('加载失败清空旧图并提示，切到下一张有效图后自动恢复', async () => {
  const env = createEnv();
  env.syncUrls.add('http://127.0.0.1:8787/ok1.png');
  env.viewer.open([
    { src: 'http://127.0.0.1:8787/ok1.png', full: '' },
    { src: 'http://127.0.0.1:8787/bad2.png', full: '' },
    { src: 'http://127.0.0.1:8787/ok3.png', full: '' },
  ], 0);
  const badReq = env.pendingImages.find((x) => x.url.endsWith('/bad2.png'));
  env.fireKey('ArrowRight');
  await badReq!.fail();

  const iv = env.document.querySelector('.iv');
  const img = iv.querySelector('.iv-img');
  const tip = iv.querySelector('.iv-tip');
  assert.equal(img.getAttribute('src'), null, '加载失败清空旧图，不残留上一张');
  assert.equal(img.classList.contains('iv-pending'), true);
  assert.equal(tip.classList.contains('err'), true);
  assert.match(tip.textContent, /失败/);

  env.fireKey('ArrowRight');
  const ok3Req = env.pendingImages.find((x) => x.url.endsWith('/ok3.png'));
  await ok3Req!.load();
  env.flushRaf();
  assert.equal(img.src, 'http://127.0.0.1:8787/ok3.png');
  assert.equal(img.classList.contains('iv-pending'), false);
  assert.equal(tip.hidden, true, '切到正常图后自动收起旧错误提示');
  env.viewer.close();
});

test('含 .accept-extra 折叠图与验收卡（.need-item）内多图均按原顺序完整收集不跳页', async () => {
  const env = createEnv();
  // 在 .need-item（无 .msg 祖先）里放 6 张图，后 2 张带 accept-extra
  const card = new env.FakeEl('div', ['pcard', 'need-item']);
  const wrap = new env.FakeEl('div', ['accept-media-wrap']);
  const grid = new env.FakeEl('div', ['dl-grid']);
  const imgs: any[] = [];
  for (let i = 1; i <= 6; i++) {
    const url = `http://127.0.0.1:8787/slide-${i}.png`;
    env.syncUrls.add(url);
    const fig = new env.FakeEl('figure', i > 4 ? ['accept-extra', 'media', 'dl-item'] : ['media', 'dl-item']);
    fig.dataset.mid = `m${i}`;
    const a = new env.FakeEl('a', ['dl-open']);
    a.setAttribute('href', url);
    const img = new env.FakeEl('img', ['dl-img']);
    // 模拟第 6 张还在 S.mediaUrls 缓存中、DOM src 尚未写回的边界情况
    if (i < 6) img.src = url;
    else env.S.mediaUrls.set(`m${i}`, { file: url });
    a.appendChild(img);
    fig.appendChild(a);
    grid.appendChild(fig);
    imgs.push(img);
  }
  wrap.appendChild(grid);
  card.appendChild(wrap);
  env.body.appendChild(card);

  const prevented = env.fireDocClick(imgs[0]);
  assert.equal(prevented, true);
  assert.equal(env.viewer.isOpen(), true);
  const iv = env.document.querySelector('.iv');
  const cnt = iv.querySelector('.iv-count');
  const stageImg = iv.querySelector('.iv-img');
  assert.equal(cnt.textContent, '1 / 6');
  assert.equal(stageImg.src, 'http://127.0.0.1:8787/slide-1.png');

  for (let i = 2; i <= 6; i++) {
    env.fireKey('ArrowRight');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(cnt.textContent, `${i} / 6`, `逐张顺序切换不跳页：第 ${i} 张`);
    assert.equal(stageImg.src, `http://127.0.0.1:8787/slide-${i}.png`);
  }
  env.viewer.close();
});
