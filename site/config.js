// 下载页的配置：仓库地址等都只在这里改（发布到 GitHub Pages 前把 repo 换成真实的“账号/仓库”）。
// Site config: change the repository here only.
window.AWEN_SITE = {
  // GitHub 仓库“账号/仓库名”。下载按钮指向 https://github.com/<repo>/releases/latest/download/<固定文件名>
  repo: 'yetmilk/awen',
  // 可选：国内备用下载地址（自己的 Awen 服务器，例如 https://example.com），留空就不显示“备用地址”
  mirror: '',
  // 可选：网页版地址（自己的 Awen 服务器），留空就不显示“打开网页版”
  webApp: '',
  // Release 里的固定文件名（.github/workflows/release.yml 按这些名字上传）
  files: {
    win: 'Awen-win-x64.exe',
    mac: 'Awen-mac-arm64.dmg',
    android: 'Awen-android.apk',
  },
  // 备用地址上的路径（Awen 服务器自带：/download/win、/download/mac、/apk）
  mirrorPaths: { win: '/download/win', mac: '/download/mac', android: '/apk' },
};
