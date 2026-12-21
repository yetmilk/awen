'use strict';

// ============ 设置 → AI 模型 → 模型账号和额度（#/settings/models） ============
// 先选电脑，Claude 账号与 ChatGPT / OpenAI 分组显示；点“接入”展开，选「订阅登录」（Codex 设备码，手机上就能做完）或「API Key」。
// 凭据只存在那台电脑上：
// - API Key：用那台电脑上报的公钥在手机上加密（WebCrypto RSA-OAEP / SHA-256）后再发，relay 只转发密文；输入框的内容不存 storage、不回显；
// - 订阅登录：电脑上跑 codex login --device-auth，这里显示登录页地址和一次性验证码，用户在手机浏览器里登录。
// 数据走 WebSocket：connect_get / connect_action（relay/src/connect.ts）。
// 本文件在 settings.js 之后、app.js 之前加载；用到的 S、$、esc、ic、request、toast、setConfirm、route、setRow 都是全局的。

const CN = { data: null, err: '', loading: false, open: {}, tab: {}, busy: {}, poll: null, tries: 0 };
const CN_SRC_HINT = { codex_cache: 'Codex 自带的型号列表（ChatGPT 订阅能用的）', openai_api: 'OpenAI /v1/models 接口', anthropic_api: 'Anthropic /v1/models 接口' };

function cnLoad(quiet) {
  if (CN.loading) return;
  CN.loading = true;
  request({ t: 'connect_get' })
    .then((d) => {
      CN.data = d;
      CN.err = '';
      CN.tries = 0;
    })
    .catch((err) => {
      CN.err = err.message;
      if (/未连接/.test(err.message) && CN.tries++ < 15) setTimeout(() => cnLoad(true), 1000);
    })
    .finally(() => {
      CN.loading = false;
      if (!quiet || CN.data) cnPaint();
    });
}

function settingsModels() {
  setTimeout(() => cnLoad(!!CN.data), 0);
  cnPollOn();
  return `<div id="cn-body">${cnBody()}</div>`;
}

/** 在这一页时定时刷新（登录、安装、测试的进度都是电脑上报的） */
function cnPollOn() {
  if (CN.poll) return;
  CN.poll = setInterval(() => {
    const r = route();
    if (r.name !== 'settings' || r.sub !== 'models') return cnPollOff();
    const active = (CN.data?.machines ?? []).some((m) => m.state && (m.state.codex.installing || m.state.busy || ['starting', 'code'].includes(m.state.login?.phase) || (typeof gmActive === 'function' && gmActive(m))));
    if (active || Date.now() % 10_000 < 2_000) cnLoad(true);
  }, 2000);
}
function cnPollOff() {
  clearInterval(CN.poll);
  CN.poll = null;
}

/** 重画（正在输入的 Key 不能被冲掉：只在内存里倒一下，不进 storage） */
function cnPaint() {
  const b = $('#cn-body');
  if (!b) return;
  const drafts = {};
  for (const el of b.querySelectorAll('[data-cn-key]')) drafts[el.dataset.cnKey] = el.value;
  const focus = document.activeElement?.dataset?.cnKey;
  const keep = $('#settings-page')?.scrollTop;
  const html = cnBody();
  if (b.__html === html) return; // 轮询拿到的内容没变：不重画，免得闪一下、滚动跳
  b.__html = html;
  b.innerHTML = html;
  fillLocalSettings();
  for (const el of b.querySelectorAll('[data-cn-key]')) {
    el.value = drafts[el.dataset.cnKey] ?? '';
    if (focus === el.dataset.cnKey) el.focus();
  }
  if (keep != null) $('#settings-page').scrollTop = keep;
}

