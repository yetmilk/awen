'use strict';

// ============ 原生外壳接入（安卓 App / 桌面版） ============
// 只依赖 app.js 暴露的 window.Awen 和事件 errand-state / errand-logout，普通浏览器里只多出设置页的“App 推送设备”列表。
// 安卓 App 约定见 android-app/README.md，桌面版见 desktop-app/README.md。

(() => {
  const E = window.Awen;
  if (!E || E.embed) return; // 右侧分栏里的那份（panel.js）：推送、安卓接入都由外面那份做
  // iPhone App（ios-app）注入的 window.ErrandIOS 和安卓的方法名一样（推送、清通知、存图），推送走苹果 APNs，见 ios-app/README.md
  const IOS = () => (window.ErrandIOS?.isApp ? window.ErrandIOS : null);
  const A = () => (window.ErrandAndroid?.isApp ? window.ErrandAndroid : IOS());
  const IN_ANDROID = () => !!window.ErrandAndroid?.isApp || /ErrandAndroid\//.test(navigator.userAgent);
  /** iPhone / iPad（App 里或 Safari 里） */
  const ON_IPHONE = () => !!IOS() || (/iPhone|iPad|iPod/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent));
  const D = () => (window.errandDesktop?.isDesktopApp ? window.errandDesktop : null);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
  };
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  /** 本机 App 在 relay 上的设备记录 id（退出登录时吊销） */
  const DEVICE_KEY = 'rc_app_device';
  /** 你在这台手机上开着 App 推送（亲手关掉 / 退出登录才清）：推送断了时据此自动恢复 */
  const WANT_KEY = 'rc_app_push_on';

  // ---------------- 安卓：App 推送 ----------------

  /** auto：推送断了，App 自己恢复（不是你点的）；你亲手移除过这台设备时服务器不让恢复 */
  async function enableAppPush(auto) {
    const app = A();
    if (!app) return;
    const dev = await app.registerPush(); // Android 13+ 可能弹通知权限框；第一次成功后 App 自己会打开一次推送引导
    const { id, token } = await E.api('/api/push/devices', {
      deviceId: dev.deviceId,
      platform: dev.platform,
      model: [dev.brand, dev.model].filter(Boolean).join(' '),
      appVersion: dev.appVersion,
      ...(auto === true ? { auto: true } : {}),
      ...(dev.apnsToken ? { apnsToken: dev.apnsToken, apnsEnv: dev.apnsEnv } : {}), // iPhone：苹果推送令牌
    });
    await app.setPushToken(token);
    store.set(DEVICE_KEY, id);
    store.set(WANT_KEY, '1');
    // 推送设置引导：registerPush 第一次成功时 App 会自己打开一次，这里不重复打开（设置页另有“推送设置引导”按钮）
    return dev;
  }

  // iPhone：苹果给的推送令牌变了（换机恢复、系统重装后），登录后悄悄重新登记一次，不然推送会断而界面还显示“已连接”
  let iosTokenChecked = false;
  window.addEventListener('errand-state', async () => {
    if (iosTokenChecked || !IOS() || !E.signedIn()) return;
    iosTokenChecked = true;
    try {
      const st = await IOS().getPushStatus();
      if (st?.hasToken && st.tokenChanged) await enableAppPush();
    } catch {}
  });

  // 只有你亲手点“退出登录”才关掉这台手机的推送；登录过期、别处退出这类自动退出不动推送
  // （以前一并吊销，App 推送就悄悄断了：12-20 小米手机收不到通知、常驻通知也没了）
  window.addEventListener('errand-logout', async (e) => {
    iosTokenChecked = false;
    healAt = 0;
    const app = A();
    if (!app || !e.detail?.manual) return;
    const id = store.get(DEVICE_KEY);
    store.set(DEVICE_KEY, null);
    store.set(WANT_KEY, null);
    if (id && e.detail?.token)
      fetch('/api/push/devices/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${e.detail.token}` },
        body: JSON.stringify({ id, why: 'logout' }),
      }).catch(() => {});
    app.clearPushToken().catch(() => {});
  });

  // ---------------- App 推送断了就自动恢复 ----------------
  // 推送令牌被服务器拒过（App 记了 authFailed，常驻通知没了）、服务器上没了这台设备、或者你开着推送但令牌丢了：
  // 登录状态下悄悄重新登记一次（不弹权限框：通知权限没给就不动）。你亲手移除过的设备服务器回 409，不恢复。
  let healAt = 0;
  async function healAppPush() {
    const app = A();
    if (!app || !E.signedIn() || Date.now() - healAt < 10 * 60_000) return;
    healAt = Date.now();
    try {
      const st = await app.getPushStatus();
      if (!st || st.notificationsAllowed === false) return;
      let why = '';
      if (st.authFailed) why = '令牌被拒';
      else if (!st.hasToken) why = store.get(WANT_KEY) === '1' ? '令牌丢了' : '';
      else {
        const id = store.get(DEVICE_KEY);
        const list = (await E.api('/api/push/devices')).devices || [];
        if (!id || !list.some((d) => d.id === id)) why = '服务器上没有这台设备';
      }
      if (!why) return;
      await enableAppPush(true);
      E.toast('App 推送刚才断了，已经自动恢复');
      if (settingsData.devices) loadDevices();
    } catch {
      // 409（你亲手关掉的）、没网：下次再看
    }
  }
  window.addEventListener('errand-state', () => void healAppPush());
  window.addEventListener('errand-android-ready', () => void healAppPush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void healAppPush();
  });

  // ---------------- 安卓：清掉通知栏里已经处理过 / 正在看的推送 ----------------
  // 服务器在事情处理完后会让 App 清掉（PushService 的 clear 帧）；这里是 App 在前台时的补充：
  // 打开了哪个事项 / 工人，它的推送就清掉；已经不等你的（pushHandled，见 app.js）也清掉（比如服务器那条清除没送到）。
  // 只有新版 App（features 里有 notifications）支持
  const canClearNotif = () => {
    const a = A();
    return !!(a && typeof a.cancelNotifications === 'function' && Array.isArray(a.features) && a.features.includes('notifications'));
  };
  /** 正在看的页面对应的推送 tag */
  function viewingTags() {
    if (document.visibilityState !== 'visible') return [];
    const r = E.route();
    if (r.name === 'task' && r.id) return [`t:${r.id}`];
    if (r.name === 'session' && r.id) return [`s:${r.id}`];
    if (r.name === 'sup') return null; // 秘书聊天：要你确认的（sup-confirm:*）都清
    return [];
  }
  let clearNotifTimer = null;
  function clearAppNotifSoon() {
    if (clearNotifTimer || !canClearNotif() || !E.signedIn()) return;
    clearNotifTimer = setTimeout(async () => {
      clearNotifTimer = null;
      try {
        const { tags } = (await A().getNotificationTags()) ?? {};
        if (!tags?.length) return;
        const viewing = viewingTags();
        const handled = (t) => !!E.pushHandled?.(t);
        const drop = tags.filter((t) => (viewing === null ? t.startsWith('sup-confirm:') : viewing.includes(t)) || handled(t));
        if (drop.length) await A().cancelNotifications(drop);
      } catch {}
    }, 600);
  }
  window.addEventListener('errand-state', clearAppNotifSoon);
  window.addEventListener('hashchange', clearAppNotifSoon);
  window.addEventListener('errand-android-ready', clearAppNotifSoon);
  document.addEventListener('visibilitychange', clearAppNotifSoon);

  // ---------------- 设置页：推送设备列表 + App 推送 ----------------

  const settingsData = { devices: null, status: null, error: '', loading: false, at: 0 };

  async function loadDevices() {
    if (settingsData.loading) return;
    settingsData.loading = true;
    settingsData.at = Date.now();
    try {
      settingsData.devices = (await E.api('/api/push/devices')).devices;
      settingsData.error = '';
    } catch (err) {
      settingsData.error = err.message;
    }
    try {
      settingsData.status = A() ? await A().getPushStatus() : null;
    } catch {
      settingsData.status = null;
    }
    settingsData.loading = false;
    fillSlots();
  }

  function timeAgo(ts) {
    if (!ts) return '';
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    return `${Math.floor(s / 86400)} 天前`;
  }

  function appStatusText(st) {
    if (!st) return '';
    if (st.authFailed) return '推送令牌已失效（改过密码或设备被移除），请重新开启';
    if (!st.hasToken) return '还没开启';
    const parts = [st.connected ? '已连接' : st.serviceRunning ? '正在连接…' : '服务未运行'];
    if (!st.notificationsAllowed) parts.push('通知被关闭');
    if (!st.batteryUnrestricted) parts.push('建议把省电策略设为“无限制”');
    return parts.join(' · ');
  }

  /** 通知页：App 推送开关和建议（App 里）、能收到推送的手机列表 */
  function pushSlotHtml() {
    const myId = store.get(DEVICE_KEY);
    const st = settingsData.status;
    const rows = (settingsData.devices ?? [])
      .map((d) => {
        const apnsLine = d.via === 'apns' ? (d.problem ? esc(d.problem) : d.lastSeenAt ? `经苹果推送 · 上次送出 ${timeAgo(d.lastSeenAt)}` : '经苹果推送') : '';
        const sub = [`${esc(d.platform)}${d.appVersion ? ' ' + esc(d.appVersion) : ''}`, apnsLine || (d.online ? '在线' : d.lastSeenAt ? `上次连接 ${timeAgo(d.lastSeenAt)}` : '还没连上过'), d.queued ? `${d.queued} 条未送达` : '']
          .filter(Boolean)
          .join(' · ');
        return `<div class="row sg-row"><div class="row-main"><div class="sg-title"><span class="online-dot${d.online ? ' on' : ''}"></span>${esc(d.model || d.platform)}${d.id === myId && A() ? ' <span class="tag git">这台</span>' : ''}</div>
          <div class="sg-sub">${sub}</div></div>
          <span class="sg-right"><button class="small-btn ghost" data-native-action="revoke-device" data-id="${esc(d.id)}" data-name="${esc(d.model || d.platform)}">移除</button></span></div>`;
      })
      .join('');
    let app = '';
    if (A()) {
      const on = !!(st?.hasToken && !st.authFailed);
      const status = !st
        ? '检查中…'
        : st.authFailed
          ? '推送令牌已失效（改过密码或设备被移除），请重新打开'
          : !on
            ? '已关闭，有事不会通知你'
            : st.connected
              ? '已连接，有事等你时会通知到这台手机'
              : st.serviceRunning
                ? '正在连接…'
                : '推送服务没在运行，点“重新开启”';
      const tips = [];
      if (on && !st.notificationsAllowed) tips.push(IOS() ? 'iPhone “设置”里这个 App 的通知被关了，打开“允许通知”后才能收到。' : '系统设置里 Awen 的通知被关了，打开后才能收到。');
      if (on && st.notificationsAllowed && st.askAlert === false) tips.push('“等你处理”这一类的横幅或锁屏被关了，要你拍板的事只会悄悄进通知栏。');
      if (on && !st.batteryUnrestricted) tips.push('建议把 Awen 的省电设置改成“不限制”，否则锁屏久了可能收不到。');
      const fix = on && (!st.notificationsAllowed || !st.batteryUnrestricted || st.askAlert === false);
      app = `<div class="list sg-list"><div class="row sg-row"><div class="row-main"><div class="sg-title">App 推送</div><div class="sg-sub" id="app-push-status">${esc(status)}</div></div>
          <label class="sg-switch"><input type="checkbox" data-native-switch="app-push"${on ? ' checked' : ''} aria-label="App 推送"><i></i></label></div>
        ${on || st?.authFailed
          ? `<div class="sg-tip">${tips.map((t) => `<p class="small">${t}</p>`).join('')}
            <div class="set-actions">${fix ? '<button class="small-btn" data-native-action="push-guide">消息提醒设置</button>' : '<button class="small-btn ghost" data-native-action="push-guide">消息提醒设置</button>'}
              <button class="small-btn ghost" data-action="test-push">发一条试试</button>
              ${st?.authFailed || (on && !st.connected) ? '<button class="small-btn ghost" data-native-action="enable-app-push">重新开启</button>' : ''}</div>
            <p id="push-status" class="muted small"></p></div>`
          : ''}</div>`;
    }
    const empty = A() ? '打开上面的“App 推送”就会出现在这里' : '在 Awen 手机 App（安卓 / iPhone）里打开“设置 → 通知 → App 推送”';
    return `${app}${setHeading('能收到通知的手机')}
      ${settingsData.error ? `<p class="err-text small">${esc(settingsData.error)}</p>` : ''}
      <div class="list sg-list">${rows || `<div class="row sg-row"><div class="row-main"><div class="sg-title">${settingsData.devices ? '还没有手机' : '加载中…'}</div>${settingsData.devices ? `<div class="sg-sub">${empty}</div>` : ''}</div></div>`}</div>
      <p class="hint">改密码或账号停用后，所有手机的推送令牌会失效，要在 App 里重新打开。</p>`;
  }

  /** 设置首页“通知”一行的摘要（App 里） */
  function pushSum() {
    const st = settingsData.status;
    if (!A()) return null;
    if (!st) return ['App 推送', ''];
    const on = st.hasToken && !st.authFailed;
    if (!on) return [st.authFailed ? 'App 推送失效了，要重新打开' : 'App 推送已关闭', '<span class="warn">已关闭</span>'];
    const n = (st.notificationsAllowed ? 0 : 1) + (st.batteryUnrestricted ? 0 : 1) + (st.askAlert === false ? 1 : 0);
    return [`App 推送${st.connected ? '已连接' : '正在连接'}${n ? ' · 有几项手机设置要改' : ''}`, n ? `<span class="warn">${n} 项建议</span>` : ''];
  }

  /** 设置页里 data-nslot 的占位：只在这些地方出现 App 推送、App 更新（别的页面一概不插） */
  function fillSlots() {
    const set = (name, html) => {
      for (const el of document.querySelectorAll(`[data-nslot="${name}"]`)) if (html != null && el.innerHTML !== html) el.innerHTML = html;
    };
    set('push', document.querySelector('[data-nslot="push"]') ? pushSlotHtml() : null);
    const sum = pushSum();
    if (sum) {
      set('pushsum', esc(sum[0]));
      set('pushwarn', sum[1]);
    }
    set('alert', alertHtml());
    set('appsum', appSumHtml());
    set('appver', appVerHtml());
  }
  function paintSettings(force = false) {
    if (!document.querySelector('[data-nslot]')) return;
    fillSlots();
    if (force || Date.now() - settingsData.at > 3000) if (document.querySelector('[data-nslot="push"], [data-nslot="pushsum"]')) loadDevices();
    if (document.querySelector('[data-nslot="alert"], [data-nslot="appver"], [data-nslot="appsum"]')) checkUpdate();
    if (document.querySelector('[data-nslot="appver"]')) loadIos();
  }
  window.addEventListener('errand-settings', () => paintSettings());
  // 页面变了（输入框、“+”按钮出现）：更新提示条的位置
  let placing = false;
  new MutationObserver(() => {
    if (placing) return;
    placing = true;
    queueMicrotask(() => {
      placing = false;
      placeBar?.();
    });
  }).observe(document.getElementById('view') ?? document.body, { childList: true, subtree: true });
  // 老 WebView 上 ErrandAndroid 在页面加载完才注入：补上 App 推送的开关和状态
  window.addEventListener('errand-android-ready', () => paintSettings(true));

  // App 推送开关：打开 = 开启推送；关掉 = 先确认，再把这台手机从推送设备里移除
  document.addEventListener('change', async (e) => {
    const el = e.target.closest?.('[data-native-switch="app-push"]');
    if (!el) return;
    if (el.checked) {
      el.disabled = true;
      try {
        await enableAppPush();
        E.toast('App 推送已打开');
      } catch (err) {
        el.checked = false;
        E.toast(err.message, 'err');
      } finally {
        el.disabled = false;
      }
      return loadDevices();
    }
    el.checked = true; // 确认了才真的关
    const off = async () => {
      try {
        const id = store.get(DEVICE_KEY);
        if (id) await E.api('/api/push/devices/revoke', { id, why: 'off' });
        store.set(DEVICE_KEY, null);
        store.set(WANT_KEY, null);
        await A()?.clearPushToken().catch(() => {});
        E.toast('App 推送已关闭，有事不会通知你');
      } catch (err) {
        E.toast(err.message, 'err');
      }
      loadDevices();
    };
    E.sheet('关掉 App 推送？', [{ label: '关掉', sub: '有事等你时，这台手机不会再收到通知。随时可以再打开。', danger: true, fn: off }]);
  });

  // 只管推送这几个按钮：别的 data-native-action（App 更新那块）有自己的处理；不能对所有元素 preventDefault，
  // 以前就是这样把“用浏览器下载 / 下载安卓安装包”这些真链接的跳转拦掉了，点了没反应
  const PUSH_ACTIONS = new Set(['enable-app-push', 'push-guide', 'revoke-device']);
  document.addEventListener('click', async (e) => {
    const el = e.target.closest?.('[data-native-action]');
    if (!el || !PUSH_ACTIONS.has(el.dataset.nativeAction)) return;
    e.preventDefault();
    const action = el.dataset.nativeAction;
    try {
      if (action === 'enable-app-push') {
        el.disabled = true;
        await enableAppPush();
        E.toast('App 推送已开启');
      } else if (action === 'push-guide') await A()?.openPushGuide();
      else if (action === 'revoke-device') {
        const id = el.dataset.id;
        E.sheet(`不再给「${el.dataset.name}」发通知？`, [{ label: '移除', sub: '这台手机将不再收到推送，要在 App 里重新打开。', danger: true, fn: async () => {
          try {
            await E.api('/api/push/devices/revoke', { id });
            if (id === store.get(DEVICE_KEY)) {
              store.set(DEVICE_KEY, null);
              store.set(WANT_KEY, null);
              await A()?.clearPushToken().catch(() => {});
            }
            E.toast('已移除');
          } catch (err) {
            E.toast(err.message, 'err');
          }
          loadDevices();
        } }]);
        return;
      }
    } catch (err) {
      E.toast(err.message, 'err');
    } finally {
      el.disabled = false;
    }
    loadDevices();
  });

  // App 回到前台时刷新推送状态（从引导页 / 系统设置回来）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && document.querySelector('[data-nslot="push"], [data-nslot="pushsum"]')) loadDevices();
  });

  // ---------------- 安卓：App 内更新 ----------------
  // 服务器上有比本机 App 新的安装包（部署时带上去的，见 android-app/README.md“发布新版”）时：
  // - 新版 App（ErrandAndroid.features 里有 update）：屏幕下方一条“有新版本 · 更新”，点了原生层下载、校验、调起系统安装框；设置页也有同样的入口。
  // - 旧版 App（1.0，没有 installUpdate）：App 自己装不了，提示条和设置页给“用浏览器下载”：链接故意写 http://，
  //   App（Capacitor）把协议不同的链接交给系统浏览器，服务器 Caddy 再 308 跳到 https://（deploy/Caddyfile），浏览器下载固定地址 /apk。
  //   装好新版以后就走上面的 App 内更新。
  // - 普通浏览器：设置页有“下载安卓安装包”（固定地址 /apk，第一次装 / 传到手机用），不出提示条。
  const canUpdate = () => {
    const a = A();
    return !!(a && typeof a.installUpdate === 'function' && Array.isArray(a.features) && a.features.includes('update'));
  };
  const SKIP_KEY = 'rc_update_skip';
  const upd = { release: null, at: 0, loading: false, busy: false, msg: '', state: '', pct: -1 };
  const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  /** 本机 App 的 versionCode：旧版 App（1.0）没写，就是 1 */
  const localVc = () => Number(A()?.versionCode || 1);
  /** 服务器上的安装包比本机 App 新（App 里才有意义） */
  const hasNewer = () => !!(upd.release?.available && IN_ANDROID() && upd.release.versionCode > localVc());
  /** 本机 App 的版本名：新版 App 是 ErrandAndroid.version，旧版 App 可能只有 UA */
  const localVer = () => String(A()?.version || '').trim() || '旧版';
  /** 固定下载地址：https 给人复制；http 给 App 里点（交给系统浏览器，Caddy 再跳到 https） */
  const apkUrl = (scheme = location.protocol.replace(':', '')) => `${scheme}://${location.host}/apk`;
  const LEGACY_HINT = '下载完点开安装包，按提示允许“安装未知应用”，再点“更新”覆盖安装（登录不会丢）。装好以后，新版本在 App 里点一下就能更新。';

  async function checkUpdate(force = false) {
    if (!E.signedIn() || upd.loading) return;
    if (!force && Date.now() - upd.at < 30 * 60 * 1000) return;
    upd.loading = true;
    upd.at = Date.now();
    try {
      upd.release = await E.api('/api/app/android');
    } catch {
      upd.at = 0; // 下次再试
    }
    upd.loading = false;
    paintUpdate();
  }

  function barHtml() {
    const r = upd.release;
    const status = upd.msg
      ? `<span class="aub-msg">${esc(upd.msg)}</span>`
      : `<span class="aub-msg">手机 App 要更新：${esc(localVer())} → ${esc(r.versionName || String(r.versionCode))}</span>`;
    // 旧版 App：交给系统浏览器下载
    if (!canUpdate())
      return `${status}<a class="small-btn" href="${esc(apkUrl('http'))}" data-apk-link="browser">下载更新</a>${upd.msg ? '<button class="small-btn ghost" data-native-action="app-copy-link">复制地址</button>' : ''}<button class="small-btn ghost" data-native-action="app-update-later" aria-label="稍后">稍后</button>`;
    const btn = upd.busy
      ? ''
      : `<button class="small-btn" data-native-action="app-update">${upd.state === 'need-permission' ? '继续安装' : upd.state === 'error' ? '重试' : '更新'}</button>`;
    return `${status}${btn}<button class="small-btn ghost" data-native-action="app-update-later" aria-label="稍后">稍后</button>`;
  }

  /** “有新版本”提示条（只在新版 App 里、有更新、这个版本没点过“稍后”时）和设置页的版本卡片 */
  function paintUpdate() {
    let bar = document.getElementById('app-update-bar');
    const show = E.signedIn() && hasNewer() && (upd.busy || upd.msg || store.get(SKIP_KEY) !== String(upd.release.versionCode));
    if (!show) bar?.remove();
    else {
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'app-update-bar';
        bar.className = 'app-update-bar';
        bar.setAttribute('role', 'status');
        document.body.appendChild(bar);
      }
      bar.innerHTML = barHtml();
      placeBar();
    }
    fillSlots();
  }

  /** 提示条的位置：不挡住输入框和“+”按钮；设置页不出 */
  function placeBar() {
    const bar = document.getElementById('app-update-bar');
    if (!bar) return;
    // 设置页有“安卓 App”卡片，不用再出条
    bar.hidden = ['settings', 'prefs', 'memory'].includes(E.route().name);
    // 底下有输入框或右下角的“+”按钮时放在它们上面
    const vis = (x) => {
      const r = x.getBoundingClientRect(); // .fab 是 position: fixed，offsetParent 总是 null，按位置判断
      return r.height > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    };
    const below = [...document.querySelectorAll('footer.composer, .fab, #reload-bar')].filter(vis).map((x) => x.getBoundingClientRect().top);
    bar.style.bottom = below.length ? `${Math.max(12, window.innerHeight - Math.min(...below) + 8)}px` : '';
  }
  window.addEventListener('hashchange', () => setTimeout(placeBar, 400)); // 等页面切换动画
  window.addEventListener('resize', () => placeBar());
  // “Awen 有更新”条（app.js 的 #reload-bar）出现 / 消失时重新摆：两条叠在一起时上面那条会挡住下面的按钮
  new MutationObserver(() => document.getElementById('app-update-bar') && placeBar()).observe(document.body, { childList: true });

  /** 设置首页、版本页最上面：手机 App 要更新（只在 App 里、服务器上有更新的安装包时） */
  function alertHtml() {
    if (!hasNewer()) return '';
    const r = upd.release;
    const act = canUpdate()
      ? `<button class="small-btn" data-native-action="app-update"${upd.busy ? ' disabled' : ''}>${upd.state === 'need-permission' ? '继续安装' : upd.state === 'error' ? '重试' : '更新'}</button>`
      : `<a class="small-btn" href="${esc(apkUrl('http'))}" data-apk-link="browser">用浏览器下载</a><button class="small-btn ghost" data-native-action="app-copy-link">复制地址</button>`;
    return `<div class="sg-alert" id="native-app-update"><b>手机 App 要更新：${esc(localVer())} → ${esc(r.versionName)}</b>
      <small>这是 App 本身的更新，要重新装一次安装包（${mb(r.size)}）；和“网页刷新”不是一回事。登录不会丢。</small>
      <div class="set-actions">${act}</div>
      ${upd.msg ? `<p class="small">${esc(upd.msg)}</p>` : ''}
      ${canUpdate() ? '' : `<small>会打开手机浏览器下载；没反应就点“复制地址”（<code>${esc(apkUrl('https'))}</code>），粘贴到浏览器里打开。下载完点开安装包，允许“安装未知应用”，再点“更新”。</small>`}</div>`;
  }
  // ---------------- iPhone App（TestFlight） ----------------
  // App 本身的更新走 TestFlight（苹果不允许 App 自己装新版），这里只显示本机版本；浏览器里给 TestFlight 安装地址 /ios
  const iosInfo = { data: null, at: 0 };
  async function loadIos() {
    if (!E.signedIn() || Date.now() - iosInfo.at < 10 * 60 * 1000) return;
    iosInfo.at = Date.now();
    try {
      iosInfo.data = await E.api('/api/app/ios');
    } catch {
      iosInfo.at = 0;
    }
    fillSlots();
  }
  const iosUrl = () => `${location.origin}/ios`;
  function iosVerHtml() {
    const app = IOS();
    if (app)
      return `<h2>iPhone App</h2><div class="list sg-list"><div class="row sg-row" id="ios-ver-line"><div class="row-main"><div class="sg-title">这台 iPhone 上是 ${esc(app.version || '?')}（${esc(String(app.versionCode || ''))}）</div><div class="sg-sub">App 本身的新版本在 TestFlight 里更新：TestFlight 会提醒你，点“更新”就行</div></div></div></div>`;
    const i = iosInfo.data;
    if (!i || IN_ANDROID()) return '';
    return `<h2>iPhone</h2><div class="card set-card" id="ios-app-card"><p class="small">iPhone 不用下载 App：用 Safari 把 Awen“添加到主屏幕”，像 App 一样从桌面打开，也能收通知（iOS 16.4 及以上）。${i.testflightUrl ? '也可以用 TestFlight 装 App 版（说明页里有入口）。' : ''}</p>
      <div class="set-actions"><a class="small-btn" href="/ios" target="_blank" rel="noopener">iPhone 安装说明</a><button class="small-btn ghost" data-native-action="ios-copy-link">复制地址</button></div><p class="hint muted small">地址 <code>${esc(iosUrl())}</code>（不用登录，可以直接发到 iPhone 上用 Safari 打开）</p></div>`;
  }
  document.addEventListener('click', async (e) => {
    const el = e.target.closest?.('[data-native-action="ios-copy-link"]');
    if (!el) return;
    try {
      await navigator.clipboard.writeText(iosUrl());
      el.textContent = '已复制';
      E.toast(`已复制：${iosUrl()}`);
    } catch {
      E.toast(`复制不了，请手动记下：${iosUrl()}`, 'err');
    }
  });

  /** 设置首页“版本”一行摘要的前半句（App 里） */
  function appSumHtml() {
    if (IOS()) return `iPhone App ${esc(IOS().version || '')} · `;
    if (!IN_ANDROID()) return '';
    const r = upd.release;
    return `手机 App ${esc(localVer())}${hasNewer() ? '（可更新）' : r?.available ? '（最新）' : ''} · `;
  }
  /** 版本页：手机 App（App 里是本机版本；浏览器里是下载安卓安装包） */
  function appVerHtml() {
    if (IOS()) return iosVerHtml();
    const r = upd.release;
    if (IN_ANDROID()) {
      const right = hasNewer() ? `<span class="warn">可更新到 ${esc(r.versionName)}</span>` : r?.available ? '<span class="ok-text">最新</span>' : r ? '' : '<span class="muted">检查中…</span>';
      const sub = canUpdate()
        ? '以后有新版，在这里点一下就能更新'
        : hasNewer()
          ? '这个版本不能自己更新，要用浏览器下载装一次；装了新版以后，在这里点一下就能更新'
          : '';
      return `<h2>手机 App 更新</h2><div class="list sg-list"><div class="row sg-row" id="app-ver-line"><div class="row-main"><div class="sg-title">这台手机上是 ${esc(localVer())}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right ? `<span class="sg-right">${right}</span>` : ''}</div></div>`;
    }
    const ios = iosVerHtml();
    if (ON_IPHONE() || !r?.available) return ios; // iPhone 上不给安卓安装包
    return ios + `<h2>下载安卓安装包</h2><div class="card set-card" id="native-app-update"><p class="small">Awen 安卓 App ${esc(r.versionName)}（${mb(r.size)}）。</p>
        <div class="set-actions"><a class="small-btn" href="/apk" data-apk-link="download">下载安卓安装包</a>
          <button class="small-btn ghost" data-native-action="app-copy-link">复制下载地址</button></div>
        <p class="hint muted small">下载地址 <code>${esc(apkUrl('https'))}</code>（不用登录，可以直接发到手机上打开）。在手机浏览器里下载后点开安装；第一次安装要允许浏览器 / 文件管理“安装未知应用”。</p></div>`;
  }

  async function runUpdate() {
    if (!canUpdate() || upd.busy) return;
    upd.busy = true;
    upd.msg = '准备下载…';
    upd.state = '';
    paintUpdate();
    const poll = setInterval(async () => {
      try {
        const st = await A().getUpdateStatus();
        if (st.state === 'downloading' && st.total > 0) {
          upd.msg = `下载中 ${Math.min(99, Math.floor((st.received / st.total) * 100))}%`;
          paintUpdate();
        }
      } catch {}
    }, 500);
    try {
      const t = await E.api('/api/app/android/ticket', {});
      const r = await A().installUpdate({ url: t.url, sha256: t.sha256, size: t.size, versionCode: t.versionCode });
      upd.state = r?.state || '';
      upd.msg =
        upd.state === 'need-permission'
          ? '请在打开的设置里允许 Awen“安装未知应用”，返回后会自动继续安装'
          : upd.state === 'installing'
            ? '已打开安装界面，点“更新”完成安装'
            : upd.state === 'downloading'
              ? '正在下载…'
              : '';
    } catch (err) {
      upd.state = 'error';
      upd.msg = `更新失败：${err.message}`;
    } finally {
      clearInterval(poll);
      upd.busy = false;
      paintUpdate();
    }
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-native-action]');
    const action = el?.dataset.nativeAction;
    if (action === 'app-update') runUpdate();
    else if (action === 'app-copy-link') copyLink(el);
    else if (action === 'app-update-later') {
      if (upd.release) store.set(SKIP_KEY, String(upd.release.versionCode));
      upd.msg = upd.busy ? upd.msg : '';
      document.getElementById('app-update-bar')?.remove();
    }
  });
  // 下载链接（data-apk-link）是真正的 <a href>，跳转 / 下载交给浏览器和 App 自己，这里不拦也不用脚本打开。
  // 旧版 App 里点了以后，1.5 秒还没切到浏览器（页面仍在前台），就提示复制地址到浏览器里打开。
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-apk-link="browser"]');
    if (!a) return;
    setTimeout(() => {
      if (document.visibilityState !== 'visible') return; // 已经切到浏览器了
      upd.msg = `没打开浏览器？复制地址 ${apkUrl('https')}，粘贴到手机浏览器里打开`;
      paintUpdate();
    }, 1500);
  });
  async function copyLink(el) {
    const url = apkUrl('https');
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      const t = document.createElement('textarea');
      t.value = url;
      document.body.appendChild(t);
      t.select();
      try {
        ok = document.execCommand('copy');
      } catch {}
      t.remove();
    }
    E.toast(ok ? `已复制：${url}` : `复制不了，请手动记下：${url}`, ok ? undefined : 'err');
    if (ok && el) el.textContent = '已复制';
  }

  window.addEventListener('errand-state', () => (checkUpdate(), placeBar()));
  window.addEventListener('errand-android-ready', () => checkUpdate(true));
  window.addEventListener('errand-logout', () => {
    upd.release = null;
    upd.at = 0;
    paintUpdate();
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    // 从系统安装框 / 设置页回来：没装成功的话按钮还在，装成功了 App 会重启
    if (canUpdate() && upd.state && !upd.busy) {
      try {
        const st = await A().getUpdateStatus();
        if (st.state === 'need-permission' && st.installAllowed) upd.msg = '正在打开安装界面…';
        else if (st.state === 'installing') upd.msg = '没装上？再点一次“更新”';
        if (st.state === 'installing') upd.state = '';
      } catch {}
    }
    checkUpdate();
    paintUpdate();
  });

  // ---------------- 安卓：返回键 ----------------
  // App 原生返回键先调这个函数（MainActivity）：返回 true 表示网页已处理，否则 App 自己后退 / 退到后台。
  // 从通知直接打开会话时，会话页是历史里的第一页，这里改为回到上一级（首页），而不是退出 App。
  window.errandHandleBack = () => {
    // 图片查看器 / 文档阅读器开着：只关弹层，不离开会话
    if (window.awenImageViewer?.isOpen()) return window.awenImageViewer.close();
    if (window.AwenMdView?.isOpen()) return window.AwenMdView.closeModal();
    const dlg = document.querySelector('dialog[open]');
    if (dlg) {
      dlg.close();
      return true;
    }
    if (window.AwenDrawer?.isOpen()) {
      window.AwenDrawer.set(false); // 左栏抽屉开着：返回键先收起它
      return true;
    }
    if (!E.signedIn()) return false;
    if ((E.histN ? E.histN() : (history.state?.n ?? 0)) > 0) {
      history.back(); // 网页自己后退：不受 WebView“跳过无点击记录”的影响
      return true;
    }
    if (E.route().name === 'home' && !E.panelOpen?.()) return false;
    E.goBack();
    return true;
  };

  // ---------------- 安卓：系统分享 ----------------

  let lastShareId = null;
  let heldShare = null;
  let gotState = false; // 连上服务器、拿到项目列表之前先不处理分享
  const MAX_SHARE_BYTES = 1024 * 1024 * 1024;
  /** iPhone：文件要经原生桥按块转成 base64 再拼，太大会把 WebView 撑爆（白屏重载） */
  const MAX_IOS_SHARE_BYTES = 300 * 1024 * 1024;
  /** 只读 App 放在分享缓存目录里的文件（同源的 /_capacitor_file_/…/errand-share/…），别的地址一律不碰 */
  function shareFileUrl(u) {
    try {
      const url = new URL(u, location.href);
      return url.origin === location.origin && url.pathname.startsWith('/_capacitor_file_/') && url.pathname.includes('/errand-share/') && !url.pathname.includes('/../')
        ? url.href
        : null;
    } catch {
      return null;
    }
  }

  /** 读出分享来的文件（onlyMedia：只要图片和视频，放进输入框的老路用） */
  async function readShareFiles(d, onlyMedia) {
    const metas = (d.files ?? []).filter((f) => !onlyMedia || /^(image|video)\//.test(f.mime || ''));
    const files = [];
    for (const f of metas) {
      if (f.size > MAX_SHARE_BYTES) {
        E.toast(`文件太大，跳过：${f.name}`, 'err');
        continue;
      }
      if (f.ios && IOS()) {
        if (f.size > MAX_IOS_SHARE_BYTES) {
          E.toast(`文件太大（超过 300MB），跳过：${f.name}。可以在输入框点“+”直接选`, 'err');
          continue;
        }
        try {
          files.push(new File([await readIosShareFile(d.id, f)], f.name || 'shared', { type: f.mime || 'application/octet-stream' }));
        } catch (err) {
          E.toast(`读取分享的文件失败：${f.name}（${err.message}）`, 'err');
        }
        continue;
      }
      const src = shareFileUrl(f.url);
      if (!src) {
        E.toast(`忽略不是 App 分享缓存里的文件：${f.name}`, 'err');
        continue;
      }
      try {
        const blob = await (await fetch(src)).blob();
        files.push(new File([blob], f.name || 'shared', { type: f.mime || blob.type }));
      } catch (err) {
        E.toast(`读取分享的文件失败：${f.name}`, 'err');
      }
    }
    return { files, skipped: (d.files ?? []).length - metas.length };
  }

  /** 老路：放进输入框，你补一句再发（“改成发聊天”、收件箱用不了时） */
  async function shareToComposer(d, text, files) {
    // 会话页就加到这个会话，否则去新会话页
    if (!E.currentSessionId() && E.route().name !== 'new') {
      E.openNew();
      await new Promise((r) => setTimeout(r, 400)); // 等页面切换完
    }
    if (text) E.appendComposerText(text);
    const media = files.filter((f) => /^(image|video)\//.test(f.type || ''));
    if (media.length && !E.attachFilesToComposer(media)) E.toast('没有可以添加附件的输入框', 'err');
    if (files.length > media.length) E.toast(`输入框只能加图片和视频，跳过了 ${files.length - media.length} 个文件`);
  }

  // 12-21 收件箱（inbox.js）：分享来的文字、图片、视频、文件直接收进收件箱，Awen 攒一会儿一起看；不再停在输入框等你点发送
  async function takeShare(d) {
    if (!d || d.id === lastShareId) return;
    if (!E.signedIn() || !gotState) {
      heldShare = d; // 登录、连上之后再处理
      return;
    }
    lastShareId = d.id;
    heldShare = null;
    window.__errandShare = null;
    const text = [d.subject, d.text].filter(Boolean).join('\n').trim();
    const inbox = window.AwenInbox;
    const { files } = await readShareFiles(d, !inbox);
    if (IOS()) IOS().finishShare(d.id).catch(() => {}); // iPhone：分享的文件读完了，删掉共享目录里的副本
    if (!inbox) return shareToComposer(d, text, files);
    if (!text && !files.length) return;
    try {
      E.toast('正在收进收件箱…');
      const id = await inbox.drop({ text, via: 'share', source: d.from ? `系统分享 · ${d.from}` : '系统分享', files });
      E.toast('收进收件箱了 · Awen 攒一会儿一起看', '', {
        label: '撤回 / 改发聊天',
        fn: () => E.sheet('刚分享的这条', [
          { label: '撤回', fn: () => inbox.withdraw(id).then(() => E.toast('撤回了'), (err) => E.toast(err.message, 'err')) },
          { label: '改成发聊天（自己补一句再发）', fn: () => inbox.withdraw(id).then(() => shareToComposer(d, text, files), (err) => E.toast(err.message, 'err')) },
          { label: '打开收件箱', fn: () => E.go('#/inbox') },
        ]),
      });
    } catch (err) {
      E.toast(`没收进收件箱（${err.message}），先放进输入框`, 'err');
      await shareToComposer(d, text, files);
    }
  }

  /** iPhone App 分享来的文件：原生按块读（每块 2MB，base64），拼成 Blob */
  async function readIosShareFile(id, f) {
    const parts = [];
    const CHUNK = 2 * 1024 * 1024;
    for (let off = 0; ; ) {
      const r = await IOS().readShareFile({ id, index: f.index, offset: off, length: CHUNK });
      const bin = atob(r.data || '');
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      parts.push(u8);
      off += u8.length;
      if (r.eof || !u8.length) break;
    }
    return new Blob(parts, { type: f.mime || '' });
  }

  window.addEventListener('errand-share', (e) => takeShare(e.detail));
  // 事件可能在本脚本加载之前就发了；也可能还没连上服务器（项目列表为空），等第一次 state 再处理
  window.addEventListener('errand-state', () => {
    if (!E.signedIn() || gotState) return;
    gotState = true;
    const d = heldShare ?? window.__errandShare;
    if (d) takeShare(d);
  });
  window.addEventListener('errand-logout', () => (gotState = false));

  // ---------------- 桌面版：角标 + 通知 ----------------

  let pendingSeen = null; // 会话 id -> pending.since（null：还没有基线，启动时已有的待处理不弹）
  let lastBadge = -1;
  window.addEventListener('errand-state', (e) => {
    const desk = D();
    if (!desk) return;
    const { pendingCount, supUnread, sessions } = e.detail ?? {};
    const badgeN = (pendingCount || 0) + (supUnread || 0); // 等你处理的 + 秘书没读的消息
    if (badgeN !== lastBadge) {
      lastBadge = badgeN;
      try {
        desk.setBadge(lastBadge);
      } catch {}
    }
    const now = new Map();
    for (const s of sessions ?? []) if (s.pending && !s.pending.held && !s.archivedAt) now.set(s.id, s.pending.since);
    const first = pendingSeen === null;
    const before = pendingSeen ?? new Map();
    pendingSeen = now;
    if (first || document.hasFocus()) return; // 启动时已有的不弹；窗口在前台时用户看得到
    for (const s of sessions ?? []) {
      if (!now.has(s.id) || before.get(s.id) === now.get(s.id)) continue;
      // 和手机推送一个写法：标题“要你做什么 + 对象”（问句放得下就用问句），正文一句补充 + 是哪个工人
      const name = String(s.title ?? '').split('\n').find((l) => l.trim())?.replace(/[`*#>_~]/g, '').trim() || '新会话';
      const q = name.length > 8 ? name.slice(0, 7) + '…' : name;
      const pt = window.AwenCardMd?.plain(s.pending.text) ?? String(s.pending.text ?? '');
      const ask = typeof askSentence === 'function' ? askSentence(pt) : undefined;
      const first = typeof gist === 'function' ? gist(pt, 30) : pt.slice(0, 30);
      const k = s.pending.kind;
      const useAsk = k === 'decision' && ask && ask.length <= 16;
      const title = useAsk ? ask : k === 'decision' ? `帮「${q}」做个决定` : k === 'blocked' ? `「${q}」要你动手` : k === 'failed' ? `「${q}」出错了` : `看看「${q}」的结果`;
      const body = useAsk ? `${s.pending.options?.length ? `可选：${s.pending.options.map((o) => window.AwenCardMd?.plain(o) ?? o).join(' / ')}` : '点开选一个'} · ${q}` : first;
      try {
        desk.notify({ title, body: body || '点开看看', url: `#/s/${s.id}` });
      } catch {}
    }
  });
  // 秘书来了新消息（supread.js 的 onLive，已排除正看着秘书聊天的情况）：窗口不在前面时弹系统通知（Windows 在右下角）
  window.addEventListener('errand-sup-msg', (e) => {
    const desk = D();
    const d = e.detail;
    if (!desk || !d || document.hasFocus()) return; // 窗口在前面：网页自己在右下角弹
    try {
      desk.notify({ title: d.title || 'Awen', body: d.body || 'Awen 有新消息', url: d.url || '#/' });
      d.notified = true;
    } catch {}
  });
  window.addEventListener('errand-logout', () => {
    pendingSeen = null;
    lastBadge = 0;
    try {
      D()?.setBadge(0);
    } catch {}
  });
})();
