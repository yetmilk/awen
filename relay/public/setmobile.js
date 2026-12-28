'use strict';

// ============ 手机上的设置：按常见 App 的分法重新归类、最深两层（用户 12-19 定的 B 方案） ============
// 电脑端（body.desk）不走这里，照旧是左边分类导航 + 各分类页。
// 手机设置首页：账号卡 → 搜索 → AI 与模型 → 个性化 → 电脑与项目 → 通知 → 隐私与安全 → 管理 → 关于 → 退出登录。
// 每行右边直接写当前值；动作（换 Awen 的模型、添加账号）用底部弹层，不再压一页。
// 模型账号：所有电脑的账号放一页（不先选电脑），“添加账号”弹层里选哪家、哪台电脑，再在那台电脑的卡片里展开登录。
// 本文件在 settings.js、connect.js、gemini.js 之后、app.js 之前加载；用到的全局函数都在调用时才取。

/**
 * 手机上（窄屏、不是电脑上分栏里那份）。自己读屏宽、不用 app.js 的 isDesk：
 * app.js 加载时 initHistory 就会经 parentOf → settingsParent 调到这里，那时 isDesk 还没定义（会抛错、整页白屏）。
 */
const SET_DESK_MQ = matchMedia('(min-width: 1100px)');
const setFlat = () => !EMBED && !SET_DESK_MQ.matches;

/** 手机上这些页的上一级直接是设置首页（电脑端仍按 SETTINGS_PARENT） */
const SETTINGS_FLAT_PARENT = { models: '', swap: '', peer: '', memory: '', wakes: '', delegate: '', hooks: '', prefs: '', rules: '', feedback: '', notes: '', account: '', security: '', work: '', model: '' };

/** 额度简写：5 小时 42% · 周 18% */
function setQuotaText(m) {
  const ws = m?.usage?.windows ?? [];
  return ['five_hour', 'seven_day'].map((k) => ws.find((w) => w.key === k)).filter(Boolean)
    .map((w) => `${w.key === 'five_hour' ? '5 小时' : '周'} ${w.percent}%`).join(' · ');
}

/** 模型账号一行的摘要：各家登录了没有 */
function setAccSummary() {
  const ms = setMachines().filter((x) => x.online);
  const n = ms.reduce((a, x) => a + (x.m?.claudeAccounts?.profiles?.length ?? 0), 0);
  const cn = (typeof CN !== 'undefined' && CN.data?.machines) || [];
  const st = cn.filter((m) => ms.some((x) => x.id === m.id)).map((m) => m.state).filter(Boolean);
  const parts = [n ? `Claude ${n} 个` : ''];
  if (st.length) {
    parts.push(st.some((s) => s.chatgpt || s.apiKey) ? 'ChatGPT 已接入' : 'ChatGPT 没接入');
    parts.push(st.some((s) => s.gemini?.loggedIn) ? 'Gemini 已登录' : 'Gemini 没登录');
  }
  return parts.filter(Boolean).join(' · ') || 'Claude、ChatGPT、Gemini 登录和 API Key';
}

const setLinkV = (id, label, icon, sub, value = '') => settingsLink(id, label, icon, sub, value ? `<span class="sg-right">${value}</span>` : '');

