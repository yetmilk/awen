// 启动画面和新版本预取（首页最后一个脚本）。
// - 启动画面（index.html 里的 #boot）：样式表、脚本下载期间显示，脚本都跑完了（界面已经画出来）在这里去掉。
// - 服务器部署了新版本时（app.js 的 pageOutdated 会调 AwenBoot.prefetch），趁用户还没点“刷新”，
//   在后台把新版本的 js / css（地址带 ?v=<新版本>，服务器按长缓存发）一个个下载进浏览器缓存；
//   用户点“刷新”时只需要下载很小的首页，脚本样式直接从缓存里拿。
(() => {
  const boot = document.getElementById('boot');
  if (boot) {
    boot.classList.add('gone');
    setTimeout(() => boot.remove(), 200);
  }

  const started = new Set();
  /** 后台下载新版本的 js / css。build：新版本（commit 前 12 位）。返回下载了几个文件 */
  async function prefetch(build) {
    if (!build || started.has(build)) return 0;
    if (navigator.connection?.saveData) return 0; // 省流量模式：不预取
    started.add(build);
    try {
      const html = await (await fetch('/', { cache: 'no-cache', credentials: 'same-origin' })).text();
      const re = /(?:src|href)="(\/[\w./-]+\.(?:js|css)\?v=([\w-]+))"/g;
      // 只取这个版本的（首页已经又换了版本就不取，等下一次提示）
      const urls = [...new Set([...html.matchAll(re)].filter((m) => m[2] === build).map((m) => m[1]))];
      let n = 0;
      // 一个一个来，不和正在用的页面抢网速
      for (const u of urls) {
        try {
          const r = await fetch(u, { credentials: 'same-origin', priority: 'low' });
          await r.arrayBuffer();
          if (r.ok) n++;
        } catch {}
      }
      return n;
    } catch {
      started.delete(build); // 网络不好：下次提示时再试
      return 0;
    }
  }

  window.AwenBoot = { prefetch };
})();
