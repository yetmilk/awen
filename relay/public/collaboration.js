// 仅在设置和协作事项的专用容器中绑定操作，聊天内容不能触发批准。
function peerSettings() {
  return `<div id="peer-turns"></div>
    <div id="peer-form">
      <h2>我授权的人<button type="button" class="link peer-new" id="peer-new">＋ 授权新成员</button></h2>
      <div id="peer-people"></div>
      <div id="peer-incoming"></div>
    </div>
    <div class="peer-mask" id="peer-mask" hidden><div class="peer-sheet" id="peer-sheet" role="dialog" aria-modal="true" aria-label="授权新成员"></div></div>`;
}
async function peerRequest(button, message) {
  if (button.disabled) return;
  button.disabled = true;
  try { await request(message, 15000); return true; }
  catch (err) { toast(err.message, 'err'); return false; }
  finally { button.disabled = false; }
}
function peerPaint(box, html) {
  if (!box || box.__peer === html) return;
  box.innerHTML = box.__peer = html;
  box.querySelectorAll('button[data-decision]').forEach(b => {
    b.onclick = () => {
      const id = b.dataset.id;
      if (b.dataset.decision === 'revoke') {
        return setConfirm('结束协作', '确认结束', '取消邀请，并停止正在执行的协作。已写入的更改会保留。', () => peerRequest(b, { t: 'peer_revoke', id }));
      }
      return peerRequest(b, { t: 'peer_decide', id, allow: b.dataset.decision === 'yes', ...(b.dataset.scope ? { scope: b.dataset.scope } : {}) });
    };
  });
  // “要不要问我”：data-trust 是授权 id（以后这个人的），data-trust-session 是事项的会话
  box.querySelectorAll('button[data-trust], button[data-trust-session]').forEach(b => {
    b.onclick = () => peerRequest(b, b.dataset.trustSession
      ? { t: 'peer_trust', sessionId: b.dataset.trustSession, trust: false }
      : { t: 'peer_trust', id: b.dataset.trust, trust: b.dataset.on === '1' });
  });
}
/** 这份授权（别人给我的）现在是不是“不用问我” */
const peerTrusted = id => !!(S.peer?.incoming ?? []).find(c => c.id === id)?.trusted;
function peerButton(id, action, label) {
  return `<button type="button" class="${action === 'yes' ? 'peer-primary' : 'chip'}" data-decision="${action}" data-id="${esc(id)}">${label}</button>`;
}
function peerRefresh() {
  const root = $('#peer-form');
  if (!root) return;
  $('#peer-new').onclick = () => peerSheetOpen();
  const { incoming = [], outgoing = [], turns = [] } = S.peer ?? {};
  peerPaint($('#peer-turns'), turns.length ? '<h2>当前协作</h2>' + turns.map(t => `
    <div class="list peer-card"><b>${esc(t.member)} · ${esc(t.project)} · ${esc(t.model)}</b>
      ${t.running ? '' : '<pre dir="auto">' + esc(t.prompt) + '</pre>'}
      <div class="sg-sub">${t.running ? '协作进行中' : '请在 10 分钟内确认。本轮会使用你的订阅，项目工具在对方电脑执行，结果回传给模型。'}</div>
      <div class="peer-actions">${peerButton(t.id, 'no', t.running ? '停止本轮' : '拒绝')}${t.running ? '' : peerButton(t.id, 'yes', '启动本轮')}</div></div>`).join('') : '');
  peerPeoplePaint(outgoing);
  peerPaint($('#peer-incoming'), incoming.length ? setGroup('别人授权给我的', incoming.map(o => setRow(esc(o.owner),
    '可用 <code>' + esc(o.model) + '</code>' + (o.machine ? ' · 在「' + esc(o.machine) + '」上' : '') + ' · ' + (o.automatic ? '自动启动' : '逐轮确认') + ' · 新建事项时在选型号里选（标着“来自 ' + esc(o.owner) + '”），或跟 Awen 说用 ' + esc(o.owner) + ' 的型号' +
      (o.problem ? '<br><span class="err-text">现在用不了：' + esc(o.problem) + '</span>' : '') +
      '<br>Awen 借它回话：' + (o.awenProblem ? '<span class="muted">' + esc(o.awenProblem) + '</span>' : '可以（在 Awen 的模型里选，或自己的用不了时自动借）') +
      '<br>改文件、跑测试：' + (o.trusted ? '不用问我' : '每次问我'),
    `<button type="button" class="chip" data-trust="${esc(o.id)}" data-on="${o.trusted ? '0' : '1'}">${o.trusted ? '改成每次问' : '改成不用问'}</button>` + peerButton(o.id, 'revoke', '退出'))).join('')) : '');
  if (!$('#peer-mask').hidden) peerSheetPaint();
}

