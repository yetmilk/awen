'use strict';

// ============ 设置 › 我的代表（12-22 用户定的，稿子 docs/proposals/awen-delegate/mock-phone.html） ============
// 别人在飞书等渠道直接找用户的 Awen；每个代表能碰哪些项目、能不能干活、做到哪一步、谁能找它，都在这里定。
// 数据走 ws：{ t: 'delegate', op: 'list' | 'create' | 'set' | 'remove' | 'person' }（relay/src/delegateflow.ts），变了 relay 推 { t: 'delegates' }。
// settings.js 只留接线（sub === 'delegate' 调 AwenDelegates.page）；用到的全局函数都在调用时才取。
(() => {
  const D = { reps: null, projects: [], err: '', busy: false, secret: false };
  const find = (id) => D.reps?.find((r) => r.id === id);
  const here = () => { const r = route(); return r.name === 'settings' && r.sub === 'delegate' ? r : null; };
  const LINK = { on: ['live', '开着'], connecting: ['', '正在连…'], error: ['bad', '连不上'], off: ['', '停用'] };
  const names = (xs) => xs.slice(0, 3).join('、') + (xs.length > 3 ? ` 等 ${xs.length} 个` : '');

  /** 一句话说清这个代表现在能干什么 */
  function summary(r) {
    if (!r.on) return '已停用：谁找它都不回，在做的事项有问题改找你。';
    if (r.link.state === 'error') return '连不上：' + (r.link.error || '飞书没有回应');
    if (!r.projects.length) return '还没选项目：它现在接不了活，也查不了东西。';
    const who = r.who === 'all' ? '能找到它的人都能用' : r.people.length ? `${names(r.people.map((p) => p.name))}可以找它` : '还没有人能用，第一次来的会先问你';
    return `${who}，只能在 ${names(r.projects)} 里${r.mode === 'work' ? `开事项干活，做到${r.upto === 'main' ? '合进主分支' : '本地 / 测试环境'}` : '问问题'}。`;
  }
  const dot = (r) => { const [c, t] = LINK[r.link.state] ?? LINK.off; return `<span class="dl-tag ${c}">${t}</span>`; };
  const group = (title, body, note = '') => `<h2 class="sg-heading">${title}</h2><div class="list sg-list">${body}</div>${note ? `<p class="dl-note">${note}</p>` : ''}`;
  const row = (title, sub, right, attrs) => `<button type="button" class="row sg-row sg-tap sg-btnrow" ${attrs}><div class="row-main"><div class="sg-title">${title}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right}</button>`;
  const pick = (k, v, title, sub, on, box = false) => row(title, sub, `<span class="dl-ck${box ? ' box' : ''}${on ? ' on' : ''}"></span>`, `data-dl-set="${k}" data-v="${esc(v)}" role="${box ? 'checkbox' : 'radio'}" aria-checked="${on}"`);
  const sw = (k, title, sub, on) => row(title, sub, `<span class="dl-sw${on ? ' on' : ''}"></span>`, `data-dl-set="${k}" data-v="${on ? '' : '1'}" role="switch" aria-checked="${on}"`);
  const locked = (title, text) => group(title, `<div class="row sg-row"><div class="row-main"><div class="sg-sub">${text}</div></div><span class="dl-tag">锁定</span></div>`);

  function listHtml() {
    return `<p class="dl-lead">别人直接找它说话，它替你接活。每个代表能碰什么，由你在这里定。</p>
      ${D.reps.length ? `<div class="list sg-list">${D.reps.map((r) => `<a class="row sg-row sg-tap" href="#/settings/delegate/${r.id}"><div class="row-main"><div class="sg-title">${esc(r.name)}${dot(r)}${r.asks.length ? `<span class="dl-tag warn">${r.asks.length} 人等你同意</span>` : ''}</div><div class="sg-sub">${esc(summary(r))}</div></div><span class="sg-chev">${ic('right')}</span></a>`).join('')}</div>` : ''}
      <div class="list sg-list dl-new"><a class="row sg-row sg-tap" href="#/settings/delegate/new"><div class="row-main"><div class="sg-title dl-pri">＋ 新建飞书代表</div><div class="sg-sub">${D.reps.length ? '想给另一拨人单独一套权限，就再建一个' : '接一个飞书机器人，同事在飞书里就能找它'}</div></div><span class="sg-chev">${ic('right')}</span></a></div>`;
  }

  const STEPS = `<ol class="dl-steps">
      <li>打开<a href="https://open.feishu.cn/app" target="_blank" rel="noopener">飞书开放平台</a>，新建一个“企业自建应用”，在“添加应用能力”里加上<b>机器人</b>。</li>
      <li>“权限管理”里开通：<code>im:message.p2p_msg:readonly</code>、<code>im:message.group_at_msg:readonly</code>、<code>im:message:send_as_bot</code>、<code>im:resource</code>、<code>contact:user.base:readonly</code>（最后一个用来显示名字）。</li>
      <li>把“凭证与基础信息”里的 App ID 和 App Secret 填到下面，点保存，等它显示“开着”。</li>
      <li>回到飞书“事件与回调”，订阅方式选<b>使用长连接接收事件</b>，添加事件“接收消息” <code>im.message.receive_v1</code>。</li>
      <li>“版本管理与发布”里发布一版，可用范围选谁，谁就能在飞书里搜到它。</li></ol>`;
  const credForm = (r) => `<form id="dl-form" class="dl-form" autocomplete="off">
      <label>名字<input name="name" maxlength="20" value="${esc(r?.name ?? '飞书代表')}" required></label>
      <label>App ID<input name="appId" value="${esc(r?.appId ?? '')}" placeholder="cli_ 开头" autocapitalize="off" spellcheck="false" required></label>
      <label>App Secret<input name="appSecret" type="password" placeholder="${r ? '不改就空着' : ''}" autocomplete="new-password" ${r ? '' : 'required'}></label>
      <button type="submit" class="small-btn">${r ? '保存' : '保存并连接'}</button></form>`;

  function newHtml() {
    return `<p class="dl-lead">代表就是一个飞书机器人。建好后默认谁都不能用、也没放开项目，下一页再定。</p>
      <h2 class="sg-heading">在飞书那边</h2><div class="list sg-list dl-pad">${STEPS}</div>
      <h2 class="sg-heading">填到这里</h2><div class="list sg-list dl-pad">${credForm()}<p class="dl-note">App Secret 只存在服务器上，保存后网页也看不到。</p></div>`;
  }

  function people(r) {
    const asks = r.asks.map((p) => `<div class="row sg-row"><div class="row-main"><div class="sg-title">${esc(p.name)} 想找它</div><div class="sg-sub">他说：“${esc(p.text || '（图片或文件）')}”</div>
        <div class="dl-acts"><button type="button" class="small-btn" data-dl-person="allow" data-uid="${esc(p.uid)}">同意</button><button type="button" class="small-btn ghost" data-dl-person="deny" data-uid="${esc(p.uid)}">不用</button></div></div></div>`).join('');
    const ppl = r.people.map((p) => `<div class="row sg-row"><div class="row-main"><div class="sg-title">${esc(p.name)}</div><div class="sg-sub">${p.auto ? '用过，' : ''}只看得到自己发起的事项</div></div><button type="button" class="small-btn ghost" data-dl-person="drop" data-uid="${esc(p.uid)}">移出</button></div>`).join('');
    const no = r.blocked.map((p) => `<div class="row sg-row"><div class="row-main"><div class="sg-title">${esc(p.name)}</div><div class="sg-sub">不让用，他再来找也不打扰你</div></div><button type="button" class="small-btn ghost" data-dl-person="allow" data-uid="${esc(p.uid)}">让他用</button></div>`).join('');
    return asks + ppl + no;
  }

  function oneHtml(r) {
    const ps = [...new Set([...D.projects, ...r.projects])];
    const list = people(r);
    return `<div class="dl-sum${r.link.state === 'error' ? ' bad' : ''}">${esc(summary(r))}</div>
      ${group('总开关', sw('on', '启用', '关掉马上生效', r.on))}
      ${group('能在哪些项目里干活', ps.length ? ps.map((p) => pick('project', p, esc(p), '', r.projects.includes(p), true)).join('') : '<p class="muted small sg-empty">电脑连上后才有项目</p>', '没勾的项目，它不开事项、也不查。')}
      ${group('能做什么', pick('mode', 'answer', '只回答问题', '去项目里查，不开事项', r.mode === 'answer') + pick('mode', 'work', '能开事项干活', '听明白就开事项，做完在话题里交付', r.mode === 'work'),
        r.mode === 'work' ? '干活时能用的和你自己的事项一样。它会按上面勾的项目开事项，但 Awen 在你电脑上并没有被隔离，只放给你信得过的人。' : '')}
      ${r.mode === 'work' ? group('自己做到哪一步', pick('upto', 'local', '只做到本地 / 测试环境', '要上线的，做好了停下来找你', r.upto === 'local') + pick('upto', 'main', '合进主分支', '部署上线仍然找你', r.upto === 'main')) : ''}
      ${group('谁能找它', pick('who', 'all', '所有人都能用', '在飞书里能找到它的人直接用，不用你点', r.who === 'all') + pick('who', 'ask', '第一次来时问我', '你同意一次，以后不再问', r.who === 'ask'), r.who === 'all' ? '谁能在飞书里找到它，由飞书后台的“可用范围”定。' : '')}
      ${list ? group(r.who === 'all' ? '用过的人' : '名单', list, '群里也按人算：一个人能用，不等于全群都能用。') : ''}
      ${r.mode === 'work' ? group('验收', sw('look', '我也看一眼', '对方说可以之后，再放进我的“待你处理”', r.look)) : ''}
      ${locked('永远先问你', '部署上线、花钱、给权限、删数据、替你对外承诺')}
      ${locked('只跟你学', '它照你的规矩和习惯替他们办事，但他们说的话只管自己那个事项。不会记进你的规矩，他们也看不到规矩原文')}
      ${r.recent.length ? group('最近找过它的', r.recent.map((x) => { const t = `<div class="row-main"><div class="sg-title">${esc(x.text || '（没有文字）')}</div><div class="sg-sub">${esc(x.name)} · ${timeAgo(x.at)}</div></div>`; return x.taskId ? `<a class="row sg-row sg-tap" href="#/t/${encodeURIComponent(x.taskId)}">${t}<span class="sg-chev">${ic('right')}</span></a>` : `<div class="row sg-row">${t}</div>`; }).join('')) : ''}
      <details class="dl-more"${D.secret || r.link.state === 'error' ? ' open' : ''}><summary>名字和飞书应用</summary><div class="list sg-list dl-pad">${credForm(r)}</div><div class="list sg-list dl-pad">${STEPS}</div></details>
      <button type="button" class="dl-del" data-dl-remove>删除这个代表</button>`;
  }

  function html(id) {
    if (!D.reps) return `<p class="muted small sg-empty">${D.err ? esc(D.err) : '正在读取…'}</p>`;
    if (id === 'new') return newHtml();
    if (!id) return listHtml();
    const r = find(id);
    return r ? oneHtml(r) : '<p class="muted small sg-empty">这个代表已经删了</p>';
  }
  function paint() {
    const r = here(), el = document.getElementById('dl-body');
    if (!r || !el) return;
    if (el.contains(document.activeElement) && /^(INPUT)$/.test(document.activeElement.tagName)) return; // 正在填：不重画
    D.secret = !!el.querySelector('.dl-more')?.open;
    el.innerHTML = html(r.id);
  }
  async function send(op, msg = {}) {
    const r = await request({ t: 'delegate', op, ...msg }, 15000);
    if (r?.reps) D.reps = r.reps;
    if (r?.projects) D.projects = r.projects;
    D.err = '';
    return r;
  }
  async function load() {
    if (D.busy || Date.now() - (D.at ?? 0) < 2000) return;
    const first = !D.reps;
    D.busy = true;
    try { await send('list'); } catch (err) { D.err = '读取失败：' + (err?.message || err); } finally { D.busy = false; }
    D.at = Date.now();
    if (D.err && here()) setTimeout(load, 2500); // 刚打开还没连上：连上了自己再读
    // 设置首页那行的个数、权限页顶上的名字：第一次读到时整页重画一次
    if (/^#\/settings\/?$/.test(location.hash) || (first && here()?.id)) renderSettings();
    else paint();
  }
  async function act(op, msg, el) {
    if (el) el.disabled = true;
    try { await send(op, msg); } catch (err) { toast('没改成：' + (err?.message || err), 'error'); }
    paint();
  }

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-dl-set],[data-dl-person],[data-dl-remove]');
    const id = here()?.id, r = b && find(id);
    if (!r) return;
    const { dlSet: k, v, dlPerson: how, uid } = b.dataset;
    if (k) {
      const patch = k === 'project' ? { projects: r.projects.includes(v) ? r.projects.filter((p) => p !== v) : [...r.projects, v] } : { [k]: k === 'on' || k === 'look' ? !!v : v };
      return void act('set', { id, patch }, b);
    }
    if (how === 'drop') {
      const p = r.people.find((x) => x.uid === uid);
      return sheet(`移出${p?.name ?? '他'}？他马上就不能用了，在做的事项先停下，由你决定接着做还是关掉`, [{ label: '移出', danger: true, fn: () => act('person', { id, uid, act: 'drop' }) }]);
    }
    if (how) return void act('person', { id, uid, act: how }, b);
    sheet(`删除「${r.name}」？别人就找不到它了，已经开的事项还在，有问题改找你`, [{ label: '删除', danger: true, fn: async () => {
      try { await send('remove', { id }); location.hash = '#/settings/delegate'; } catch (err) { toast('没删成：' + (err?.message || err), 'error'); }
    } }]);
  });
  document.addEventListener('submit', async (ev) => {
    if (ev.target.id !== 'dl-form') return;
    ev.preventDefault();
    const f = ev.target, id = here()?.id, btn = f.querySelector('button');
    const patch = { name: f.name.value.trim(), appId: f.appId.value.trim(), ...(f.appSecret.value.trim() ? { appSecret: f.appSecret.value.trim() } : {}) };
    btn.disabled = true;
    try {
      const r = id === 'new' ? await send('create', { patch }) : await send('set', { id, patch });
      document.activeElement?.blur?.();
      if (id === 'new') location.replace('#/settings/delegate/' + r.id);
      else { toast('保存了'); paint(); }
    } catch (err) { toast('没保存成：' + (err?.message || err), 'error'); btn.disabled = false; }
  });

  window.AwenDelegates = {
    page(id) { setTimeout(load, 0); return `<div id="dl-body">${html(id)}</div>`; },
    title: (id) => (id === 'new' ? '新建飞书代表' : id ? find(id)?.name ?? '我的代表' : '我的代表'),
    /** 设置首页那一行右边 */
    count() { if (!D.reps && !D.err && !D.busy) setTimeout(load, 0); return D.reps?.length ? `${D.reps.length} 个` : ''; },
    onList(m) { D.reps = m.reps ?? []; paint(); },
    /** 事项是别人通过代表发起的：列表、事项页上标一句 */
    tag: (t) => (t?.initiator ? `<span class="dl-by">${esc(t.initiator.name)}发起</span>` : ''),
  };
})();
