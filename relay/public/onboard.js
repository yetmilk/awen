// 新账号第一次使用的配置：一页两项（秘书模型、合并和部署要不要先问），点“开始使用”就保存（POST /api/me/setup）。
// 只有服务器标了 needsSetup 的账号（凭邀请新注册、还没配置过）才弹；老账号不弹、设置不变。服务器那边见 relay/src/onboard.ts。
// app.js 在登录 / 注册成功时调 AwenOnboard.check(account)；刷新页面时这里自己查一次 /api/me。
(() => {
  const QS = [
    {
      k: 'model',
      title: '秘书用哪个模型',
      opts: [
        { v: 'smart', name: '聪明', tag: '推荐', desc: '听得懂长需求、安排事项更靠谱。每次和秘书说话都更耗额度。' },
        { v: 'save', name: '省额度', desc: '日常聊天、查进度够用，额度用得慢；复杂需求偶尔要多说一句。' },
      ],
    },
    {
      k: 'ship',
      title: '合并、上线前要不要先问你',
      opts: [
        { v: 'ask', name: '先问我', tag: '推荐', desc: '改好后先给你看结果，你点“同意”才合并、推送、部署。稳妥，但要你回一下。' },
        { v: 'auto', name: '做完直接上', desc: '测试通过就自动合并、推送、部署，结果告诉你。快，但没有你把关。冲突、要强推这类危险情况仍会停下问你。' },
      ],
    },
  ];
  const DEF = { model: 'smart', ship: 'ask' };
  let el = null;
  let choice = { ...DEF };
  let saving = false;

  const html = () =>
    `<div class="ob-page"><div class="ob-top"><h1>先定两件事</h1><p>都给了推荐的选法，直接点“开始使用”就行。以后在设置里随时能改。</p></div>` +
    QS.map(
      (q) =>
        `<div class="ob-card"><h2>${q.title}</h2><div class="ob-opts">` +
        q.opts
          .map(
            (o) =>
              `<button type="button" class="ob-opt${choice[q.k] === o.v ? ' on' : ''}" data-ob-k="${q.k}" data-ob-v="${o.v}" aria-pressed="${choice[q.k] === o.v}">` +
              `<span class="ob-dot"></span><span class="ob-txt"><b>${o.name}</b>${o.tag ? `<span class="ob-tag">${o.tag}</span>` : ''}<small>${o.desc}</small></span></button>`,
          )
          .join('') +
        `</div></div>`,
    ).join('') +
    `<div class="ob-foot"><p class="ob-err" id="ob-err"></p><button type="button" class="ob-go" id="ob-go"${saving ? ' disabled' : ''}>${saving ? '正在保存…' : '开始使用'}</button>` +
    `<div class="ob-hint">以后在「设置 → AI 助手 → 模型和工作方式」里能改</div></div></div>`;

  function paint() {
    if (!el) return;
    const y = el.scrollTop;
    el.innerHTML = html();
    el.scrollTop = y;
  }

  async function save() {
    if (saving) return;
    saving = true;
    paint();
    try {
      await window.Awen.api('/api/me/setup', { model: choice.model, ship: choice.ship });
      hide();
      window.Awen.toast?.('设好了，以后在设置里随时能改');
    } catch (err) {
      saving = false;
      paint();
      const e = el?.querySelector('#ob-err');
      if (e) e.textContent = `没保存上：${err?.message ?? err}，再点一次试试`;
    }
  }

  function show() {
    if (el) return;
    choice = { ...DEF };
    saving = false;
    el = document.createElement('div');
    el.className = 'ob-mask';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '第一次使用的配置');
    el.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-ob-k]');
      if (opt) {
        choice[opt.dataset.obK] = opt.dataset.obV;
        paint();
        return;
      }
      if (e.target.closest('#ob-go')) void save();
    });
    document.body.appendChild(el);
    paint();
  }

  function hide() {
    el?.remove();
    el = null;
  }

  /** 登录 / 注册成功时：账号带 needsSetup 就弹；没带账号信息就问服务器 */
  async function check(account) {
    try {
      const a = account && 'needsSetup' in account ? account : (await window.Awen.api('/api/me')).account;
      if (a?.needsSetup) show();
      else hide();
    } catch {
      /* 没登录、断网：下次再查 */
    }
  }

  window.AwenOnboard = { check, show, hide };
  if (window.Awen?.signedIn() && !window.Awen.embed) void check(); // 右侧分栏里那份不弹（外面那份会弹）
})();
