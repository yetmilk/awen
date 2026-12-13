// 示例页的数据：两份写死的示例稿（真正的交互稿由工人交、relay 按事项存，见 relay/src/artifacts.ts）。
// 示例页打开点选标注（聊天里的卡片还没有）。
(function () {
  const art = {
    title: '记账 App 首页',
    kind: '交互稿',
    versions: [
      { id: 'v1', label: 'v1', src: '/artifact-demo/frames/v1.html', note: '最简单的列表 + 记一笔' },
      { id: 'v2', label: 'v2', src: '/artifact-demo/frames/v2.html', note: '加预算进度、7 天柱状图、分类筛选' },
    ],
  };
  document.getElementById('card-slot').append(window.AwenArtifact.card(art, { annotate: true }));
  // 方便直接分享“已打开”的状态：/artifact-demo.html#open
  if (location.hash === '#open') window.AwenArtifact.open(art, { history: false, annotate: true });
})();
