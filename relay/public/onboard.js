// 新用户第一次用 Awen：开场 + 接电脑（12-22 用户定的方案 A，docs/proposals/awen-felt/）。
// 不再弹“先定两件事”（模型默认就是聪明的那个，设置里能改）。新账号（needsSetup）打开网页时调 POST /api/me/firstrun，
// relay 在 Awen 聊天里发开场（relay/src/firstrun.ts），不问问题。这里只画 relay 发的消息上带的东西：
//   - firstRun.rule：一条琥珀色的“记下了（通用）：……”，点了去「设置 › 我的规矩」
//   - firstRun.models：一张“接一家模型”卡（电脑接上了但还没接模型，onboard-models.js）
//   - firstRun.pair：一张“把电脑接进来”卡片：下载 → 电脑上登录、点“接上这台电脑”；或者用 6 位数填这儿、确认（用现有的配对接口 /api/pair/info、/api/pair/confirm）
// app.js 在登录 / 注册成功时调 AwenOnboard.check(account)，supMsgHtml 里调 AwenOnboard.html(ev)。用 app.js 的全局（S、api、esc、toast、copyText）。
(() => {
  const FR = { code: '', info: null, busy: false, err: '', machines: -1, help: false };

  const os = () => {
    const ua = navigator.userAgent;
    return /Windows/.test(ua) ? 'win' : /Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad|Mobile/.test(ua) ? 'mac' : '';
  };
  const machines = () => (typeof S !== 'undefined' && Array.isArray(S.machines) ? S.machines : []);

  function ruleHtml(rule) {
    return `<a class="fr-rule" href="#/settings/memory"><span class="fr-rule-ic" aria-hidden="true">✎</span><span class="fr-rule-t">记下了（通用）：<b>${esc(rule)}</b></span><span class="fr-rule-go">看看 ›</span></a>`;
  }

  function pairInner() {
    const ms = machines();
    if (ms.length) {
      const m = ms.find((x) => x.online) ?? ms[0];
      return `<div class="fr-pair-ok"><b>✓ ${esc(m.name)} 接上了</b><span class="muted small">以后在「设置 → 电脑」里能看、能加别的电脑。</span></div>`;
    }
    // 就在 Awen 电脑端里看：不用下载、不用填数，点一下接上（pairhere.js）
    const here = window.AwenPairHere?.html();
    if (here) return `<b class="fr-pair-t">把电脑接进来</b>${here}<p class="muted small">要接的是另一台电脑？到 <a class="link" href="#/settings/add">设置 → 电脑 → 添加电脑</a>。</p>`;
    const o = os();
    const i = FR.info;
    const form = i
      ? `<div class="fr-found"><span>找到了：<b>${esc(i.machineName || i.hostname)}</b><span class="muted small">${esc(i.os || '')}${i.ip ? ` · ${esc(i.ip)}` : ''}</span></span>
          <span class="fr-acts"><button type="button" class="small-btn" data-fr="confirm"${FR.busy ? ' disabled' : ''}>${FR.busy ? '正在接…' : '是我的，接上'}</button><button type="button" class="small-btn ghost" data-fr="reject">不是我的</button></span></div>`
      : `<form class="fr-code" data-fr-form><input class="fr-pin" inputmode="numeric" pattern="[0-9 ]*" maxlength="7" placeholder="6 位数字" value="${esc(FR.code)}" autocomplete="one-time-code" aria-label="电脑上显示的 6 位数">
          <button type="submit" class="small-btn"${FR.busy ? ' disabled' : ''}>${FR.busy ? '查找中…' : '接上'}</button></form>`;
    return `<b class="fr-pair-t">把电脑接进来</b>
      <ol class="fr-steps">
        <li>在电脑上装 Awen：<a class="link" href="/download/mac" download data-fr="dl">Mac 版</a> · <a class="link" href="/download/win" download data-fr="dl">Windows 版</a>${o ? '' : ` <button type="button" class="link-btn" data-fr="copy-dl">复制下载链接</button>（在手机上看就发到电脑上）`}</li>
        <li>打开它，登录这个账号，点「接上这台电脑」就好了</li>
      </ol>
      <p class="muted small">不想在电脑上输密码？在电脑的登录页点「用 6 位数接这台电脑」，把数填到这儿（用手机相机扫那边的二维码也行）：</p>
      ${form}${FR.err ? `<p class="err-text small" role="alert">${esc(FR.err)}</p>` : ''}
      <details class="fr-help" data-fr-help${FR.help ? ' open' : ''}><summary>没看到 6 位数，或者提示过期？</summary>${window.AwenPairHelp ?? ''}</details>
      <p class="muted small">活都在你自己电脑上跑，代码不出你的电脑。装的时候被系统拦了，到 <a class="link" href="#/settings/add">设置 → 电脑 → 添加电脑</a> 看图解。</p>`;
  }

  function html(ev) {
    const f = ev.firstRun;
    if (!f) return '';
    return `${f.rule ? ruleHtml(f.rule) : ''}${f.pair ? `<div class="fr-pair${machines().length ? ' ok' : ''}" data-fr-pair>${pairInner()}</div>` : ''}${f.models && window.AwenOnboardModels ? window.AwenOnboardModels.html() : ''}`;
  }

  function repaint() {
    FR.machines = machines().length;
    document.querySelectorAll('[data-fr-pair]').forEach((el) => {
      const typing = el.querySelector('.fr-pin');
      if (typing && document.activeElement === typing) FR.code = typing.value;
      el.classList.toggle('ok', FR.machines > 0);
      el.innerHTML = pairInner();
    });
  }
  // 电脑接上了（state 里多了电脑）：卡片换成“接上了”
  setInterval(() => { if (document.querySelector('[data-fr-pair]') && machines().length !== FR.machines) repaint(); }, 1500);

  window.addEventListener('awen-pair-here', repaint);

  async function lookup(code) {
    const c = String(code || '').replace(/\D/g, '');
    FR.code = c;
    if (c.length !== 6) { FR.err = '电脑上显示的是 6 位数字'; return repaint(); }
    FR.busy = true; FR.err = ''; repaint();
    try { FR.info = await api(`/api/pair/info?code=${c}`); } catch (err) { FR.info = null; FR.err = err.message; }
    FR.busy = false; repaint();
  }

  document.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-fr-form]');
    if (!f) return;
    e.preventDefault();
    void lookup(f.querySelector('.fr-pin')?.value);
  });
  // 重画卡片时，展开着的说明别收回去（toggle 不冒泡，用捕获）
  document.addEventListener('toggle', (e) => { if (e.target.matches?.('[data-fr-help]')) FR.help = e.target.open; }, true);
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-fr]');
    if (!t) return;
    const act = t.dataset.fr;
    if (act === 'dl') return toast('开始下载（约 100 MB），装好打开，登录后点「接上这台电脑」');
    e.preventDefault();
    if (act === 'copy-dl') return copyText(`${location.origin}/download/mac`);
    if (act === 'confirm') {
      FR.busy = true; repaint();
      try {
        const r = await api('/api/pair/confirm', { code: FR.code, machineName: FR.info?.machineName || FR.info?.hostname || '' });
        toast(`接上「${r.machineName}」了，电脑上马上会显示已连接`);
        Object.assign(FR, { code: '', info: null, err: '' });
      } catch (err) { FR.err = err.message; }
      FR.busy = false;
      return repaint();
    }
    if (act === 'reject') {
      try { await api('/api/pair/reject', { code: FR.code }); } catch {}
      Object.assign(FR, { code: '', info: null, err: '' });
      toast('已作废这个数，电脑上会重新出一个');
      return repaint();
    }
  });

  /** 登录 / 注册成功时、刷新页面时：新账号就让 relay 发报到消息（发过的不会再发） */
  async function check(account) {
    try {
      const a = account && 'needsSetup' in account ? account : (await window.Awen.api('/api/me')).account;
      if (a?.needsSetup) await window.Awen.api('/api/me/firstrun', {});
    } catch {
      /* 没登录、断网：下次再查 */
    }
  }

  window.AwenOnboard = { check, html };
  if (window.Awen?.signedIn() && !window.Awen.embed) void check(); // 右侧分栏里那份不发（外面那份会发）
})();
