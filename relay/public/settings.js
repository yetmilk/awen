'use strict';

// ============ 设置（#/settings 及子页） ============
// 首页是分组列表（这台手机 / 电脑 / AI 助手 / 项目 / 账号与安全），每行一句摘要，点进子页：
//   #/settings/notify        通知（App 里只显示 App 推送；浏览器里是网页推送、ntfy）
//   #/settings/version       版本（手机 App 安装包、网页分开说）
//   #/settings/m/<电脑 id>   一台电脑：电脑端版本和更新、内存、硬盘、资源保护、这台的 Claude 账号、接入令牌
//   #/settings/add           添加电脑（装桌面 App + 配对，见 pairing.js；高级里手动生成接入令牌）
//   #/settings/ai            模型和工作方式
//   #/settings/p/<项目 id>   一个项目：简介、工人怎么分工、要带进独立分支的本地文件，一个保存
//   #/settings/account       我的账号：用户名、时区、改密码
//   #/settings/security      终端和接入令牌
//   #/settings/members       成员（管理员）
//   #/settings/feedback      反馈问题（feedback.js：Awen 本身的毛病告诉开发者，发前看全部内容）
// “记忆”是 #/settings/prefs 和 #/settings/memory 两个标签（app.js 的 renderPrefs / renderMemory）。
// App 才有的东西（App 推送、App 更新）由 native.js 填进 data-nslot 的占位里，只出现在这些占位处。
// 本文件在 app.js 之前加载，只定义函数；用到的 S、view、esc、ic、api、request、toast、sheet… 都是 app.js 的全局。

const SETTINGS_TITLE = { notify: '通知', version: '版本', ai: '模型和工作方式', account: '我的账号', security: '终端和接入令牌', members: '成员', add: '添加电脑', rules: '规则', feedback: '反馈问题', routing: '按能力分工', models: '模型账号' };
const ISO_TEXT = { worktree: '各干各的', shared: '排队一个一个来' };
/** 在安卓 App / 桌面版里（native.js 会接管推送和 App 更新） */
const setInApp = () => !!window.ErrandAndroid?.isApp || /ErrandAndroid\//.test(navigator.userAgent);
const setInDesktop = () => !!window.errandDesktop?.isDesktopApp;

/** 一行：标题、摘要、右边的值 / 按钮；href 有值就整行可点（带 ›） */
function setRow(title, sub = '', right = '', href = '', attrs = '') {
  const inner = `<div class="row-main"><div class="sg-title">${title}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right ? `<span class="sg-right">${right}</span>` : ''}`;
  return href
    ? `<a class="row sg-row sg-tap" href="${href}" ${attrs}>${inner}<span class="sg-chev">${ic('right')}</span></a>`
    : `<div class="row sg-row" ${attrs}>${inner}</div>`;
}
/** 点了做事（不跳页）的一行 */
const setActRow = (title, sub, right, action, attrs = '') =>
  `<button type="button" class="row sg-row sg-tap sg-btnrow" data-action="${action}" ${attrs}><div class="row-main"><div class="sg-title">${title}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right ? `<span class="sg-right">${right}</span>` : ''}<span class="sg-chev">${ic('right')}</span></button>`;
const setSwitch = (attrs, on, label) => `<label class="sg-switch"><input type="checkbox" ${attrs}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></label>`;
const setGroup = (title, rows) => `${title ? `<h2>${title}</h2>` : ''}<div class="list sg-list">${rows}</div>`;
const warnTxt = (t) => `<span class="warn">${t}</span>`;

/** 确认弹层（代替浏览器的 confirm 框） */
function setConfirm(title, label, desc, fn) {
  sheet(title, [{ label, sub: desc, danger: true, fn }]);
}

/** 所有电脑：连上过的（S.machines）+ 有令牌的 + 用旧版令牌接入的 */
function setMachines() {
  const st = S.settings ?? {};
  const ids = [...new Set([...S.machines.map((m) => m.id), ...(st.tokens ?? []).map((t) => t.machineId), ...(st.others ?? []).map((o) => o.id)])];
  return ids.map((id) => {
    const m = S.machines.find((x) => x.id === id);
    const tok = (st.tokens ?? []).find((t) => t.machineId === id);
    const other = (st.others ?? []).find((o) => o.id === id);
    return { id, m, tok, other, name: m?.name ?? tok?.machineName ?? other?.name ?? id, online: !!(m?.online ?? tok?.online ?? other?.online) };
  });
}