function cnBody() {
  const d = CN.data;
  if (!d) return CN.err ? `<p class="err-text small sg-empty">读不到：${esc(CN.err)} <button class="small-btn ghost" data-action="cn-reload">重试</button></p>` : '<p class="muted small sg-empty">正在读取…</p>';
  const id = route().id;
  const ms = setMachines();
  if (!id) {
    if (setFlat()) return cnAllBody(d); // 手机：所有电脑的账号放一页（setmobile.js）
    const links = ms.map(x => {
      const state = d.machines.find(m => m.id === x.id)?.state;
      const count = x.m?.claudeAccounts?.profiles.length;
      const info = [count != null && `Claude ${count} 个账号`, state && (state.chatgpt ? 'ChatGPT 已登录' : 'ChatGPT 没登录'), state?.apiKey && '已接入 API Key', state?.gemini?.loggedIn && 'Gemini 已登录'];
      return settingsLink('models/' + encodeURIComponent(x.id), esc(x.name), 'monitor', x.online ? info.filter(Boolean).join(' · ') || '在线' : '离线');
    });
    return setHeading('选一台电脑', 'machine') + setGroup('', links.join('') || setRow('添加电脑', '先连上一台电脑', '', '#/settings/add')) +
      '<p class="hint">账号接在哪台电脑上，就只在那台电脑上用。Key 和登录凭据只存在那台电脑上。</p>';
  }
  const x = ms.find(x => x.id === id);
  const m = d.machines.find(m => m.id === id);
  if (!x && !m) return '<p class="sg-empty">没有这台电脑</p>';
  const claude = x?.m?.online ? settingsClaude(x.m, m?.providers.find(p => p.id === 'claude')) : setGroup('', setRow('电脑离线', '连上以后可以管理模型账号'));
  return claude + (m ? setHeading('ChatGPT（OpenAI）', 'machine') + cnCard(m) : '') + (m && typeof gmSection === 'function' ? gmSection(m) : '') +
    setRelated([['model', 'AI 模型'], ['m/' + encodeURIComponent(id), '电脑状态']]);
}

const cnTag = (cls, txt) => `<span class="rt-tag ${cls}">${txt}</span>`;

function cnCard(m) {
  const head = `<div class="cn-h"><span class="online-dot${m.online ? ' on' : ''}"></span><b>${esc(m.name)}</b><small>${netStateLabel(m)}</small></div>`;
  if (!m.supported) return `<div class="card cn-card">${head}<p class="rt-warn">这台电脑的电脑端是旧版，不能在手机上接入：先在 <a href="#/settings/m/${encodeURIComponent(m.id)}">设置 → 电脑 → ${esc(m.name)}</a> 里更新。</p></div>`;
  const st = m.state ?? { codex: { installed: false }, chatgpt: false };
  const oa = m.providers.find((p) => p.id === 'openai');
  const have = [st.chatgpt ? 'ChatGPT 订阅已登录' : '', st.apiKey ? `API Key …${esc(st.apiKey.tail)}` : ''].filter(Boolean).join(' · ');
  const open = !!CN.open[m.id];
  const oRow = `<div class="cn-row"><i class="rt-dot rt-openai"></i><div class="row-main"><div class="sg-title">ChatGPT / OpenAI${oa?.canImage ? ' <span class="rt-tag p">能画图</span>' : ''}</div><div class="sg-sub">${have || '还没接入：接入后能把画图、看图等活交给 OpenAI 的模型'}</div>${cnLists(oa)}</div>
    <button type="button" class="small-btn${have ? ' ghost' : ''}" data-action="cn-open" data-m="${esc(m.id)}" aria-expanded="${open}"${m.online ? '' : ' disabled'}>${open ? '收起' : have ? '管理' : '接入'}</button></div>`;
  return `<div class="card cn-card" data-cn-m="${esc(m.id)}">${head}${oRow}${open ? cnPanel(m, st) : ''}${m.online ? '' : '<p class="hint">电脑离线：开机、电脑端连上后才能接入。</p>'}</div>`;
}