function settingsMobileHome(st, me) {
  const isAdmin = me?.role === 'admin';
  const sup = S.supervisor;
  if (typeof CN !== 'undefined' && !CN.data && !CN.loading) setTimeout(() => cnLoad(true), 0);
  if (window.WK && !WK.data && !WK.loading && !WK.err) setTimeout(() => wkLoad(), 0); // 自动唤醒那行的个数（wakes.js）
  const ms = setMachines();
  const on = ms.filter((x) => x.online);
  const awenPc = on.find((x) => x.id === sup?.machineId) ?? on[0];
  const pcSub = on.length
    ? [`${on.map((x) => gistText(x.name, 10)).join('、')} 在线`, awenPc && setQuotaText(awenPc.m)].filter(Boolean).join(' · ')
    : ms.length ? '都不在线' : '还没有电脑，点这里添加';
  const projects = S.projects.filter((p) => !p.chat);
  const name = me?.username ?? '';
  const account = `<div class="list sg-list"><a class="row sg-row sg-tap sg-acct" href="#/settings/account">
      <span class="sg-avatar">${esc(name.slice(0, 1).toUpperCase() || '我')}</span>
      <div class="row-main"><div class="sg-title">${esc(name)}</div><div class="sg-sub">${isAdmin ? '管理员 · ' : ''}密码、时区</div></div>
      <span class="sg-chev">${ic('right')}</span></a></div>`;
  const awenRow = sup
    ? `<button type="button" class="row sg-row sg-tap sg-link sg-btnrow" data-action="sup-model"><span class="sg-icon">${ic('sparkles')}</span>
        <div class="row-main"><div class="sg-title">Awen 用的模型</div><div class="sg-sub"><code id="sup-model">${esc(awenPeerModelName(supModelName(sup.settings?.model)))}</code></div></div>
        <span class="sg-chev">${ic('right')}</span></button>`
    : '';
  const groups = [
    setGroup('AI 与模型', awenRow +
      setLinkV('models', '模型账号', 'globe', esc(setAccSummary())) +
      setLinkV('model', 'AI 模型和分工', 'tool', '各类活用哪个模型、思考强度、分工建议') +
      setLinkV('swap', '模型用不了时换谁', 'refresh', '没额度、断线时先问你还是自动换')),
    setGroup('个性化', setLinkV('memory', '我的规矩', 'read', 'Awen 照着办事的一份短文') +
      `<button type="button" class="row sg-row sg-tap sg-link sg-btnrow" data-action="voiceprint-open"><span class="sg-icon">${ic('chat')}</span><div class="row-main"><div class="sg-title">通话声纹</div><div class="sg-sub">录一句固定声纹，通话接通即认你、防旁边人声误收</div></div><span class="sg-chev">${ic('right')}</span></button>` +
      setLinkV('wakes', '自动唤醒', 'alarm', '到点叫 Awen 起来办事：排待办、提醒、回头看', window.wkCount?.() ?? '') +
      setLinkV('delegate', '我的代表', 'users', '别人在飞书里直接找你的 Awen 干活', window.AwenDelegates?.count() ?? '') +
      setLinkV('work', 'AI 怎么干活', 'edit', '上线前问不问你、Awen 在哪台电脑')),
    setGroup('电脑与项目', setLinkV('pcs', '电脑与额度', 'monitor', esc(pcSub)) +
      setLinkV('projects', '项目', 'folder', projects.length ? `${projects.length} 个 · ${esc(projects.slice(0, 3).map((p) => gistText(p.name, 10)).join('、'))}` : '添加项目')),
    setGroup('', settingsLink('notify', '通知', 'bell', '<span data-nslot="pushsum">手机和电脑怎么提醒你</span>', '<span data-nslot="pushwarn"></span>')),
    setGroup('隐私与安全', setLinkV('security', '远程终端和接入令牌', 'key', '谁能远程开终端、每台电脑的令牌') +
      setLinkV('hooks', '外部接入', 'key', '给别的软件、小脚本一个地址，往收件箱推东西', window.ibHookCount?.() ?? '') +
      setLinkV('peer', '跨账号协作', 'users', '授权成员用你的模型，查看或撤销')),
    isAdmin ? setGroup('管理', setLinkV('members', '成员与申请', 'users', st.members ? `${st.members.length} 人 · 使用申请、邀请` : '使用申请、邀请和管理成员')) : '',
    setGroup('关于', setLinkV('version', '版本与更新', 'install', 'Awen 的版本', webStale() ? warnTxt('可刷新') : '') +
      setLinkV('notes', '更新公告', 'list', '最近更新了啥') +
      setLinkV('feedback', '反馈问题', 'chat', '出毛病了告诉开发者')),
  ].join('');
  return `<div data-nslot="alert"></div>${account}
    <label class="sg-search">${ic('search')}<input id="sg-search" type="search" placeholder="搜索设置，比如 Gemini、额度" autocomplete="off" aria-label="搜索设置"></label>
    <div id="sg-found" hidden></div><div id="sg-groups">${groups}</div>
    <button class="sg-logout" data-action="logout-ask">退出登录</button>`;
}

// ---------- 搜索设置 ----------

const SG_INDEX = [
  ['Awen 用的模型', 'awen 模型 型号 聊天 换模型', 'sparkles', '', 'sup-model'],
  ['模型账号', 'claude chatgpt openai gemini google 账号 登录 订阅 api key codex antigravity 添加账号', 'globe', 'models'],
  ['AI 模型和分工', '分工 各类活 默认模型 思考强度 调研 推荐 事项执行 整理记忆', 'tool', 'model'],
  ['模型用不了时换谁', '没额度 断线 自动换 接手 限额', 'refresh', 'swap'],
  ['我的规矩', '规矩 偏好 记忆 默认终点', 'read', 'memory'],
  ['通话声纹', '声纹 语音 通话 固定声纹 噪音 防误收 录音', 'chat', '', 'voiceprint-open'],
  ['AI 怎么干活', '上线 合并 先问我 在哪台电脑', 'edit', 'work'],
  ['电脑与额度', '电脑 额度 用量 内存 硬盘 版本 更新 电脑端', 'monitor', 'pcs'],
  ['添加电脑', '配对码 接入 新电脑', 'plus', 'add'],
  ['项目', '项目 添加项目 简介', 'folder', 'projects'],
  ['通知', '推送 提醒 ntfy 通知', 'bell', 'notify'],
  ['我的账号', '密码 时区 用户名 账号 改密码', 'key', 'account'],
  ['远程终端和接入令牌', '终端 令牌 token 安全 吊销', 'key', 'security'],
  ['跨账号协作', '授权 协作 共享 别人 成员', 'users', 'peer'],
  ['成员与申请', '成员 邀请 申请 停用', 'users', 'members', '', true],
  ['版本与更新', '版本 更新 刷新 app 安装包', 'install', 'version'],
  ['更新公告', '公告 更新了啥', 'list', 'notes'],
  ['自动唤醒', '定时 唤醒 叫醒 提醒 闹钟 回头看 每天', 'alarm', 'wakes'],
  ['我的代表', '代表 飞书 机器人 bot 别人 同事 权限 托管', 'users', 'delegate'],
  ['外部接入', '收件箱 webhook 飞书 机器人 令牌 接入 推送 脚本', 'key', 'hooks'],
  ['反馈问题', '反馈 bug 毛病 出错', 'chat', 'feedback'],
];