function machineSummary(x) {
  const { m, tok } = x;
  if (!x.online) return `离线${tok?.lastUsedAt ? ` · ${timeAgo(tok.lastUsedAt)}连过` : ''}`;
  const parts = [netLine(m) || '在线'];
  if (S.supervisor?.online && S.supervisor.machineId === x.id) parts.push('秘书在这台');
  if (m?.mem) parts.push(`内存可用 ${fmtGB(m.mem.avail)}`);
  return parts.join(' · ');
}
function machineBadge(x) {
  const m = x.m;
  if (!m || !x.online) return '';
  if (m.update && UPDATE_BUSY.includes(m.update.phase)) return '<span class="ok-text">更新中</span>';
  if (m.outdated) return warnTxt(`落后${m.version?.behind ? ` ${m.version.behind} 个` : ''}`);
  if (m.disk && m.disk.level !== 'ok') return warnTxt('硬盘紧张');
  if (m.mem?.level && m.mem.level !== 'ok') return warnTxt('内存紧张');
  return '';
}

function projSummary(p) {
  const m = S.machines.find((x) => x.id === p.machineId);
  const iso = p.isolation ?? (p.isGit ? 'worktree' : 'shared');
  return [S.machines.length > 1 ? m?.name : '', ISO_TEXT[iso], p.desc ? gistText(p.desc, 16) : ''].filter(Boolean).map(esc).join(' · ');
}
const gistText = (t, n) => (String(t).length > n ? String(t).slice(0, n - 1) + '…' : String(t));

/** 网页是不是旧的（服务器部署了新版本，这个页面还没刷新） */
function webStale() {
  const r = S.relay ?? {};
  return !!(PAGE_BUILD && r.commit && !r.commit.startsWith(PAGE_BUILD));
}

// ---------------- 首页 ----------------

