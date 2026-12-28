// 托盘菜单里的“检查更新”几项、托盘手动检查完的通知文字（appupdater.js 的状态 → 文字）。纯函数，好测。
// 配对了没配对都一样：一直有“检查更新”；有新版本 / 下载中 / 可以安装时，再多一项状态或“立即安装”。
'use strict';

const pct = (u) => (u.total ? `（${Math.floor(((u.received || 0) / u.total) * 100)}%）` : '');

/**
 * @param u appupdater.state()
 * @param a { check, apply, updateNow }：点了调哪个
 */
function trayUpdateItems(u, a) {
  const items = [];
  const v = u.version;
  if (u.phase === 'manual') items.push({ label: `有新版本 ${v}：去下载安装…`, click: () => a.apply() });
  else if (u.phase === 'ready' && u.waitIdle) items.push({ label: `新版本 ${v}：执行 AI 做完后自动安装`, enabled: false });
  else if (u.phase === 'ready') items.push({ label: `立即安装新版本 ${v}（会重启 Awen）`, click: () => a.apply() });
  else if (u.phase === 'downloading') items.push({ label: `正在下载新版本 ${v}${pct(u)}${u.autoInstall ? '，下完自动安装' : ''}…`, enabled: false });
  else if (u.phase === 'applying') items.push({ label: '正在安装新版本，Awen 马上重启…', enabled: false });
  else if (u.phase === 'latest' && u.available) items.push({ label: `有新版本 ${u.available}：立即更新`, click: () => a.updateNow() });
  else if (u.phase === 'failed' && v) items.push({ label: `新版本 ${v} 没装上，重试`, click: () => a.updateNow() });
  const busy = u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'applying';
  const tail = u.phase === 'checking' ? '' : u.phase === 'latest' && !u.available ? `（已是最新 ${u.current}）` : `（当前 ${u.current}）`;
  items.push({ label: u.phase === 'checking' ? '正在检查更新…' : `检查更新${tail}`, enabled: !busy, click: () => a.check() });
  return items;
}

/** 托盘里点“检查更新”查完：弹一条通知说结果（菜单关了看不到） */
function checkResultNote(u) {
  const v = u.version;
  switch (u.phase) {
    case 'latest': return u.available ? { title: `有新版本 ${u.available}`, body: '下载被取消过：托盘菜单里点“立即更新”重新下载并安装' } : { title: '已是最新版本', body: `Awen App ${u.current}` };
    case 'ready': return { title: `新版本 ${v} 已下载好`, body: u.waitIdle ? '等在跑的执行 AI 做完后自动安装' : '托盘菜单里点“立即安装”，Awen 会重启到新版本' };
    case 'manual': return { title: `有新版本 ${v}`, body: '这份 Awen 不在能自己更新的位置，托盘菜单里点“去下载安装”打开下载页' };
    case 'unknown': return { title: '暂时没查到更新', body: `${u.reason || '连不上服务器'}，不影响使用，稍后会自动再查` };
    case 'failed': return { title: '更新没成功', body: u.error || '' };
    default: return null;
  }
}

module.exports = { trayUpdateItems, checkResultNote };
