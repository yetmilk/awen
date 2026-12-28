// “本机”页收进主窗口时（local-embed.js，地址带 ?embed=1）：顶上一条「‹ 回到 Awen」，Esc 也能收起；内容居中、不铺满宽屏。
'use strict';
(function () {
  const q = new URLSearchParams(location.search);
  if (q.get('embed') !== '1') return;
  document.body.classList.add('embed');
  if (q.get('mac') === '1') document.body.classList.add('embed-mac');
  const bar = document.createElement('div');
  bar.className = 'emb-bar';
  bar.innerHTML = '<button type="button" class="emb-back" id="embBack">‹ 回到 Awen</button><span class="emb-t">设置 › 这台电脑（本机）</span>';
  document.body.prepend(bar);
  const close = () => window.errandLocal.close().catch(() => {});
  bar.querySelector('#embBack').addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.value) return;
    close();
  });
})();