/** 这家在这台电脑上拿到的型号列表：来源 + 个数 */
function cnLists(p) {
  if (!p?.lists?.length) return '';
  return `<div class="cn-lists">${p.lists
    .map((l) => `<span title="${esc(CN_SRC_HINT[l.source] ?? '')}">${esc(l.label)}：${l.error ? `<span class="err-text">${esc(l.error)}</span>` : `${l.count} 个型号`}</span>`)
    .join('')}</div>`;
}

function cnPanel(m, st) {
  const tab = CN.tab[m.id] ?? (st.apiKey && !st.chatgpt ? 'key' : 'sub');
  const seg = `<div class="cn-seg" role="tablist">
      <button type="button" role="tab" class="${tab === 'sub' ? 'on' : ''}" aria-selected="${tab === 'sub'}" data-action="cn-tab" data-m="${esc(m.id)}" data-v="sub"><b>ChatGPT 订阅登录</b><small>ChatGPT Plus / Pro，不另外花钱，能画图</small></button>
      <button type="button" role="tab" class="${tab === 'key' ? 'on' : ''}" aria-selected="${tab === 'key'}" data-action="cn-tab" data-m="${esc(m.id)}" data-v="key"><b>OpenAI API Key</b><small>按用量付费，能画图、联网调研</small></button></div>`;
  const busy = CN.busy[m.id] || st.busy;
  const test = st.test && st.test.which === (tab === 'sub' ? 'subscription' : 'key') ? `<p class="cn-test ${st.test.ok ? 'ok' : 'bad'}">${st.test.ok ? '✓' : '✗'} ${esc(st.test.message)}</p>` : '';
  return `<div class="cn-panel">${seg}${tab === 'sub' ? cnSub(m, st, busy) : cnKey(m, st, busy)}${test}${busy ? `<p class="hint">${esc(busy)}…</p>` : ''}</div>`;
}

const cnSteps = (arr) => `<ol class="cn-steps">${arr.map((s) => `<li>${s}</li>`).join('')}</ol>`;

function cnSub(m, st, busy) {
  const mid = esc(m.id);
  const dis = busy ? ' disabled' : '';
  if (!st.codex.installed)
    return `${cnSteps(['订阅登录要用 OpenAI 的 Codex（命令行工具）。先在这台电脑上装好它：点下面的按钮，电脑会自己装（约 1 分钟）。', '装好后点“开始登录”，这里会出现一个网址和验证码，在手机浏览器里就能登录完。'])}
      ${st.codex.error ? `<p class="rt-warn">没装上：${esc(st.codex.error)}</p>` : ''}
      <div class="rt-acts"><button type="button" class="small-btn" data-action="cn-do" data-m="${mid}" data-a="install_codex"${st.codex.installing ? ' disabled' : dis}>${st.codex.installing ? '⏳ 正在电脑上安装 Codex…' : '在电脑上安装 Codex'}</button></div>`;
  const ver = `<p class="hint">Codex ${esc(st.codex.version ?? '')} 已装在这台电脑上</p>`;
  if (st.chatgpt)
    return `<p class="cn-ok">✓ 已用 ChatGPT 账号登录。交给 OpenAI 型号的活在这台电脑上用 Codex 跑，走你的订阅额度。</p>${ver}
      <div class="rt-acts"><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="test_subscription"${dis}>测试连接</button><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="refresh_models"${dis}>刷新型号列表</button><button type="button" class="small-btn rt-danger" data-action="cn-logout" data-m="${mid}"${dis}>退出登录</button></div>`;
  const lg = st.login;
  if (lg?.phase === 'starting') return `<p class="cn-ok">⏳ 正在电脑上启动登录，几秒后出现验证码…</p><div class="rt-acts"><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="login_cancel">取消</button></div>`;
  if (lg?.phase === 'code') {
    const left = lg.expiresAt ? Math.max(0, Math.round((lg.expiresAt - Date.now()) / 60000)) : 0;
    return `${cnSteps([
      `打开登录页：<a class="cn-link" href="${esc(lg.url ?? '')}" target="_blank" rel="noopener noreferrer">${esc(lg.url ?? '')}</a>`,
      '用你的 ChatGPT 账号登录（手机上能登录就行，不用回电脑）',
      '登录页让你填验证码时，填下面这个：',
    ])}
      <div class="cn-code"><b>${esc(lg.code ?? '')}</b><button type="button" class="small-btn ghost" data-action="cn-copy" data-v="${esc(lg.code ?? '')}">复制</button></div>
      <p class="hint">${left ? `约 ${left} 分钟内有效。` : ''}登录完回到这里，几秒内自动变成“已登录”。验证码只对这次登录有效，别发给别人。</p>
      <div class="rt-acts"><a class="small-btn" href="${esc(lg.url ?? '')}" target="_blank" rel="noopener noreferrer">打开登录页</a><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="login_cancel">取消</button></div>`;
  }
  const fail = lg?.phase === 'failed' ? `<p class="rt-warn">登录没成功：${esc(lg.error ?? '')}</p>` : '';
  return `${fail}${cnSteps(['点“开始登录”：电脑上会启动 Codex 登录，这里出现一个网址和验证码。', '在手机浏览器里打开网址、用 ChatGPT 账号登录、填验证码。', '回到这里，自动显示“已登录”。'])}${ver}
    <p class="hint">如果登录页说没有开启设备码登录：在 ChatGPT 网页的 设置 → 安全 里打开“允许设备码登录”（或让工作区管理员打开）再试。</p>
    <div class="rt-acts"><button type="button" class="small-btn" data-action="cn-do" data-m="${mid}" data-a="login_start"${dis}>${fail ? '重新登录' : '开始登录'}</button></div>`;
}