// ---------- 我授权的人：一人一台电脑一张卡 ----------
const peerModelCache = new Map();
/** 这台电脑能授权的型号（原始 ID）；取过就用缓存，取到后重画 */
function peerModels(machineId) {
  const c = peerModelCache.get(machineId);
  if (c && (c.loading || Date.now() - c.at < 60000)) return c;
  const next = { loading: true, models: c?.models ?? [], reported: c?.reported, at: 0 };
  peerModelCache.set(machineId, next);
  request({ t: 'peer_models', machineId }, 15000)
    .then(d => peerModelCache.set(machineId, { models: d.models ?? [], reported: !!d.reported, at: Date.now() }))
    .catch(err => peerModelCache.set(machineId, { models: [], error: err.message, at: Date.now() }))
    .finally(peerRefresh);
  return next;
}
const peerOnline = id => S.machines.some(m => m.id === id && m.online && m.canCollaborate);
const peerProv = id => /^(claude|opus|sonnet|haiku)/i.test(id) ? 'claude' : /^(gemini|gemma)-/i.test(id) ? 'google' : 'openai';
const peerDot = id => `<i class="rt-dot rt-${peerProv(id)}"></i>`;
const peerWhen = t => new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function peerPeoplePaint(outgoing) {
  const groups = new Map();
  for (const o of outgoing) {
    const key = [o.member, o.machineId ?? o.machine, o.expires === null ? 'forever' : 'day', o.automatic ? 'auto' : 'ask'].join('\n');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const html = groups.size ? [...groups.entries()].map(([key, list]) => {
    const o = list[0], online = o.automatic && o.machineId && peerOnline(o.machineId);
    const have = new Set(list.map(x => x.model));
    const more = online ? peerModels(o.machineId).models.filter(m => !have.has(m)) : [];
    const until = o.expires === null ? '持续到你撤销' : peerWhen(Math.min(...list.map(x => x.expires))) + ' 到期';
    return `<div class="list peer-person" data-key="${esc(key)}">
      <div class="row sg-row"><span class="peer-av">${esc(o.member.slice(0, 1).toUpperCase())}</span>
        <div class="row-main"><div class="sg-title">${esc(o.member)}</div>
        <div class="sg-sub">用你的 ${esc(o.machine)} · ${until} · ${o.automatic ? '对方自己发起，不用你逐轮点' : '每轮要你确认'}</div></div>
        <span class="sg-right"><button type="button" class="chip peer-del" data-revoke-all="${esc(key)}">全部撤销</button></span></div>
      <div class="peer-models"><div class="sg-sub">可以用的型号${online ? '（点 × 去掉，点 ＋ 加上）' : o.automatic ? '（电脑离线，上线后才能加型号）' : ''}</div>
        <div class="peer-chips">${list.map(x => `<span class="peer-chip">${peerDot(x.model)}<code>${esc(x.model)}</code><button type="button" aria-label="去掉 ${esc(x.model)}" data-revoke="${esc(x.id)}">×</button></span>`).join('')}${more.map(m => `<button type="button" class="peer-chip peer-add" data-add="${esc(m)}">＋ ${peerDot(m)}<code>${esc(m)}</code></button>`).join('')}</div></div>
      ${o.automatic ? peerAwenRow(key, list) : ''}
    </div>`;
  }).join('') : '<div class="list"><div class="peer-empty">还没授权任何人。点右上角“授权新成员”，对方就能用你电脑上的模型额度自己发起协作。</div></div>';
  const box = $('#peer-people');
  if (box.__peer === html) return;
  box.innerHTML = box.__peer = html;
  box.querySelectorAll('[data-revoke]').forEach(b => b.onclick = () => {
    const o = outgoing.find(x => x.id === b.dataset.revoke);
    setConfirm('去掉 ' + (o?.model ?? '这个型号'), '确认去掉', '对方不能再用这个型号，正在跑的协作会停下。已写入的更改会保留。', () => peerRequest(b, { t: 'peer_revoke', id: b.dataset.revoke }));
  });
  box.querySelectorAll('[data-revoke-all]').forEach(b => b.onclick = () => {
    const list = groups.get(b.dataset.revokeAll) ?? [];
    setConfirm('撤销 ' + (list[0]?.member ?? '') + ' 的授权', '全部撤销', '对方马上不能再用这些型号，正在跑的协作会停下。已写入的更改会保留。', async () => {
      for (const o of list) if (!await peerRequest(b, { t: 'peer_revoke', id: o.id })) return;
      toast('已撤销');
    });
  });
  // 也给对方的 Awen 用（借这些型号回话，relay/src/awenpeer.ts）
  box.querySelectorAll('[data-awen-allow]').forEach(b => b.onclick = async () => {
    const list = groups.get(b.dataset.awenAllow) ?? [];
    const allow = b.dataset.on === '1';
    const go = async () => { if (await peerRequest(b, { t: 'peer_awen_allow', ids: list.map(x => x.id), allow })) toast(allow ? '对方的 Awen 也能借这些型号回话了' : '对方的 Awen 不能再借了'); };
    if (!allow) return go();
    setConfirm('也给 ' + (list[0]?.member ?? '对方') + ' 的 Awen 用', '确认开放', '对方的 Awen 跟对方聊天、看事项时会借你这台电脑和订阅额度跑。她这一轮的输入（对方的规矩、事项列表、最近的聊天）会经过你的电脑发给模型服务；你这边只看到借了几轮，看不到内容。她碰不到你电脑上的文件和其他工具。个人订阅一般不许给别人用，建议只在公司 / 团队订阅之间开。', go);
  });
  box.querySelectorAll('[data-add]').forEach(b => b.onclick = async () => {
    const o = groups.get(b.closest('[data-key]').dataset.key)[0];
    const grant = { t: 'peer_offer', member: o.member, machineId: o.machineId, model: b.dataset.add, authorization: o.expires === null ? 'until_revoked' : 'day' };
    if (await peerRequest(b, grant)) toast('已加上 ' + b.dataset.add);
  });
}

/** 授权卡上“也给对方的 Awen 用”那一行：开关 + 今天借了几轮 */
function peerAwenRow(key, list) {
  const on = list.some(x => !x.noAwen);
  const n = list.reduce((a, x) => a + (x.awenToday ?? 0), 0);
  return `<div class="row sg-row peer-awen"><div class="row-main"><div class="sg-title">也给 ${esc(list[0].member)} 的 Awen 用</div>
    <div class="sg-sub">${on ? '对方的 Awen 自己的模型用不了、或对方手动选了时，借这些型号回话' : '关着：只能用来做协作事项'}${n ? ` · 今天借了 ${n} 轮` : ''}</div></div>
    <span class="sg-right"><button type="button" class="chip" data-awen-allow="${esc(key)}" data-on="${on ? '0' : '1'}">${on ? '不给了' : '开放'}</button></span></div>`;
}

// ---------- 授权新成员：找人 → 电脑和型号 → 期限 ----------
let PN = null;
function peerSheetOpen() {
  const machines = S.machines.filter(m => m.online && m.canCollaborate);
  PN = { step: 1, member: '', who: null, machineId: machines[0]?.id ?? '', models: [], dur: 'until_revoked', busy: false };
  $('#peer-mask').hidden = false;
  peerSheetPaint();
  $('#peer-mask').onclick = e => { if (e.target.id === 'peer-mask') peerSheetClose(); };
  document.addEventListener('keydown', peerSheetKey);
}
function peerSheetClose() {
  PN = null;
  const mask = $('#peer-mask');
  if (mask) mask.hidden = true;
  document.removeEventListener('keydown', peerSheetKey);
}
function peerSheetKey(e) { if (e.key === 'Escape') peerSheetClose(); }
let peerLookupSeq = 0;
function peerLookup() {
  const name = PN.member.trim(), seq = ++peerLookupSeq;
  PN.who = name ? 'checking' : null;
  peerWhoPaint();
  if (!name) return;
  clearTimeout(peerLookup.t);
  peerLookup.t = setTimeout(() => request({ t: 'peer_lookup', member: name }, 15000)
    .then(d => { if (PN && seq === peerLookupSeq) PN.who = d.self ? 'self' : d.found ? 'found' : 'missing'; })
    .catch(() => { if (PN && seq === peerLookupSeq) PN.who = 'error'; })
    .finally(() => PN && seq === peerLookupSeq && peerWhoPaint()), 300);
}
function peerWhoPaint() {
  const box = $('#peer-who');
  if (!box || !PN) return;
  const name = esc(PN.member.trim());
  box.innerHTML = {
    checking: '<span class="sg-sub">正在查找…</span>',
    found: `<span class="peer-av">${name.slice(0, 1).toUpperCase()}</span><span><b>${name}</b> <span class="peer-ok">✓ 找到了</span></span>`,
    self: '<span class="err-text">这是你自己</span>',
    missing: '<span class="err-text">没有找到这个用户名，确认一下拼写</span>',
    error: '<span class="err-text">没查到，稍后再试</span>',
  }[PN.who] ?? '<span class="sg-sub">输入后会显示找到的人</span>';
  const next = $('#peer-next');
  if (next) next.disabled = PN.who !== 'found';
}
function peerSheetPaint() {
  const sheet = $('#peer-sheet');
  if (!sheet || !PN) return;
  const s = PN.step, m = S.machines.find(x => x.id === PN.machineId);
  const taken = new Set((S.peer?.outgoing ?? []).filter(o => o.member === PN.member.trim() && o.machineId === PN.machineId).map(o => o.model));
  const info = PN.machineId && peerOnline(PN.machineId) ? peerModels(PN.machineId) : null;
  PN.models = PN.models.filter(x => !taken.has(x) && (!info || info.models.includes(x)));
  let body = '';
  if (s === 1) body = `<div class="peer-lbl">授权给谁</div>
    <input id="peer-member" class="peer-inp" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="对方的 Awen 用户名">
    <div class="peer-who" id="peer-who"></div>
    <div class="peer-foot"><button type="button" class="peer-primary" id="peer-next" disabled>下一步</button></div>`;
  if (s === 2) {
    const pcs = S.machines.map(x => {
      const ok = x.online && x.canCollaborate;
      const why = !x.online ? '离线' : !x.canCollaborate ? '电脑端版本太旧，升级后才能协作' : '对方用的是这台电脑上登录的模型额度';
      return `<button type="button" class="peer-opt peer-radio" data-machine="${esc(x.id)}" aria-checked="${x.id === PN.machineId}"${ok ? '' : ' disabled'}><i class="peer-box"></i><span class="row-main"><span class="sg-title">${esc(x.name)}</span><span class="sg-sub">${why}</span></span></button>`;
    }).join('') || '<div class="peer-empty">还没有连上的电脑</div>';
    const models = !info ? '<div class="peer-empty">先选一台在线的电脑</div>'
      : info.error ? `<div class="peer-empty err-text">${esc(info.error)}</div>`
      : info.loading && !info.models.length ? '<div class="peer-empty">正在读取这台电脑的型号…</div>'
      : peerModelTabs(info.models, taken)
        + (info.reported === false ? '<div class="sg-sub">这台电脑的电脑端没上报型号列表，只能选 Claude Code 的别名。</div>' : '');
    body = `<div class="peer-lbl">用我哪台电脑</div><div class="peer-opts">${pcs}</div>
      <div class="peer-lbl">可以用哪些型号 <small>这台电脑上能用的</small></div><div class="peer-opts">${models}</div>
      <div class="peer-foot"><button type="button" class="chip" id="peer-prev">上一步</button><button type="button" class="peer-primary" id="peer-next"${PN.models.length ? '' : ' disabled'}>下一步</button></div>`;
  }
  if (s === 3) {
    const until = PN.dur === 'day' ? '24 小时后（' + peerWhen(Date.now() + 864e5) + '）到期' : '持续到你撤销';
    body = `<div class="peer-lbl">授权多久</div>
      <div class="peer-seg">${[['until_revoked', '持续到我撤销'], ['day', '24 小时']].map(([v, l]) => `<button type="button" data-dur="${v}" aria-pressed="${PN.dur === v}">${l}</button>`).join('')}</div>
      <div class="peer-sum"><b>${esc(PN.member.trim())}</b> 可以用你 <b>${esc(m?.name ?? '')}</b> 上的 ${PN.models.map(x => '<code>' + esc(x) + '</code>').join('、')} 自己发起协作事项，不用你逐轮确认，${until}。
        <div class="sg-sub">模型只在对方自己的项目里干活，项目工具在对方电脑上执行。仅限服务商明确允许的用途；个人订阅限制账号共享，Awen 授权不会改变订阅条款。</div></div>
      <div class="peer-foot"><button type="button" class="chip" id="peer-prev">上一步</button><button type="button" class="peer-primary" id="peer-ok">确认授权</button></div>`;
  }
  const html = `<div class="peer-sh"><b>授权新成员</b><button type="button" class="peer-x" id="peer-x" aria-label="关闭">×</button></div>
    <div class="peer-steps">${[1, 2, 3].map(i => `<i${i <= s ? ' class="on"' : ''}></i>`).join('')}</div>${body}`;
  if (sheet.__peer === html) return;
  sheet.innerHTML = sheet.__peer = html;
  $('#peer-x').onclick = peerSheetClose;
  const prev = $('#peer-prev'), next = $('#peer-next');
  if (prev) prev.onclick = () => { PN.step--; peerSheetPaint(); };
  if (next) next.onclick = () => { PN.step++; peerSheetPaint(); };
  if (s === 1) {
    const input = $('#peer-member');
    input.value = PN.member;
    peerWhoPaint();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.oninput = () => { PN.member = input.value; peerLookup(); };
    input.onkeydown = e => { if (e.key === 'Enter' && PN.who === 'found') next.click(); };
  }
  sheet.querySelectorAll('[data-machine]').forEach(b => b.onclick = () => { PN.machineId = b.dataset.machine; PN.models = []; peerSheetPaint(); });
  sheet.querySelectorAll('[data-model]').forEach(b => b.onclick = () => {
    const id = b.dataset.model;
    PN.models = PN.models.includes(id) ? PN.models.filter(x => x !== id) : [...PN.models, id];
    peerSheetPaint();
  });
  sheet.querySelectorAll('[data-ptab]').forEach(b => b.onclick = () => { PN.tab = b.dataset.ptab; peerSheetPaint(); });
  sheet.querySelectorAll('[data-dur]').forEach(b => b.onclick = () => { PN.dur = b.dataset.dur; peerSheetPaint(); });
  const ok = $('#peer-ok');
  if (ok) ok.onclick = async () => {
    const grant = { t: 'peer_offer', member: PN.member.trim(), machineId: PN.machineId, model: PN.models.join(','), authorization: PN.dur };
    if (await peerRequest(ok, grant)) { toast('已授权，' + grant.member + ' 现在可以自己发起协作'); peerSheetClose(); }
  };
}

/** 授权页的型号按家分页签（Claude / OpenAI / Gemini）：型号多时 Gemini 不会被挤到长列表最底下 */
const PEER_TABS = [['claude', 'Claude'], ['openai', 'OpenAI'], ['google', 'Gemini']];
function peerModelTabs(models, taken) {
  const groups = PEER_TABS.map(([p, label]) => ({ p, label, ids: models.filter(id => peerProv(id) === p) })).filter(g => g.ids.length);
  if (!groups.some(g => g.p === PN.tab)) PN.tab = groups[0]?.p;
  const cur = groups.find(g => g.p === PN.tab);
  const opt = id => `<button type="button" class="peer-opt" data-model="${esc(id)}" aria-checked="${PN.models.includes(id) || taken.has(id)}"${taken.has(id) ? ' disabled' : ''}><i class="peer-box">✓</i>${peerDot(id)}<code>${esc(id)}</code>${taken.has(id) ? '<span class="peer-tag">已授权</span>' : ''}</button>`;
  const tabs = groups.length > 1 ? `<div class="peer-tabs" role="tablist">${groups.map(g => {
    const n = g.ids.filter(id => PN.models.includes(id)).length;
    return `<button type="button" role="tab" class="peer-tab" data-ptab="${g.p}" aria-selected="${g.p === PN.tab}">${peerDot(g.ids[0])}${g.label}<small>${n ? '已选 ' + n : g.ids.length}</small></button>`;
  }).join('')}</div>` : '';
  return tabs + (cur?.ids.map(opt).join('') ?? '')
    + (cur?.p === 'google' ? '<div class="sg-sub">Gemini 型号用这台电脑上 Antigravity CLI 登录的 Google 账号额度；协作时只开放项目工具，碰不到你电脑上的文件、命令和其他 MCP。</div>' : '');
}

// 新建事项：别人授权的型号和自己的放在同一个选型号面板里（“来自 XX”一组），选了记在隐藏的 #nt-peer 上
function peerNewSync(p, m) {
  const sel = $('#nt-peer');
  if (!sel) return true;
  const choices = S.peer?.incoming ?? [];
  // 从授权通知点进来的（#/t/new/peer/<id>）：型号直接选好
  const fromHash = /^#\/t\/new\/peer\/([^/~?]+)/.exec(location.hash)?.[1];
  const html = '<option value="">自己执行</option>' +
    choices.map(c => `<option value="${esc(c.id)}">${esc(c.owner)} · ${esc(c.model)}</option>`).join('') +
    (sel.value && !choices.some(c => c.id === sel.value) ? `<option value="${esc(sel.value)}">邀请已失效</option>` : '');
  if (sel.__peer !== html) {
    const keep = sel.value;
    sel.innerHTML = sel.__peer = html;
    sel.value = keep;
  }
  if (fromHash && !sel.dataset.fromHash && choices.some(c => c.id === decodeURIComponent(fromHash))) {
    sel.dataset.fromHash = '1';
    sel.value = decodeURIComponent(fromHash);
  }
  const id = sel.value;
  const choice = choices.find(c => c.id === id);
  sel.onchange = () => { $('#nt-agree').checked = false; lmNewSync(); };
  sel.parentNode.hidden = true; // 不再单独一个“协作”下拉框
  if (id) $('#nt-chips').innerHTML = `<button type="button" class="chip pick mp-btn lm-chip peer-lent-chip" data-action="lm-new-model" aria-label="执行模型">${mpDot(choice?.model ?? '')}<span class="pick-text">${esc(choice?.model ?? '邀请已失效')}</span>${choice ? `<span class="peer-from">来自 ${esc(choice.owner)}</span>` : ''}<span class="caret"></span></button>`;
  const agreed = !!(choice?.trusted || choice?.agreed); // 同意过一次（或选了“以后都不用问”）：不再勾
  $('#nt-disclosure').hidden = !id || agreed;
  $('#nt-peer-access').textContent = choice?.automatic ? '发送后会自动启动，模型可读取所选项目。' : '对方确认后模型可读取所选项目。';
  const allowed = !!choice && !choice.problem && p && !p.chat && m?.canCollaborate;
  if (id && !allowed) $('#nt-hint').innerHTML = !choice ? '<span class="err-text">这份授权已失效，换个型号</span>'
    : choice.problem ? `<span class="err-text">${esc(choice.owner)} 的 ${esc(choice.model)} 现在用不了：${esc(choice.problem)}</span> <button type="button" class="link" data-peer-nudge="${esc(choice.id)}">提醒 ${esc(choice.owner)}</button>`
    : !p || p.chat ? '<span class="err-text">借来的型号要选一个具体项目（它在你项目里改代码）</span>'
    : '<span class="err-text">这台电脑的电脑端太旧，升级后才能协作</span>';
  else if (id) $('#nt-hint').textContent = `在「${p.name}」中执行 · 用 ${choice.owner} 的订阅额度`;
  $('#nt-hint').querySelector('[data-peer-nudge]')?.addEventListener('click', e => peerNudge(e.target.dataset.peerNudge, e.target));
  return !id || (allowed && ($('#nt-agree').checked || agreed));
}
/** 选了自己的型号：不再用别人授权的 */
function peerUnpick() {
  const sel = $('#nt-peer');
  if (sel?.value) { sel.value = ''; $('#nt-agree').checked = false; }
}
/** 提醒授权方（推送给他：谁想用、为什么用不了） */
async function peerNudge(id, el) {
  const o = (S.peer?.incoming ?? []).find(c => c.id === id);
  try {
    const r = await request({ t: 'peer_nudge', id }, 15000);
    toast(r?.already ? '刚提醒过了，过一会儿再试' : '已提醒 ' + (o?.owner ?? '对方'));
    if (el) el.textContent = '已提醒';
  } catch (err) { toast(err.message, 'err'); }
}
/** 选型号面板里“来自 XX”那几组（modelpick.js 的 lentHtml / onLent / onNudge） */
function peerPickerExtra() {
  const list = S.peer?.incoming ?? [];
  if (!list.length || !$('#nt-peer')) return {};
  return {
    lentHtml: () => {
      const cur = $('#nt-peer')?.value;
      const groups = new Map();
      for (const c of list) {
        const k = c.owner + '\u0000' + (c.machine ?? '');
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(c);
      }
      return [...groups.values()].map(g => `<div class="mpc-lent"><div class="mpc-lent-h"><span class="peer-av">${esc(g[0].owner.slice(0, 1).toUpperCase())}</span>来自 ${esc(g[0].owner)}${g[0].machine ? ' · ' + esc(g[0].machine) : ''}<small>用对方的订阅额度</small></div>` +
        g.map(c => `<${c.problem ? 'div' : 'button type="button"'} class="mpc-raw${cur === c.id ? ' cur' : ''}${c.problem ? ' mpc-off' : ''}" ${c.problem ? 'data-off="1"' : `data-lent="${esc(c.id)}"`}>${mpDot(c.model)}<span class="mpc-t"><code>${esc(c.model)}</code><span class="peer-from">来自 ${esc(c.owner)}</span>${c.problem ? `<small class="peer-why">现在用不了：${esc(c.problem)}</small>` : ''}</span>${c.problem ? `<span class="link peer-nudge" role="button" data-nudge="${esc(c.id)}">提醒 ${esc(c.owner)}</span>` : cur === c.id ? `<span class="mpc-ck">${ic('ok')}</span>` : ''}</${c.problem ? 'div' : 'button'}>`).join('') + '</div>').join('');
    },
    onLent: id => {
      const sel = $('#nt-peer');
      if (!sel) return;
      sel.value = id;
      sel.dispatchEvent(new Event('change'));
    },
    onNudge: (id, el) => peerNudge(id, el),
  };
}
function peerSession(s) {
  const box = $('#peer-review');
  if (!box) return;
  const reviews = (S.peer?.reviews ?? []).filter(r => r.sessionId === s.id);
  box.hidden = !reviews.length;
  // 要不要问：放在输入框底下的权限按钮里（peerPermPaint），确认卡只剩允许 / 拒绝
  peerPaint(box, reviews.map(r => {
    const a = r.args, test = r.tool === 'run_test';
    return `<div class="peer-card"><b>${test ? '允许在本机运行 npm test？' : '允许修改 ' + esc(String(a.path)) + '？'}</b>
      ${test ? '<span class="warn">测试会以你的系统权限执行项目代码，可能访问项目外的文件和网络。输出会发给对方模型。仅在信任当前代码时允许。</span>' :
        '<pre>' + (a.before ? '原文\n' + esc(String(a.before)) + '\n\n替换为' : '新建文件') + '\n' + esc(String(a.after)) + '</pre>'}
      <div class="peer-actions">${peerButton(r.id, 'no', '拒绝')}<button type="button" class="peer-primary" data-decision="yes" data-id="${esc(r.id)}">允许</button></div>
      <div class="peer-hint">不想每次问：点输入框左下角的权限按钮</div></div>`;
  }).join(''));
  $('#s-model').closest('button').hidden = $('#s-eff-wrap').hidden = $('#ctx-chip').hidden = !!s.peer;
  const attach = $('#msg').closest('.composer').querySelector('.attach-btn');
  if (attach) attach.hidden = !!s.peer;
  peerPermPaint(s);
}
/** 借来的型号改文件、跑测试要不要问我：现在是哪一档 */
function peerPermLevel(s) {
  if (peerTrusted(s.peer.id)) return 'all';
  return (S.peer?.allowed ?? []).includes(s.id) ? 'task' : 'ask';
}
const PEER_PERM_CHIP = { ask: '每次问', task: '本事项自动允许', all: '都自动允许' };
/** 输入框底下的权限按钮（像 Claude 桌面版的权限模式），点开从上方弹出 3 档 */
function peerPermPaint(s) {
  const row = $('#msg')?.closest('.composer')?.querySelector('.composer-row');
  if (!row) return;
  let btn = row.querySelector('#peer-perm');
  if (!s.peer) { btn?.remove(); $('#peer-perm-menu')?.remove(); return; }
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button'; btn.id = 'peer-perm'; btn.className = 'peer-perm';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.title = '借来的型号改文件、跑测试要不要问你';
    row.insertBefore(btn, row.querySelector('.sp'));
    btn.onclick = (e) => { e.stopPropagation(); peerPermMenu(btn); };
  }
  const level = peerPermLevel(s);
  btn.dataset.level = level;
  btn.dataset.session = s.id;
  btn.innerHTML = `<span>${level === 'ask' ? '🛡' : '✓'} ${PEER_PERM_CHIP[level]}</span><span class="caret"></span>`;
  if ($('#peer-perm-menu')) peerPermMenu(btn, true);
}
function peerPermMenu(btn, repaint = false) {
  let menu = $('#peer-perm-menu');
  if (menu && !repaint) { menu.remove(); return; }
  const s = S.sessions.get(btn.dataset.session);
  if (!s?.peer) return menu?.remove();
  const level = peerPermLevel(s), owner = esc(s.peer.owner ?? '对方');
  const items = [
    ['ask', '每次问我', '改文件、跑测试前在这里弹确认，最多等 10 分钟'],
    ['task', '这个事项里不用问', '只在这个事项里自动允许，别的事项照旧问'],
    ['all', `${owner} 的型号都不用问`, '以后借这份授权都自动允许，设置里也能改回'],
  ];
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'peer-perm-menu'; menu.className = 'peer-perm-menu'; menu.setAttribute('role', 'menu');
    btn.closest('.composer').append(menu);
    const off = (e) => { if (!menu.isConnected) return document.removeEventListener('click', off, true);
      if (!menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) { menu.remove(); document.removeEventListener('click', off, true); } };
    setTimeout(() => document.addEventListener('click', off, true));
  }
  menu.innerHTML = '<div class="peer-perm-head">改文件、跑测试要不要问你</div>' + items.map(([k, t, d]) =>
    `<button type="button" role="menuitemradio" aria-checked="${k === level}" data-level="${k}"><span class="ck">${k === level ? '✓' : ''}</span><span><b>${t}</b><small>${d}</small></span></button>`).join('');
  const r = btn.getBoundingClientRect(), host = btn.closest('.composer').getBoundingClientRect();
  menu.style.left = Math.max(8, r.left - host.left) + 'px';
  menu.querySelectorAll('button[data-level]').forEach(b => b.onclick = async () => {
    const want = b.dataset.level;
    menu.remove();
    if (want !== level) await peerPermSet(b, s, level, want);
  });
}
/** 切档：all = 这份授权不用问；task = 这个事项不用问；ask = 两个都撤掉 */
async function peerPermSet(b, s, from, to) {
  const id = s.peer.id;
  if (from === 'all' && !(await peerRequest(b, { t: 'peer_trust', id, trust: false }))) return;
  if (from === 'task' && to !== 'all' && !(await peerRequest(b, { t: 'peer_trust', sessionId: s.id, trust: false }))) return;
  if (to === 'all') await peerRequest(b, { t: 'peer_trust', id, trust: true });
  if (to === 'task') await peerRequest(b, { t: 'peer_trust', id, sessionId: s.id, trust: true });
}
function peerChanged(next) {
  const prev = S.peer;
  S.peer = next;
  peerRefresh();
  lmNewSync();
  // Awen 选的共享型号显示“来自 XX”（awenpeer.js）：授权列表到了 / 变了跟着刷新
  for (const el of document.querySelectorAll('#sup-model')) el.textContent = awenPeerModelName(supModelName(S.supervisor?.settings?.model));
  const s = S.sessions.get(route().id);
  if (s && $('#s-title')) peerSession(s);
  const fresh = (list, test = () => true) => next[list].find(x => test(x) && !prev?.[list]?.some(y => y.id === x.id));
  const review = fresh('reviews');
  const note = review ? '项目操作需要你确认' : fresh('turns', t => !t.running) ? '协作请求等待你确认' : fresh('incoming') ? '收到协作邀请' : '';
  if (note) toast(note, '', { label: '查看', fn: () => go(review ? '#/s/' + review.sessionId : '#/settings/peer') });
}
