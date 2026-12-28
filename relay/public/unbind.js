'use strict';

// ============ 断开一台电脑（「设置 → 电脑 → 某台电脑」最下面，手机、网页、电脑端一样） ============
// 断开后这台电脑不在这个账号里了，能接到别的账号：电脑在线、是新版的，服务器给一个 6 位数，在新账号的「添加电脑」里填就行。
// 接口见 relay/src/unbind.ts。用 app.js / settings.js 的全局（api、sheet、toast、go、esc、setActRow、setGroup）。
window.AwenUnbind = (() => {
  const running = (id) => [...S.sessions.values()].filter((s) => s.state === 'running' && s.projectId?.startsWith(id + '/')).length;

  const row = (x) => setGroup('', setActRow('<span class="sg-danger">断开这台电脑</span>', '断开后可以接到别的账号', '', 'machine-unbind', `data-machine="${esc(x.id)}" data-name="${esc(x.name)}"`));

  function done(r) {
    const d = document.createElement('dialog');
    d.className = 'sheet';
    d.setAttribute('aria-label', '已断开');
    const till = r.expiresAt ? new Date(r.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    d.innerHTML = `<div class="sheet-in"><div class="ub-done">
      <b>「${esc(r.name)}」已断开</b>
      ${r.code
    ? `<p>要接到别的账号：登录那个账号，在「设置 → 电脑 → 添加电脑」里填</p><div class="ub-code">${esc(r.code.slice(0, 3))} ${esc(r.code.slice(3))}</div><p class="muted small">${esc(till)} 前有效。过期了就在那台电脑上打开 Awen，登录后点「接上这台电脑」。</p>`
    : '<p>要接到别的账号：在那台电脑上打开 Awen，登录那个账号，点「接上这台电脑」。</p>'}
      </div><button type="button" class="sheet-item cancel">知道了</button></div>`;
    d.querySelector('.cancel').onclick = () => d.close();
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  }

  function ask(el) {
    const { machine: id, name } = el.dataset;
    const n = running(id);
    sheet(`断开「${name}」？`, [{
      label: '断开', danger: true,
      sub: `这个账号不能再用它干活。${n ? `正在干的 ${n} 件事会停下，` : ''}没做完的事项先暂停，聊天记录和项目文件都在。`,
      fn: async () => {
        el.disabled = true;
        try {
          const r = await api('/api/machines/disconnect', { machineId: id });
          await loadSettings();
          if (route().id === id) go('#/settings/pcs');
          done(r);
        } catch (err) {
          el.disabled = false;
          toast(err.message, 'err');
        }
      },
    }]);
  }

  return { row, ask };
})();
