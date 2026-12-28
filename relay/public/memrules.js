'use strict';

// ============ 设置 → 我的规矩：一条一行地改（用户 12-18 选的方案 B，交互稿 docs/mockups/my-rules-edit-*.html） ============
// 规矩还是一份短文（memory.text），这里只是换个样子看和改：按“# 通用 / # 项目：xx”分节、节里按小标题分卡片，每条一行。
// 点一条就地改（回车保存、Esc 取消），可以删、换节；电脑上拖 ⋮⋮ 换位置。每次改完整份存一次（mem_set），存成版本。
// Awen 记的（句尾带“（MM-DD）”或“（Awen 记）”）带琥珀色标签，点“算我的”去掉日期——之后就算你写的。
// 所有改动都按行改原文，认不出的行（段落、空行、别的格式）原样保留；“编辑原文”还是原来的整篇文本框。
// 纯函数挂在 MemRules 上（测试见 relay/src/memrules.test.ts）；app.js 的 renderMemory 只接线：memRulesPaint / MemRules.hooks。

(function (root) {
  const HEAD = /^#{1,3}\s*(.+?)\s*$/;
  const ITEM = /^(\s*(?:[-*+•]|\d+[.、)）])\s+)(.*)$/;
  const TAGS = ['（Awen 记）', '（秘书记）', '（总管记）'];
  const DATES = /((?:\s*（\d{1,2}-\d{1,2}）)+)\s*$/;
  const ENDPOINT = /^默认终点\s*[:：]\s*(.+)$/;

  /** 一条的正文：去掉日期和“Awen 记”标记；aw = 是不是 Awen 记的，date = 第一个日期 */
  function splitItem(body) {
    let t = body;
    let aw = false;
    for (const g of TAGS) if (t.includes(g)) { aw = true; t = t.split(g).join(''); }
    let date = '';
    const m = DATES.exec(t);
    if (m) { aw = true; date = m[1].match(/\d{1,2}-\d{1,2}/)[0]; t = t.slice(0, m.index); }
    return { text: t.trim(), aw, date };
  }

  /** 原文 → 节 / 卡片 / 条目（每条记着它在第几行，改动都按行来） */
  function parse(text) {
    const lines = String(text ?? '').split('\n');
    const secs = [];
    let sec = { title: '', head: -1, groups: [] };
    secs.push(sec);
    let grp = null;
    const nextNonBlank = (i) => { for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return lines[j]; return ''; };
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const h = HEAD.exec(line);
      if (h) { sec = { title: h[1], head: i, groups: [] }; secs.push(sec); grp = null; return; }
      const it = ITEM.exec(line);
      if (!it && ITEM.test(nextNonBlank(i)) && !HEAD.test(nextNonBlank(i))) {
        grp = { title: line.trim(), line: i, items: [] };
        sec.groups.push(grp);
        return;
      }
      if (!grp) { grp = { title: '', line: -1, items: [] }; sec.groups.push(grp); }
      const s = splitItem(it ? it[2] : line.trim());
      grp.items.push({ ln: i, pre: it ? it[1] : '', ...s });
    });
    if (!secs[0].groups.length) secs.shift();
    for (const s of secs) {
      if (!s.groups.length) s.groups.push({ title: '', line: -1, items: [] });
      s.endpoint = '';
      for (const g of s.groups) for (const x of g.items) { const m = ENDPOINT.exec(x.text); if (m) s.endpoint = m[1].trim(); }
    }
    return secs;
  }

  const secLabel = (t) => (!t || /^通用/.test(t) ? '通用' : t.replace(/^项目\s*[:：]\s*/, '项目 '));
  const grpLabel = (g) => (g.title || '').replace(/[（(][^）)]*[）)]\s*$/, '') || '';
  const oneLine = (s) => String(s ?? '').replace(/\s*\n+\s*/g, ' ').trim();

  /** 去掉多出来的连续空行（删掉一条后常见） */
  function tidy(lines) {
    const out = [];
    for (const l of lines) if (l.trim() || (out.length && out[out.length - 1].trim())) out.push(l);
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join('\n');
  }

  /** 改一条：你改过的就算你写的（去掉日期 / Awen 记标记） */
  function editItem(text, ln, body) {
    const lines = String(text).split('\n');
    const it = ITEM.exec(lines[ln] ?? '');
    const b = oneLine(body);
    if (!b) return deleteItem(text, ln);
    lines[ln] = (it ? it[1] : '') + b;
    return tidy(lines);
  }
  function deleteItem(text, ln) {
    const lines = String(text).split('\n');
    lines.splice(ln, 1);
    return tidy(lines);
  }
  /** “算我的”：只去掉日期和标记，字不动 */
  function confirmItem(text, ln) {
    const lines = String(text).split('\n');
    const it = ITEM.exec(lines[ln] ?? '');
    lines[ln] = (it ? it[1] : '') + splitItem(it ? it[2] : lines[ln].trim()).text;
    return tidy(lines);
  }
  /** 一张卡片最后一条的下一行（新条目插在这里） */
  function groupEnd(secs, si, gi) {
    const s = secs[si];
    const g = s.groups[gi];
    if (g.items.length) return g.items[g.items.length - 1].ln + 1;
    if (g.line >= 0) return g.line + 1;
    return s.head + 1;
  }
  function addItem(text, si, gi, body) {
    const b = oneLine(body);
    if (!b) return String(text);
    const secs = parse(text);
    if (!secs[si]?.groups[gi]) return String(text);
    const lines = String(text).split('\n');
    lines.splice(groupEnd(secs, si, gi), 0, '- ' + b);
    return tidy(lines);
  }
  /** 挪一条：before = 挪到那一行前面；没给就放到 (si, gi) 那张卡片最后 */
  function moveItem(text, ln, to) {
    const lines = String(text).split('\n');
    const secs = parse(text);
    let at = to.before ?? (secs[to.si]?.groups[to.gi] ? groupEnd(secs, to.si, to.gi) : -1);
    if (at < 0 || at === ln || at === ln + 1) return String(text);
    let line = lines[ln];
    if (!ITEM.test(line)) line = '- ' + line.trim();
    lines.splice(ln, 1);
    if (at > ln) at--;
    lines.splice(at, 0, line);
    return tidy(lines);
  }
  /** 这一行在哪个节、哪张卡片 */
  function whereIs(secs, ln) {
    for (let si = 0; si < secs.length; si++) for (let gi = 0; gi < secs[si].groups.length; gi++) if (secs[si].groups[gi].items.some((x) => x.ln === ln)) return { si, gi };
    return null;
  }
  const awCount = (secs) => secs.reduce((n, s) => n + s.groups.reduce((m, g) => m + g.items.filter((x) => x.aw).length, 0), 0);

  // ---------------- 界面 ----------------
  const MR = { q: '', onlyAw: false, raw: false, editing: null, fold: new Set(), status: '', busy: false, text: null };
  // 默认接 app.js 的全局（S、request、renderMemory、$ 在运行时才有）；测试里可以换掉
  const hooks = {
    text: () => (typeof S !== 'undefined' && S.mem?.info ? S.mem.info.text : null),
    save: async (text) => {
      S.mem.info = await request({ t: 'mem_set', text, version: MR.version });
      const t = document.getElementById('mem-text');
      if (t && t.value === (t.dataset.base ?? '')) { t.value = t.dataset.base = S.mem.info.text; t.oninput?.(); }
      S.mem.diff = null;
      renderMemory();
    },
    rawDirty: () => { const t = document.getElementById('mem-text'); return !!t && t.value !== (t.dataset.base ?? ''); },
    rawReset: () => { const t = document.getElementById('mem-text'); if (t) { t.value = t.dataset.base ?? ''; t.oninput?.(); } },
  };
  const H = (s) => (typeof esc === 'function' ? esc(s) : String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
  function mark(t, q) {
    if (!q) return H(t);
    const i = t.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? H(t) : H(t.slice(0, i)) + '<mark>' + H(t.slice(i, i + q.length)) + '</mark>' + H(t.slice(i + q.length));
  }
  const foldKey = (s, g) => s.title + '\u0001' + g.title;

  function itemHtml(secs, x, si, gi, q) {
    if (MR.editing && MR.editing.ln === x.ln) return editHtml(secs, si, gi, x.text, x.ln);
    const badge = x.aw
      ? `<span class="mr-aw" title="Awen 记的，夜里整理时可能合并或删掉">Awen 记${x.date ? ' · ' + H(x.date) : ''}<button type="button" data-mr="mine" title="去掉日期，之后算你写的">算我的</button></span>`
      : '';
    return `<div class="mr-it${x.aw ? ' aw' : ''}" data-ln="${x.ln}" draggable="true"><span class="mr-hd" title="拖动换位置">⋮⋮</span><span class="mr-tx" data-mr="edit" role="button" tabindex="0">${mark(x.text, q)}</span>${badge}<span class="mr-acts"><button type="button" data-mr="edit">改</button><button type="button" class="mr-del" data-mr="del">删</button></span></div>`;
  }
  function editHtml(secs, si, gi, body, ln) {
    const opts = secs.flatMap((s, a) => s.groups.map((g, b) => `<option value="${a}:${b}"${a === si && b === gi ? ' selected' : ''}>${H(secLabel(s.title))}${grpLabel(g) ? ' › ' + H(grpLabel(g)) : ''}</option>`)).join('');
    return `<div class="mr-it mr-ed" data-ln="${ln ?? ''}" data-si="${si}" data-gi="${gi}"><textarea class="mr-ta" rows="2" placeholder="写一条规矩">${H(body)}</textarea>
      <div class="mr-edbar"><label class="muted small">放在 <select class="mr-move">${opts}</select></label><span class="mr-sp"></span>
      ${ln != null ? '<button type="button" class="small-btn ghost mr-del" data-mr="del">删除</button>' : ''}<button type="button" class="small-btn ghost" data-mr="cancel">取消</button><button type="button" class="small-btn" data-mr="ok">保存</button></div></div>`;
  }

  function listHtml(secs) {
    const q = MR.q.trim();
    const filtering = !!q || MR.onlyAw;
    const html = secs
      .map((s, si) => {
        const groups = s.groups
          .map((g, gi) => {
            const items = g.items.filter((x) => (!q || x.text.toLowerCase().includes(q.toLowerCase())) && (!MR.onlyAw || x.aw));
            const adding = MR.editing && MR.editing.ln == null && MR.editing.si === si && MR.editing.gi === gi;
            if (filtering && !items.length && !adding) return '';
            const fold = !filtering && !adding && MR.fold.has(foldKey(s, g));
            const head = g.title ? `<button type="button" class="mr-gh" data-mr="fold" data-si="${si}" data-gi="${gi}" aria-expanded="${!fold}"><span class="mr-car">▾</span>${H(grpLabel(g))}<span class="mr-n">${g.items.length}</span></button>` : '';
            return `<div class="mr-grp${fold ? ' fold' : ''}" data-si="${si}" data-gi="${gi}">${head}
              <div class="mr-items">${items.map((x) => itemHtml(secs, x, si, gi, q)).join('')}${adding ? editHtml(secs, si, gi, '', null) : ''}</div>
              ${adding ? '' : `<button type="button" class="mr-add" data-mr="add" data-si="${si}" data-gi="${gi}">＋ 加一条</button>`}</div>`;
          })
          .join('');
        if (!groups.trim()) return '';
        return `<section class="mr-sec"><div class="mr-st">${H(secLabel(s.title))}${s.endpoint ? `<span class="mr-end">默认终点：${H(s.endpoint)}</span>` : ''}</div>${groups}</section>`;
      })
      .join('');
    if (html) return html;
    if (filtering) return `<p class="muted small mr-empty">没有${q ? `含“${H(q)}”的规矩` : ' Awen 记的条目'}</p>`;
    return `<p class="muted small mr-empty">还没有规矩。点“编辑原文”写，或者在聊天里跟 Awen 说“记住……”。</p>`;
  }

  function toolHtml(secs) {
    const n = awCount(secs);
    return `<div class="mr-tool"><input class="mr-q" type="search" placeholder="搜一条规矩" value="${H(MR.q)}"${MR.raw ? ' hidden' : ''}>
      ${n && !MR.raw ? `<button type="button" class="mr-flt" data-mr="onlyaw" aria-pressed="${MR.onlyAw}">Awen 记的 ${n} 条</button>` : ''}
      <span class="mr-status small" id="mr-status">${H(MR.status)}</span>
      <button type="button" class="small-btn ghost mr-rawbtn" data-mr="raw">${MR.raw ? '回到分条' : '编辑原文'}</button></div>`;
  }

  function layersHtml(info) {
    if (!info?.layers) return '';
    const { layers, defaults, basics, choices, updateWhen, autonomy, autonomyMeta } = info;
    const btn = (layer, id, label) => `<button type="button" class="small-btn ghost" data-layer="${H(layer)}" data-id="${H(id)}">${H(label)}</button>`;
    const row = (text, actions) => `<div class="lr-row"><div>${H(text)}</div><div class="lr-actions">${actions}</div></div>`;
    const labels = {follow:'跟随更新',custom:'保留个人版本',removed:'已改或删除',declined:'已拒收',available:'可添加'};
    const available = Object.values(layers.entries).filter(e=>e.state==='available').length;
    const entries = Object.entries(defaults).map(([id,text])=>{
      const state = layers.entries[id].state;
      return row(text, `<span class="muted small">${labels[state]}</span>` +
        (state==='follow'?'':btn('follow',id,state==='available'?'添加':'采用默认')) +
        (state==='available'?btn('decline',id,'不添加'):''));
    }).join('');
    const personal = Object.entries(choices).map(([id,text])=>row(text,
      info.text.split('\n').includes('- '+text)?'<span class="muted small">已添加，可在下方编辑或删除</span>':btn('choose',id,'加入我的规矩'))).join('');
    const mode = {idle:'等空闲',now:'立即更新',off:'不自动更新'};
    const updates = Object.entries(mode).filter(([id])=>id!=='now'||info.canAutoNow!==false).map(([id,title])=>id===updateWhen?`<b>${title} ✓</b>`:btn('update',id,title)).join('');
    const conflicts = /不用等空闲|不等空闲|等空闲再做/.test(info.text);
    let autonomyHtml = '';
    if (autonomy && autonomyMeta?.presets?.length) {
      const preset = autonomy.preset || 'balanced';
      const curMeta = autonomyMeta.presets.find((p) => p.id === preset);
      const ov = autonomy.overrides || {};
      const ovCount = Object.keys(ov).length;
      const presetBtns = autonomyMeta.presets
        .map((p) => (p.id === preset ? `<b>${H(p.label)} ✓</b>` : btn('autonomy_preset', p.id, p.label)))
        .join('');
      const capRows = (autonomyMeta.caps || []).map((c) => {
        const base = autonomyMeta.matrix?.[preset]?.[c.id] || 'ask';
        const eff = ov[c.id] || base;
        const custom = ov[c.id] && ov[c.id] !== base;
        const acts =
          (eff === 'auto_notify' ? '<b>直接做+知会 ✓</b>' : btn('autonomy_cap', `${c.id}:auto_notify`, '直接做+知会')) +
          (eff === 'ask' ? '<b>待你处理确认 ✓</b>' : btn('autonomy_cap', `${c.id}:ask`, '待你处理确认')) +
          (custom ? `<span class="muted small">已微调</span>${btn('autonomy_cap', `${c.id}:default`, '跟随档位')}` : '');
        return `<div class="lr-cap"><div><span>${H(c.label)}</span><div class="muted small">${H(c.desc)}</div></div><div class="lr-actions">${acts}</div></div>`;
      }).join('');
      autonomyHtml = `<div class="lr-row"><div>后台配置与账号调整</div>
        ${curMeta ? `<div class="muted small">${H(curMeta.desc)}</div>` : ''}
        <div class="lr-actions">${presetBtns}</div>
        <details class="lr-sub"><summary>按项微调（${(autonomyMeta.caps || []).length} 项能力${ovCount ? ` · 已微调 ${ovCount} 项` : ''}）</summary>${capRows}</details></div>`;
    }
    return `<div class="lr-panel" ${MR.raw?'hidden':''}>
      <details><summary>产品流程 · 所有账号都有</summary>${basics.map(t=>row(t,'')).join('')}
      ${layers.archived.length?'<p class="muted small">以下旧默认已由产品接手</p>'+layers.archived.map(t=>row(t,'')).join(''):''}</details>
      <details><summary>默认规矩${available?' · '+available+' 条可选':''}</summary>
      <p class="muted small">下方正文可改、可删。改过或删掉的不会跟着更新。采用默认会保留你写的内容，请核对有无冲突。</p>${entries}
      ${btn('suggest','','向管理员推荐一条做法')}</details>
      <details ${layers.setup?'':'open'}><summary>个人选择 · 授权、电脑、待办与收件箱</summary>
      <p class="muted small">只对自己生效。可跳过，稍后再选。加入规矩不会立即创建定时或授予对外操作权限。</p>
      ${autonomyHtml}
      <div class="lr-row">电脑端自动更新<div class="lr-actions">${updates}</div>
      <p class="muted small">${updateWhen==='now'?'立即更新不受每天一次限制，可能打断正在跑的任务。':'每台电脑每天最多自动更新一次，有活就一直等。想马上换新版，到电脑那里点“更新”。'}</p>
      ${conflicts?'<p class="muted small">正文里也有更新约定。自动更新按上方开关执行，请核对旧文字。</p>':''}</div>
      ${personal}${layers.setup?'':btn('finish','','完成或跳过')}</details>
      <h3>我的规矩</h3></div>`;
  }

  async function applyLayer(b) {
    if (hooks.rawDirty() || MR.editing) return toast('请先保存正在编辑的内容');
    const {layer,id} = b.dataset;
    if(layer==='suggest') return window.AwenQuickFeedback.open({ruleOnly:true,defaultSummary:'建议纳入默认规矩：'});
    const open = [...b.closest('.lr-panel').querySelectorAll('details')].map(d=>d.open);
    b.disabled=true;
    try {
      const info = await request({t:'mem_set',layer,id,version:MR.version});
      S.mem.info=info;
      S.mem.diff=null;
      if(document.getElementById('mem-rules')) {
        renderMemory();
        if(layer!=='finish') document.querySelectorAll('.lr-panel details').forEach((d,i)=>d.open=open[i]);
      }
    } catch(e) { toast(e.message); } finally { b.disabled=false; }
  }

  /** 画到 box 里（app.js 每次 renderMemory 都调）；正在改的那条不打断 */
  function paint(box) {
    if (!box) return;
    const text = hooks.text();
    if (text == null) { box.innerHTML = '<div class="muted small mr-empty">加载中…</div>'; return; }
    const info = typeof S !== 'undefined'?S.mem?.info:null;
    MR.version=info?.version;
    MR.text = text;
    const secs = parse(text);
    if (MR.editing?.ln != null && !secs.some((s) => s.groups.some((g) => g.items.some((x) => x.ln === MR.editing.ln && x.text === MR.editing.text)))) MR.editing = null; // 那一行被别处改了
    const active = document.activeElement;
    if (box.contains(active) && active.matches('.mr-ta')) return; // 正在打字：不重画
    const qFocus = active?.matches?.('.mr-q') ? active.selectionStart : null;
    box.innerHTML = layersHtml(info) + toolHtml(secs) + `<div class="mr-list"${MR.raw ? ' hidden' : ''}>${listHtml(secs)}</div>`;
    const raw = document.getElementById('mem-raw-card');
    if (raw) raw.hidden = !MR.raw;
    if (qFocus != null) { const q = box.querySelector('.mr-q'); q.focus(); q.setSelectionRange(qFocus, qFocus); }
    const ta = box.querySelector('.mr-ta');
    if (ta) { grow(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
  const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; };
  const boxOf = (el) => el.closest('#mem-rules');

  async function commit(box, next, done) {
    if (next === MR.text) { MR.editing = null; paint(box); return; }
    MR.busy = true;
    MR.status = '保存中…';
    MR.editing = null;
    MR.text = next;
    document.activeElement?.blur?.();
    paint(box);
    try {
      await hooks.save(next);
      MR.status = '✓ 已保存';
      if (done) done();
    } catch (err) {
      MR.status = '';
      if (typeof toast === 'function') toast('没存上：' + err.message, 'err');
    }
    MR.busy = false;
    paint(box);
  }

  function saveEdit(box, row) {
    const body = row.querySelector('.mr-ta').value;
    const [si, gi] = row.querySelector('.mr-move').value.split(':').map(Number);
    const ln = row.dataset.ln === '' ? null : Number(row.dataset.ln);
    let next = MR.text;
    if (ln == null) next = addItem(next, si, gi, body);
    else {
      const secs = parse(next);
      const from = whereIs(secs, ln);
      const cur = secs[from.si].groups[from.gi].items.find((x) => x.ln === ln);
      if (!oneLine(body)) return delItem(box, ln);
      if (oneLine(body) !== cur.text) next = editItem(next, ln, body);
      if (from.si !== si || from.gi !== gi) next = moveItem(next, ln, { si, gi });
    }
    commit(box, next);
  }
  function delItem(box, ln) {
    const before = MR.text;
    const secs = parse(before);
    const w = whereIs(secs, ln);
    const x = w && secs[w.si].groups[w.gi].items.find((i) => i.ln === ln);
    commit(box, deleteItem(before, ln), () => {
      if (typeof toast === 'function') toast(`删掉了“${(x?.text ?? '').slice(0, 14)}${(x?.text ?? '').length > 14 ? '…' : ''}”`, '', { label: '撤销', fn: () => commit(box, before) });
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      const b = e.target.closest?.('[data-mr]');
      const box = b && boxOf(b);
      if (!box) return;
      const act = b.dataset.mr;
      const row = b.closest('.mr-it');
      const ln = row && row.dataset.ln !== '' ? Number(row.dataset.ln) : null;
      if (MR.busy && act !== 'fold') return;
      if (act === 'fold') {
        const secs = parse(MR.text);
        const k = foldKey(secs[+b.dataset.si], secs[+b.dataset.si].groups[+b.dataset.gi]);
        MR.fold.has(k) ? MR.fold.delete(k) : MR.fold.add(k);
        return paint(box);
      }
      if (act === 'edit') {
        const secs = parse(MR.text);
        const w = whereIs(secs, ln);
        MR.editing = { ln, text: secs[w.si].groups[w.gi].items.find((x) => x.ln === ln).text };
        document.activeElement?.blur?.();
        return paint(box);
      }
      if (act === 'add') { MR.editing = { ln: null, si: +b.dataset.si, gi: +b.dataset.gi }; document.activeElement?.blur?.(); return paint(box); }
      if (act === 'cancel') { MR.editing = null; document.activeElement?.blur?.(); return paint(box); }
      if (act === 'ok') return saveEdit(box, row);
      if (act === 'del') return delItem(box, ln);
      if (act === 'mine') return commit(box, confirmItem(MR.text, ln));
      if (act === 'onlyaw') { MR.onlyAw = !MR.onlyAw; return paint(box); }
      if (act === 'raw') {
        if (MR.raw && hooks.rawDirty() && !confirm('原文改了还没保存，不要这些改动了？')) return;
        MR.raw = !MR.raw;
        MR.editing = null;
        if (!MR.raw) hooks.rawReset?.();
        return paint(box);
      }
    });
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      const box = t?.closest && boxOf(t);
      if (!box) return;
      if (t.matches('.mr-ta')) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); saveEdit(box, t.closest('.mr-it')); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); MR.editing = null; t.blur(); paint(box); }
      } else if (t.matches('.mr-tx') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.click(); }
    });
    document.addEventListener('input', (e) => {
      const t = e.target;
      const box = t?.closest && boxOf(t);
      if (!box) return;
      if (t.matches('.mr-ta')) grow(t);
      if (t.matches('.mr-q')) { MR.q = t.value; paint(box); }
    });
    // 电脑上拖动换位置：拖到一条上 = 放在它前面；拖到卡片空白处 = 放到那张卡片最后
    let dragLn = null;
    document.addEventListener('dragstart', (e) => {
      const row = e.target.closest?.('#mem-rules .mr-it[draggable]');
      if (!row || MR.busy) return;
      dragLn = Number(row.dataset.ln);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.innerText);
      row.classList.add('dragging');
    });
    const clearOver = () => document.querySelectorAll('#mem-rules .drop-before, #mem-rules .drop-in').forEach((x) => x.classList.remove('drop-before', 'drop-in'));
    document.addEventListener('dragover', (e) => {
      if (dragLn == null) return;
      const row = e.target.closest?.('#mem-rules .mr-it:not(.mr-ed)');
      const grp = e.target.closest?.('#mem-rules .mr-grp');
      if (!row && !grp) return;
      e.preventDefault();
      clearOver();
      if (row) row.classList.add('drop-before');
      else grp.classList.add('drop-in');
    });
    document.addEventListener('drop', (e) => {
      if (dragLn == null) return;
      const box = e.target.closest?.('#mem-rules');
      const row = e.target.closest?.('#mem-rules .mr-it:not(.mr-ed)');
      const grp = e.target.closest?.('#mem-rules .mr-grp');
      const ln = dragLn;
      dragLn = null;
      clearOver();
      if (!box || (!row && !grp)) return;
      e.preventDefault();
      const to = row ? { before: Number(row.dataset.ln) } : { si: +grp.dataset.si, gi: +grp.dataset.gi };
      commit(box, moveItem(MR.text, ln, to));
    });
    document.addEventListener('dragend', () => { dragLn = null; clearOver(); document.querySelectorAll('#mem-rules .dragging').forEach((x) => x.classList.remove('dragging')); });
  }

  if(typeof document!=='undefined') document.addEventListener('click',e=>{
    const button=e.target.closest?.('#mem-rules [data-layer]');
    if(button) void applyLayer(button);
  });
  root.MemRules = { parse, splitItem, editItem, deleteItem, confirmItem, addItem, moveItem, awCount, secLabel, paint, hooks, state: MR };
  root.memRulesPaint = () => paint(typeof document !== 'undefined' ? document.getElementById('mem-rules') : null);
})(typeof window !== 'undefined' ? window : globalThis);