function cnKey(m, st, busy) {
  const mid = esc(m.id);
  const dis = busy ? ' disabled' : '';
  const k = st.apiKey;
  const saved = k
    ? `<p class="cn-ok">✓ 已保存 API Key（…${esc(k.tail)}）${k.from === 'secrets' ? '，只存在这台电脑上' : k.from === 'env' ? '，来自这台电脑的环境变量 OPENAI_API_KEY' : '，写在这台电脑的 config.json 里'}。</p>
      <div class="rt-acts"><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="test_key"${dis}>测试连接</button><button type="button" class="small-btn ghost" data-action="cn-do" data-m="${mid}" data-a="refresh_models"${dis}>刷新型号列表</button>${k.from === 'secrets' ? `<button type="button" class="small-btn rt-danger" data-action="cn-rmkey" data-m="${mid}"${dis}>删除 Key</button>` : ''}</div>`
    : '';
  return `${saved}${cnSteps([
    '在手机浏览器打开 <a class="cn-link" href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">platform.openai.com/api-keys</a>，登录后点 “Create new secret key”，复制。',
    `粘贴到下面，点“${k ? '换成这个 Key' : '保存并测试'}”。会先测一遍，能用才保存。`,
  ])}
    <div class="cn-keyin"><input type="password" data-cn-key="${mid}" placeholder="sk-…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="OpenAI API Key"><button type="button" class="small-btn" data-action="cn-setkey" data-m="${mid}"${dis}>${k ? '换成这个 Key' : '保存并测试'}</button></div>
    <p class="hint">🔒 Key 在手机上用这台电脑的公钥加密后才发出，服务器只转发看不懂的密文；电脑解开后存在本机（只有你的系统账号能读），以后只显示末 4 位。API 按用量付费，记得在 OpenAI 后台设个用量上限。</p>`;
}

// ---------- 交互 ----------

async function cnAct(mid, action, extra = {}, okText = '') {
  if (CN.busy[mid]) return;
  CN.busy[mid] = { install_codex: '正在开始安装', login_start: '正在启动登录', set_key: '正在测试 Key', test_key: '正在测试', test_subscription: '正在测试', refresh_models: '正在刷新型号列表', logout: '正在退出', remove_key: '正在删除' }[action] ?? '请稍候';
  cnPaint();
  try {
    const r = await request({ t: 'connect_action', machineId: mid, action, ...extra });
    if (okText) toast(typeof okText === 'function' ? okText(r) : okText);
    return r;
  } catch (err) {
    toast(err.message, 'err');
    throw err;
  } finally {
    delete CN.busy[mid];
    cnLoad(true);
  }
}