function setSearch(q) {
  const found = $('#sg-found');
  const groups = $('#sg-groups');
  if (!found || !groups) return;
  q = q.trim().toLowerCase();
  found.hidden = !q;
  groups.hidden = !!q;
  if (!q) return void (found.innerHTML = '');
  const admin = (S.settings?.me ?? S.me)?.role === 'admin';
  const hits = SG_INDEX.filter(([label, kw, , , , adminOnly]) => (!adminOnly || admin) && (label + ' ' + kw).toLowerCase().includes(q));
  found.innerHTML = hits.length
    ? setGroup('', hits.map(([label, , icon, id, action]) => action
      ? `<button type="button" class="row sg-row sg-tap sg-link sg-btnrow" data-action="${action}"><span class="sg-icon">${ic(icon)}</span><div class="row-main"><div class="sg-title">${esc(label)}</div></div><span class="sg-chev">${ic('right')}</span></button>`
      : settingsLink(id, esc(label), icon, '')).join(''))
    : '<p class="muted small sg-empty">没找到，换个词试试</p>';
}
document.addEventListener('input', (e) => {
  if (e.target?.id === 'sg-search') setSearch(e.target.value);
});

// ---------- 模型账号：所有电脑放一页 ----------

function cnAllBody(d) {
  const sup = S.supervisor?.machineId;
  const ms = setMachines().sort((a, b) => (b.online - a.online) || ((b.id === sup) - (a.id === sup)));
  if (!ms.length) return setGroup('', setRow('添加电脑', '先连上一台电脑', '', '#/settings/add'));
  const parts = ms.map((x) => {
    const m = d.machines.find((y) => y.id === x.id);
    const head = `<h2 class="sg-mhead">${ic('monitor')}<span>${esc(x.name)}</span>${x.id === sup ? '<small>Awen 在这台</small>' : ''}</h2>`;
    if (!x.online || !x.m) return head + setGroup('', setRow('<span class="online-dot"></span>离线', '开机、电脑端连上后才能管理这台电脑上的账号'));
    return head + settingsClaude(x.m, m?.providers.find((p) => p.id === 'claude')) +
      (m ? setHeading('ChatGPT（OpenAI）', 'machine') + cnCard(m) + gmSection(m) : '');
  });
  return `<button type="button" class="sg-addacc" data-action="acc-add">${ic('plus')}添加账号</button>${parts.join('')}
    <p class="hint">账号接在哪台电脑上，就只在那台电脑上用。Key 和登录凭据只存在那台电脑上。</p>`;
}

const ACC_KINDS = { claude: 'Claude', openai: 'ChatGPT / OpenAI', gemini: 'Gemini' };

function accPickMachine(kind) {
  const sup = S.supervisor?.machineId;
  const cn = (typeof CN !== 'undefined' && CN.data?.machines) || [];
  const ms = setMachines().filter((x) => x.online && (kind === 'claude' ? x.m?.manageClaudeAccounts : cn.find((m) => m.id === x.id)?.supported))
    .sort((a, b) => (b.id === sup) - (a.id === sup));
  if (!ms.length) return toast(`没有在线、能接 ${ACC_KINDS[kind]} 的电脑（电脑端可能要更新）`, 'err');
  if (ms.length === 1) return accStart(kind, ms[0].id);
  setTimeout(() => sheet(`${ACC_KINDS[kind]} 接到哪台电脑`, ms.map((x) => ({ label: x.name, sub: x.id === sup ? 'Awen 在这台' : '', fn: () => accStart(kind, x.id) }))), 200);
}

function accStart(kind, mid) {
  const q = CSS.escape(mid);
  if (kind === 'claude') {
    const b = document.querySelector(`[data-action="claude-add"][data-machine="${q}"]`);
    return b ? b.click() : toast('这台电脑现在不能添加 Claude 账号', 'err');
  }
  (kind === 'openai' ? CN.open : GM.open)[mid] = true;
  cnPaint();
  const card = document.querySelector(kind === 'openai' ? `[data-cn-m="${q}"]` : `[data-gm-m="${q}"]`);
  const panel = card?.querySelector('.cn-panel');
  if (panel) navGrow(panel);
  else card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

Object.assign(SETTINGS_UI_ACTIONS, {
  'acc-add': () => sheet('添加哪家的账号', [
    { label: 'Claude', sub: 'Claude 订阅账号，在那台电脑上登录', fn: () => accPickMachine('claude') },
    { label: 'ChatGPT / OpenAI', sub: 'ChatGPT 订阅登录，或者 OpenAI API Key', fn: () => accPickMachine('openai') },
    { label: 'Gemini', sub: '用 Google 账号登录', fn: () => accPickMachine('gemini') },
  ]),
});