function settingsMain(st, me, isAdmin) {
  const inApp = setInApp();
  const ms = setMachines();
  const projects = S.projects.filter((p) => !p.chat);
  const prefsN = (S.prefs?.info?.items ?? []).filter((p) => p.status === 'pending').length;
  const sup = S.supervisor;
  const ver = S.relay?.version ? `网页 ${esc(S.relay.version)}` : '网页';
  loadTermSettings();
  const term = S.termSettings;
  const legacy = me?.legacyToken;
  return `<div data-nslot="alert"></div>
    ${setGroup(inApp ? '这台手机' : '这台设备', [
      setRow('通知', `<span data-nslot="pushsum">${inApp ? 'App 推送' : setInDesktop() ? '桌面通知' : '网页推送、ntfy'}</span>`, '<span data-nslot="pushwarn"></span>', '#/settings/notify'),
      setRow('版本', `<span data-nslot="appsum"></span>${ver}${webStale() ? ' 有新内容' : ''}`, webStale() ? warnTxt('可刷新') : '', '#/settings/version'),
    ].join(''))}
    ${setGroup('电脑', ms.map((x) => setRow(`<span class="online-dot${x.online && !netBad(x.m) ? ' on' : ''}"></span>${esc(x.name)}`, esc(machineSummary(x)), machineBadge(x), `#/settings/m/${encodeURIComponent(x.id)}`)).join('') +
      setRow(`<span class="sg-add">${ic('plus')}添加电脑</span>`, '', '', '#/settings/add'))}
    ${setGroup('AI 助手', [
      sup ? setRow('模型和工作方式', esc(`秘书 ${supModelName(sup.settings?.model)} · 负责 AI ${lmDefaultLabel()} · 复盘${(REVIEW_EVERY.find(([v]) => v === (sup.settings?.reviewEveryDays ?? REVIEW_DEFAULT_DAYS)) ?? [0, ''])[1]}`), '', '#/settings/ai') : '',
      sup ? setRow('记忆', '记得的偏好 · 背景笔记', prefsN ? warnTxt(`${prefsN} 条待确认`) : '', '#/settings/prefs') : '',
      rulesSettingsRow(), // 秘书规则 / 项目规则（rules.js）
      typeof connectSettingsRow === 'function' ? connectSettingsRow() : '', // 模型账号（connect.js）
      typeof routingSettingsRow === 'function' ? routingSettingsRow() : '', // 按能力分工（routing.js）
    ].join(''))}
    ${setGroup('项目', projects.map((p) => setRow(esc(p.name), projSummary(p), '', `#/settings/p/${encodeURIComponent(p.id)}`)).join('') + addpSettingsRow())}
    ${setGroup('账号与安全', [
      setRow('我的账号', `${esc(me?.username ?? '')} · 时区 · 改密码`, '', '#/settings/account'),
      setRow('终端和接入令牌', [term ? `终端：${term.enabled ? '打开' : '关掉'}` : '终端', legacy ? `旧版令牌：${legacy.enabled ? '启用中' : '已停用'}` : ''].filter(Boolean).join(' · '), '', '#/settings/security'),
      isAdmin ? setRow('成员', st.members ? `${st.members.length} 人 · 你是管理员` : '你是管理员', '', '#/settings/members') : '',
    ].join(''))}
    ${typeof feedbackSettingsRow === 'function' ? setGroup('帮助', feedbackSettingsRow()) : ''}
    <button class="sg-logout" data-action="logout-ask">退出登录</button>`;
}

// ---------------- 子页 ----------------

function settingsNotify(me, isAdmin) {
  const inApp = setInApp() || setInDesktop();
  const web = inApp
    ? ''
    : `<h2>网页推送和 ntfy</h2><div class="card set-card">
        <div class="set-actions"><button class="small-btn" data-action="enable-push">开启网页推送通知</button>
        <button class="small-btn ghost" data-action="test-push">发一条试试</button></div>
        <p id="push-status" class="muted small">国内安卓手机网页推送常因连不上 Google 而失败，建议用 ntfy App 接收通知，或者装 Awen 安卓 App。</p>
        <form class="sg-field" id="ntfy-form"><label for="ntfy-topic">ntfy 主题</label><div class="set-row"><input id="ntfy-topic" placeholder="${isAdmin ? '不填用服务器默认主题' : '可选'}" value="${esc(me?.ntfyTopic ?? '')}" autocapitalize="off" />
        <button type="submit" class="small-btn ghost">保存</button></div></form></div>`;
  return `${setInDesktop() ? '<div class="card set-card"><p class="small">桌面版：窗口不在前台时，有事等你处理会弹系统通知。</p><div class="set-actions"><button class="small-btn ghost" data-action="test-push">发一条试试</button></div><p id="push-status" class="muted small"></p></div>' : ''}
    <div data-nslot="push"></div>${web}`;
}

function settingsVersion() {
  const r = S.relay ?? {};
  const stale = webStale();
  const main = r.version ? `网页版本 ${esc(r.version)}` : r.commit ? '网页版本：未知（这次部署还没有版本号）' : '网页版本：本地开发版';
  const meta = [r.commit ? `提交 <code>${esc(r.commit.slice(0, 7))}</code>` : '', r.deployedAt ? `${esc(fmtClock(r.deployedAt))} 部署` : ''].filter(Boolean).join(' · ');
  return `<div data-nslot="alert"></div><div data-nslot="appver"></div>
    <h2>网页（刷新就会变${setInApp() ? '，App 不变' : ''}）</h2>
    <div class="list sg-list" id="errand-ver">${setRow(main, `${meta ? meta + ' · ' : ''}${stale ? '服务器上有新内容，刷新就能用上' : '网页内容更新只要刷新'}`,
      stale ? '<button class="small-btn" data-action="web-reload">刷新</button>' : '<span class="ok-text">最新</span>')}</div>`;
}

function settingsMachine(id) {
  const x = setMachines().find((y) => y.id === id);
  if (!x) return '<p class="muted small sg-empty">没有这台电脑</p>';
  const { m, tok, other } = x;
  const mid = esc(id);
  const tokenRow = tok
    ? setRow('接入令牌', `专属令牌 · ${tok.online ? '在用' : tok.lastUsedAt ? `上次连接 ${timeAgo(tok.lastUsedAt)}` : '还没连上过'}`, `<button class="small-btn ghost" data-action="revoke-token" data-id="${esc(tok.id)}" data-name="${esc(x.name)}">吊销</button>`)
    : other
      ? setRow('接入令牌', other.legacy ? '现在用的是旧版共享令牌，建议换成这台专用的' : '没有专属令牌', '<button class="small-btn ghost" data-action="add-machine" data-mid="' + mid + '" data-name="' + esc(x.name) + '">换成专用令牌</button>')
      : '';
  const limits = setRow('资源', '由系统自动管理：不限工人和 Unity 个数；内存 / 磁盘快耗尽时新工人自动排队，并自动关空闲的 Unity、回收可清理的 worktree');
  if (!x.online || !m)
    return `${setGroup('', setRow(`<span class="online-dot"></span>离线`, `${tok?.lastUsedAt ? `${timeAgo(tok.lastUsedAt)}连过。` : ''}连上以后这里会显示版本、内存、硬盘和 Claude 账号。`))}
      ${setGroup('设置', limits + tokenRow)}`;
  // Awen 电脑端：版本、更新
  const v = m.version;
  const u = m.update;
  const busy = u && UPDATE_BUSY.includes(u.phase);
  const verParts = [];
  if (v) {
    verParts.push(`版本 ${m.release ? `${esc(m.release)} · ` : ''}<code>${esc(v.commit.slice(0, 7))}</code>${v.branch && v.branch !== 'main' ? ` · 在 ${esc(v.branch)} 上` : ''}`);
    if (m.outdated) verParts.push(warnTxt(`比最新版落后${v.behind ? ` ${v.behind} 个改动` : ''}`));
    else if (v.originMain) verParts.push('最新');
    if (v.ahead) verParts.push(`本地多 ${v.ahead} 个提交`);
    if (v.dirty) verParts.push(warnTxt('有没提交的改动'));
  } else verParts.push('版本未知（老版本或不是 git 仓库）');
  if (m.managed) verParts.push(MANAGED_LABEL[m.managed] ?? '');
  const canUp = m.selfUpdate && !busy && (m.outdated || (v && v.behind));
  const upRight = busy ? '<span class="ok-text">更新中</span>' : canUp ? `<button class="small-btn" data-action="update-agents" data-mids="${mid}">更新</button>` : '';
  const upLine = u ? `<div class="mver-up u-${esc(u.phase)}">${busy ? '<span class="spinner"></span>' : ic(u.phase === 'done' ? 'ok' : 'alert')}<span>${esc(u.text)}</span><time>${timeAgo(u.at)}</time></div>` : '';
  const memRow = m.mem
    ? setRow('内存', `可用 ${fmtGB(m.mem.avail)} / 共 ${fmtGB(m.mem.total)}${m.mem.level && m.mem.level !== 'ok' ? `（${MEM_LEVEL_TEXT[m.mem.level]}）` : ''}${m.resQueued ? ` · ${m.resQueued} 个工人排队等资源` : ''} · 资源由系统自动管理`)
    : limits;
  // 谁在吃内存：占用最多的程序、各工人占用（新版电脑端每分钟报）
  const memDetail = [
    m.mem?.top?.length ? `占内存最多：${m.mem.top.map((g) => `${esc(g.name)}${g.count > 1 ? `×${g.count}` : ''} ${fmtGB(g.bytes)}`).join('、')}` : '',
    m.mem?.workers?.length ? `工人占用：${m.mem.workers.map((w) => `${esc(S.sessions.get(w.sessionId)?.title || w.label)} ${fmtGB(w.bytes)}`).join('、')}` : '',
    ...(m.disk?.notes ?? []).map(esc),
  ].filter(Boolean).map((x) => `<p class="hint">${x}</p>`).join('');
  const diskRow = m.disk ? setActRow('硬盘', `${esc(m.disk.text)}${(m.disk.worktrees ?? []).length ? ` · 工作副本 ${esc(m.disk.worktrees.map((w) => `${w.projectId} ${w.count}/${w.limit}`).join('、'))}` : ''}`, m.disk.level !== 'ok' ? warnTxt('紧张') : '检查可清理的', 'wt-reclaim', `data-mid="${mid}"`) : '';
  // 这台电脑的 Claude 账号
  const acc = m.claudeAccounts;
  const profiles = (acc?.profiles ?? []).map((p) => {
    const cur = acc.active === p.id;
    const status = [p.identity, CLAUDE_LOGIN_STATUS[p.auth] ?? '登录状态待确认'].filter(Boolean).join(' · ');
    return m.manageClaudeAccounts
      ? setActRow(`${esc(p.label)}${cur ? ' <span class="tag git">在用</span>' : ''}`, esc(status), '管理', 'claude-profile', `data-machine="${mid}" data-profile="${esc(p.id)}" aria-label="管理 ${esc(p.label)}"`)
      : setRow(`${esc(p.label)}${cur ? ' <span class="tag git">在用</span>' : ''}`, esc(status));
  }).join('');
  const claude = m.manageClaudeAccounts || acc
    ? setGroup('这台电脑上的 Claude 账号', (profiles || setRow('<span class="muted">正在读取 Claude 登录…</span>')) +
        (m.manageClaudeAccounts ? setActRow(`<span class="sg-add">${ic('plus')}添加账号</span>`, '', '', 'claude-add', `data-machine="${mid}"`) : '') +
        setActRow('额度用了多少', '', '', 'usage', `data-machine="${mid}"`))
    : setGroup('Claude', setActRow('额度用了多少', '', '', 'usage', `data-machine="${mid}"`));
  return `${setGroup('', `<div class="row sg-row" data-mver="${mid}"><div class="row-main"><div class="sg-title">Awen 电脑端</div><div class="sg-sub">${verParts.filter(Boolean).join(' · ')}</div>${upLine}</div>${upRight ? `<span class="sg-right">${upRight}</span>` : ''}</div>` + memRow + diskRow)}
    ${memDetail}
    ${claude}
    ${setGroup('高级', (m.mem ? limits : '') + tokenRow)}`;
}

function settingsAdd(st) {
  const nm = st.newMachine;
  if (nm)
    return `<div class="card set-card"><div class="card-title">「${esc(nm.machineName)}」的接入配置</div>
        <p class="muted small">把下面几项填进那台电脑的 <code>agent/config.json</code>（projects 等其他设置保留），然后重启 agent。
        令牌<b>只显示这一次</b>，像密码一样保管。</p>
        <pre class="cfg">${esc(nm.config)}</pre>
        <div class="set-actions"><button class="small-btn" data-action="copy-cfg">复制配置</button>
        <button class="small-btn ghost" data-action="dismiss-new">我已保存</button></div></div>`;
  const a = st.adding ?? {};
  // 新方式（装 Awen 桌面 App + 配对）的几块由 pairing.js 填进 #pair-box；手抄令牌的老方式收进“高级”
  const legacy = !!a.machineId;
  return `<div id="pair-box" class="pair-box"></div>
    <details class="card set-card pair-legacy"${legacy ? ' open' : ''}><summary>高级：手动生成接入令牌（命令行 / git 方式的电脑）</summary>
    <form class="sg-form" id="add-machine-form">
      <label class="sg-field">电脑 ID<input id="m-id" placeholder="例如 office-laptop" value="${esc(a.machineId ?? '')}" autocapitalize="off" required /></label>
      <label class="sg-field">显示名称<input id="m-name" placeholder="例如 公司笔记本" value="${esc(a.machineName ?? '')}" /></label>
      <p class="muted small">电脑 ID 只能用小写字母、数字、点和横线，在你的账号里不能重复。已经有令牌的电脑会换成新令牌，旧令牌立即失效。</p>
      <div class="set-actions"><button type="submit" class="small-btn">生成接入令牌</button>
      <button type="button" class="small-btn ghost" data-action="back">取消</button></div></form></details>`;
}

function settingsAi() {
  const sup = S.supervisor;
  if (!sup) return (S.machines.length
    ? '<p class="muted small sg-empty">还没有能跑秘书的电脑（电脑端要更新到新版）。</p>'
    : '<p class="muted small sg-empty">还没有接入电脑：秘书在你自己的电脑上运行。<a class="link" href="#/settings/add">去添加电脑</a></p>');
  const opts = [
    `<option value=""${sup.settings?.machineId ? '' : ' selected'}>自动（第一台在线的电脑）</option>`,
    ...sup.machines.map((id) => {
      const m = S.machines.find((x) => x.id === id);
      return `<option value="${esc(id)}"${sup.settings?.machineId === id ? ' selected' : ''}>${esc(m?.name ?? id)}${m?.online ? '' : '（离线）'}</option>`;
    }),
  ].join('');
  const sel = (id, label, html, note = '') => `<label class="sg-field">${label}<select id="${id}">${html}</select>${note ? `<small>${note}</small>` : ''}</label>`;
  // 选模型：全产品共用的选型号面板（modelpick.js），显示友好名
  const pickF = (action, label, val, note, dot = val) => `<div class="sg-field">${label}<button type="button" class="mp-field" data-action="${action}">${mpDot(dot)}<span class="mp-field-t">${esc(val)}</span>${ic('right')}</button>${note ? `<small>${note}</small>` : ''}</div>`;
  // 思考强度：型号能调才显示（modelpick.js）
  const effF = (action, label, model, eff) =>
    mpEfforts(model).length ? `<div class="sg-field">${label}<button type="button" class="mp-field" data-action="${action}">${ic('gauge')}<span class="mp-field-t">${esc(eff ? `${mpEffLabel(eff)} · ${MP_EFF[eff][1]}` : '默认（跟随电脑上的设置）')}</span>${ic('right')}</button></div>` : '';
  return `<div class="card set-card sg-form">
      ${pickF('sup-model', '秘书用的模型', supModelName(sup.settings?.model), '秘书只在你发消息时跑', sup.settings?.model || SEC_DEFAULT_MODEL)}
      ${effF('sup-effort-pick', '秘书的思考强度', sup.settings?.model || SEC_DEFAULT_MODEL, sup.settings?.effort)}
      ${pickF('lead-model-pick', '负责 AI 默认模型', lmDefaultLabel(), '每件事项由一个负责 AI 盯着；新事项和秘书开的事项默认用它，事项里随时能换（Claude、OpenAI 都能选）', sup.settings?.models?.lead || LEAD_DEFAULT_MODEL)}
      ${effF('lead-effort-pick', '负责 AI 的思考强度', sup.settings?.models?.lead || LEAD_DEFAULT_MODEL, sup.settings?.leadEffort)}
      ${lmFallbackField(sel)}
      ${sel('ship-ask-set', '合并和部署', `<option value="ask"${sup.settings?.shipAsk ? ' selected' : ''}>先问我</option><option value="auto"${sup.settings?.shipAsk ? '' : ' selected'}>做完直接上</option>`, '先问我：改好后先给你看，你点“同意”才合并、推送、部署。做完直接上：测试通过就自动合并上线，冲突、要强推这类情况仍会停下问你')}
      ${sel('sup-machine', '秘书在哪台电脑上跑', opts, `用那台电脑的 Claude 额度。${sup.online ? `现在在 ${esc(supMachineName())} 上。` : '现在不在线。'}负责 AI 优先也在这台跑，它不在线时换别的能跑的电脑。`)}
    </div>
    <div class="list sg-list">${setRow('负责 AI 可以自己回答工人的技术问题', '它回答的内容会记在事项聊天里', setSwitch('id="lead-answers"', sup.settings?.leadAnswersWorkers !== false, '负责 AI 可以自己回答工人的技术问题'))}</div>
    <div class="card set-card sg-form">
      ${sel('sup-review-set', '多久复盘一次、给改进建议', REVIEW_EVERY.map(([v, name]) => `<option value="${v}"${(sup.settings?.reviewEveryDays ?? REVIEW_DEFAULT_DAYS) === v ? ' selected' : ''}>${esc(name)}</option>`).join(''), '读最近的摩擦记录，在秘书聊天里发改进提案（数据不够不发）。在秘书聊天里说“现在复盘”也一样。')}
      <div class="set-actions"><button class="small-btn ghost" id="sup-review-now">现在复盘一次</button></div>
    </div>
    <p class="hint">秘书用所在电脑上的 Claude 登录；它不能读写文件、不能运行命令，只能查事项和工人、开事项、在事项之间传话。</p>`;
}

function settingsProject(pid) {
  const p = S.projects.find((x) => x.id === pid && !x.chat);
  if (!p) return '<p class="muted small sg-empty">没有这个项目（电脑离线时项目列表可能还没加载）。</p>';
  const iso = p.isolation ?? (p.isGit ? 'worktree' : 'shared');
  return `<form class="card set-card sg-form" id="proj-form" data-project="${esc(p.id)}">
      <label class="sg-field">这个项目是做什么的<textarea name="desc" rows="3" maxlength="400" placeholder="例如：Unity 手游，管战斗和关卡（秘书按它挑项目）">${esc(p.desc ?? '')}</textarea>
        ${p.autoDesc && p.desc !== p.autoDesc ? `<small>自动生成的：${esc(p.autoDesc)}（清空保存就用它）</small>` : ''}</label>
      ${p.isGit
        ? `<label class="sg-field">几个工人同时干活时<select name="isolation"><option value="worktree"${iso === 'worktree' ? ' selected' : ''}>各干各的，互不影响（推荐）</option><option value="shared"${iso === 'shared' ? ' selected' : ''}>排队一个一个来（Unity 这类大项目）</option></select>
            <small>各干各的：每个工人一份独立的代码副本（git worktree）。排队：都在项目目录里干活，同一时间只跑一个。</small></label>
          <label class="sg-field">工人要用、但不在代码库里的文件<input name="copy" value="${esc((p.copyIgnored ?? []).join(', '))}" placeholder="例如 .env*, .claude/settings.local.json" autocapitalize="off" spellcheck="false" ${iso === 'worktree' ? '' : 'disabled'} />
            <small>比如密钥文件 .env，用逗号隔开，最后一段可以带 *。各干各的时，会复制进每个工人的副本。</small></label>`
        : '<p class="muted small">不是 git 项目：工人只能排队一个一个来。</p>'}
      <p class="muted small">${esc(p.path)}</p>
      <button type="submit" class="sg-save">保存</button></form>`;
}

function settingsAccount(me) {
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzBtn = me && browserTz && me.timezone !== browserTz ? `<button class="small-btn ghost" data-action="set-tz" data-tz="${esc(browserTz)}">改成 ${esc(browserTz)}</button>` : '';
  const open = !!S.settings?.pwOpen;
  return `${setGroup('', [
      setRow('用户名', '', esc(me?.username ?? '')),
      setRow('时区', tzBtn ? `这台设备是 ${esc(browserTz)}` : '', `${esc(me?.timezone ?? '')}${tzBtn}`),
      setActRow('改密码', '改完后其他设备上的登录会失效', '', 'pw-toggle'),
    ].join(''))}
    <form class="card set-card sg-form" id="pw-form"${open ? '' : ' hidden'}>
      <input type="password" id="pw-old" placeholder="原密码" autocomplete="current-password" required />
      <input type="password" id="pw-new" placeholder="新密码（至少 8 位）" autocomplete="new-password" minlength="8" required />
      <input type="password" id="pw-new2" placeholder="再输一次新密码" autocomplete="new-password" required />
      <div class="set-actions"><button type="submit" class="small-btn">修改密码</button><button type="button" class="small-btn ghost" data-action="pw-toggle">取消</button></div></form>`;
}

function settingsSecurity(st, me, isAdmin) {
  const ts = S.termSettings;
  loadTermSettings();
  const term = ts
    ? setRow('允许在手机上开电脑终端', '能做的事和坐在那台电脑前一样，账号密码要像 SSH 密钥一样保管。关掉后，开着的终端会立即结束', setSwitch('data-term-switch', ts.enabled, '允许开终端')) +
      S.machines.map((m) => setRow(esc(m.name) + (m.online ? '' : ' <span class="muted small">离线</span>'), '', setSwitch(`data-term-mswitch="${esc(m.id)}"${ts.enabled ? '' : ' disabled'}`, !ts.machinesOff.includes(m.id), `${m.name} 可以开终端`))).join('')
    : setRow('<span class="muted">加载中…</span>');
  const legacy = me?.legacyToken;
  const tokens = (st.tokens ?? []).map((t) => setRow(`<span class="online-dot${t.online ? ' on' : ''}"></span>${esc(t.machineName)}`, `${esc(t.machineId)} · ${t.online ? '在线' : t.lastUsedAt ? `上次连接 ${timeAgo(t.lastUsedAt)}` : '还没连上过'}`,
    `<button class="small-btn ghost" data-action="revoke-token" data-id="${esc(t.id)}" data-name="${esc(t.machineName)}">吊销</button>`)).join('');
  return `${setGroup('终端', term)}
    <p class="hint">也可以在那台电脑的 agent/config.json 里写 "terminal": false 彻底关掉。</p>
    ${setGroup('接入令牌', (tokens || setRow('<span class="muted">还没有专属令牌</span>')) +
      (legacy ? setRow('旧版共享令牌', legacy.enabled ? '还在用（.env 的 RELAY_AGENT_TOKEN，任何电脑 ID 都能用它接入）。每台电脑换成专用令牌后，建议停掉' : '已停用',
        `<button class="small-btn ghost" data-action="legacy-token" data-enabled="${legacy.enabled ? '' : '1'}">${legacy.enabled ? '停用' : '重新启用'}</button>`) : '') +
      setRow(`<span class="sg-add">${ic('plus')}给一台电脑生成令牌</span>`, '', '', '#/settings/add'))}`;
}

function settingsMembers(st) {
  const rows = (st.members ?? []).map((m) => setRow(`${esc(m.username)}${m.role === 'admin' ? ' <span class="tag git">管理员</span>' : ''}${m.disabled ? ' <span class="tag stop">已停用</span>' : ''}`,
    `${m.machines} 台电脑${m.online ? `（${m.online} 台在线）` : ''} · ${fmtClock(m.createdAt)} 加入`,
    m.role === 'admin' ? '' : `<button class="small-btn ${m.disabled ? '' : 'ghost'}" data-action="member-disable" data-id="${esc(m.id)}" data-name="${esc(m.username)}" data-disabled="${m.disabled ? '' : '1'}">${m.disabled ? '启用' : '停用'}</button>`)).join('');
  const inv = st.invite
    ? `<div class="card set-card"><div class="card-title">邀请链接</div>
        <p class="muted small">发给对方，打开后设置用户名和密码。只能用一次，${fmtClock(st.invite.expiresAt)} 前有效。</p>
        <pre class="cfg">${esc(st.invite.url)}</pre>
        <div class="set-actions"><button class="small-btn" data-action="copy-invite">复制链接</button></div></div>`
    : '';
  return `<div id="apply-admin"></div>${setGroup('成员', rows || setRow('<span class="muted">加载中…</span>'))}
    <div class="set-actions sg-acts"><button class="small-btn ghost" data-action="invite">${ic('plus')}邀请成员</button></div>${inv}
    <p class="hint">停用后，这个账号立即退出登录，它的电脑全部断开。你看不到其他成员的会话。</p>`;
}

// ---------------- 画页面 ----------------

function renderSettings() {
  const st = (S.settings ??= {});
  const me = st.me ?? S.me;
  const isAdmin = me?.role === 'admin';
  const r = route();
  const sub = r.sub ?? '';
  const key = `${sub}/${r.id ?? ''}`;
  // 有输入框的子页：数据更新时不重画（会冲掉正在输入的字），只有换页才画
  const page = $('#settings-page');
  if (page && page.dataset.key === key && (sub === 'p' || sub === 'account' || sub === 'rules' || sub === 'routing' || sub === 'models' || sub === 'feedback' || (sub === 'add' && !st.newMachine && page.dataset.nm !== '1'))) return;
  const prevScroll = page && page.dataset.key === key ? page.scrollTop : restoreScroll();
  let title = SETTINGS_TITLE[sub] ?? '设置';
  let small = '';
  let body;
  if (sub === 'notify') body = settingsNotify(me, isAdmin);
  else if (sub === 'version') body = settingsVersion();
  else if (sub === 'm') {
    const x = setMachines().find((y) => y.id === r.id);
    title = x?.name ?? '电脑';
    small = x ? (x.online ? '在线' : '离线') : '';
    body = settingsMachine(r.id);
  } else if (sub === 'add') body = settingsAdd(st);
  else if (sub === 'ai') body = settingsAi();
  else if (sub === 'p') {
    const p = S.projects.find((x) => x.id === r.id);
    title = p?.name ?? '项目';
    small = p ? (S.machines.find((m) => m.id === p.machineId)?.name ?? '') : '';
    body = settingsProject(r.id);
  } else if (sub === 'account') body = settingsAccount(me);
  else if (sub === 'security') body = settingsSecurity(st, me, isAdmin);
  else if (sub === 'rules') body = settingsRules();
  else if (sub === 'routing') body = settingsRouting();
  else if (sub === 'models') body = settingsModels();
  else if (sub === 'feedback') body = settingsFeedback();
  else if (sub === 'members') body = isAdmin ? settingsMembers(st) : '<p class="muted small sg-empty">只有管理员能看</p>';
  else {
    small = me ? `${me.username}${isAdmin ? ' · 管理员' : ''}` : '';
    body = settingsMain(st, me, isAdmin);
  }
  view.innerHTML = `
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">${esc(title)}${small ? `<small>${esc(small)}</small>` : ''}</div></header>
    <main class="page home settings sg-page${sub ? '' : ' sg-main'}" id="settings-page" data-key="${esc(key)}" data-nm="${st.newMachine ? '1' : ''}">
      ${st.error ? `<p class="err-text small">${esc(st.error)}</p>` : ''}
      ${body}
    </main>`;
  $('.page').scrollTop = prevScroll;
  bindSupSettings();
  window.dispatchEvent(new Event('errand-settings')); // native.js 填 App 推送、App 更新这些占位
  if (!sub && S.supervisor && !S.prefs?.info && !S.prefs?.loadingForSettings) {
    // 首页“记忆”一行要显示待确认几条：顺手加载一次
    S.prefs.loadingForSettings = true;
    loadPrefs().finally(() => route().name === 'settings' && !route().sub && renderSettings());
  }
  bindSettingsForms();
}

function bindSettingsForms() {
  const addEl = $('#add-machine-form');
  if (addEl) {
    if (!$('#m-id').value && addEl.closest('details')?.open) $('#m-id').focus();
    addEl.onsubmit = (e) => {
      e.preventDefault();
      createMachine($('#m-id').value, $('#m-name').value);
    };
  }
  const ntfy = $('#ntfy-form');
  if (ntfy)
    ntfy.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { account } = await api('/api/me/settings', { ntfyTopic: $('#ntfy-topic').value });
        S.settings.me = S.me = account;
        toast('已保存');
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  const pw = $('#pw-form');
  if (pw)
    pw.onsubmit = async (e) => {
      e.preventDefault();
      if ($('#pw-new').value !== $('#pw-new2').value) return toast('两次输入的新密码不一样', 'err');
      S.changingPw = true;
      try {
        const { token } = await api('/api/me/password', { oldPassword: $('#pw-old').value, newPassword: $('#pw-new').value });
        S.token = token;
        storage.set('rc_token', token);
        const old = S.ws;
        S.ws = null;
        old?.close();
        connect();
        toast('密码已修改');
        S.settings.pwOpen = false;
        pw.reset();
        pw.hidden = true;
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        S.changingPw = false;
      }
    };
  const pf = $('#proj-form');
  if (pf) {
    const iso = pf.elements.isolation;
    if (iso) iso.onchange = () => pf.elements.copy && (pf.elements.copy.disabled = iso.value !== 'worktree');
    pf.onsubmit = async (e) => {
      e.preventDefault();
      const patch = { desc: pf.elements.desc.value };
      if (iso) patch.isolation = iso.value;
      if (pf.elements.copy && !pf.elements.copy.disabled) patch.copyIgnored = pf.elements.copy.value.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
      const btn = pf.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await request({ t: 'set_project', projectId: pf.dataset.project, ...patch });
        toast('已保存');
        goBack();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    };
  }
}

/** 电脑状态变了：在电脑相关的设置页上重画 */
function settingsMachineChanged(mid) {
  const r = route();
  if (r.name !== 'settings') return;
  if (!r.sub || (r.sub === 'm' && r.id === mid) || r.sub === 'security') renderSettings();
}

// 设置页里的开关和动作（在 app.js 的点击处理之前处理，不冒泡给它）
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.matches?.('[data-term-switch], [data-term-mswitch]')) {
    const msg = el.dataset.termMswitch != null ? { machineId: el.dataset.termMswitch, machineOff: !el.checked } : { enabled: el.checked };
    try {
      S.termSettings = await request({ t: 'term_settings', ...msg });
      TERM.sessions.clear();
      toast(el.checked ? '已打开' : '已关掉');
    } catch (err) {
      toast(err.message, 'err');
    }
    if (route().name === 'settings') renderSettings();
  }
});

const SETTINGS_UI_ACTIONS = {
  'logout-ask': () => setConfirm('退出登录？', '退出', '退出后这台手机收不到通知，下次要重新输入密码。', () => logout()),
  'pw-toggle': () => {
    S.settings.pwOpen = !S.settings.pwOpen;
    const f = $('#pw-form');
    if (f) {
      f.hidden = !S.settings.pwOpen;
      if (!f.hidden) $('#pw-old').focus();
    }
  },
  'web-reload': () => reloadKeepingPlace(),
};