const cnB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

/** 用那台电脑的公钥加密 Key（RSA-OAEP / SHA-256） */
async function cnEncrypt(pubKey, text) {
  if (!crypto?.subtle) throw new Error('这个浏览器不能加密（要用 https 打开 Awen）');
  const der = Uint8Array.from(atob(pubKey), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  return cnB64(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(text)));
}

Object.assign(SETTINGS_UI_ACTIONS, {
  'cn-reload': () => ((CN.data = null), (CN.err = ''), cnPaint(), cnLoad()),
  'cn-open': (el) => {
    CN.open[el.dataset.m] = !CN.open[el.dataset.m];
    cnPaint();
    if (CN.open[el.dataset.m]) navGrow(document.querySelector(`[data-cn-m="${CSS.escape(el.dataset.m)}"] .cn-panel`)); // 展开有过渡（navanim.js）
  },
  'cn-tab': (el) => {
    CN.tab[el.dataset.m] = el.dataset.v;
    cnPaint();
  },
  'cn-do': (el) => {
    const a = el.dataset.a;
    const ok = { install_codex: '电脑开始安装 Codex，装好会自动显示', refresh_models: '已刷新', login_cancel: '已取消登录', test_key: (r) => (r?.ok ? '连接正常' : '测试没通过，看卡片里的说明'), test_subscription: (r) => (r?.ok ? '连接正常' : '测试没通过，看卡片里的说明') }[a];
    cnAct(el.dataset.m, a, {}, ok).catch(() => {});
  },
  'cn-copy': (el) => {
    const v = el.dataset.v;
    (navigator.clipboard?.writeText(v) ?? Promise.reject()).then(
      () => toast('验证码已复制'),
      () => toast(`复制不了，手动输入：${v}`),
    );
  },
  'cn-logout': (el) => setConfirm('退出 ChatGPT 登录？', '退出登录', '这台电脑上交给 OpenAI 型号的活会改用 API Key（如果有），没有就退回 Claude。', () => cnAct(el.dataset.m, 'logout', {}, '已退出登录').catch(() => {})),
  'cn-rmkey': (el) => setConfirm('删除这台电脑上的 API Key？', '删除', 'Key 从这台电脑上删掉；OpenAI 后台的 Key 还在，不用了可以去那里作废。', () => cnAct(el.dataset.m, 'remove_key', {}, '已删除').catch(() => {})),
  'cn-setkey': async (el) => {
    const mid = el.dataset.m;
    const input = document.querySelector(`[data-cn-key="${CSS.escape(mid)}"]`);
    const key = (input?.value ?? '').trim();
    if (!/^sk-[A-Za-z0-9_\-]{20,300}$/.test(key)) return toast('这不像 OpenAI 的 API Key（应以 sk- 开头）', 'err');
    const m = CN.data?.machines.find((x) => x.id === mid);
    if (!m?.state?.pubKey) return toast('还没拿到这台电脑的加密公钥：等几秒再试', 'err');
    let enc;
    try {
      enc = await cnEncrypt(m.state.pubKey, key);
    } catch (err) {
      return toast(err.message, 'err');
    }
    try {
      const r = await cnAct(mid, 'set_key', { enc }, (x) => `Key 能用，已保存（…${x?.tail ?? ''}，${x?.models ?? 0} 个型号）`);
      if (r) {
        if (input) input.value = '';
        for (const x of document.querySelectorAll('[data-cn-key]')) if (x.dataset.cnKey === mid) x.value = '';
      }
    } catch {
      /* 已提示；Key 留在输入框里方便改 */
    }
  },
});
