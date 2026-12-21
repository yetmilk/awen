// 从 brand/awen.mjs 生成网页（relay/public）和安卓（android-app）用的图标文件；电脑端的见 desktop-app/scripts/make-icons.mjs。
// 用法（先在 desktop-app 里 npm ci，借用它的 @resvg/resvg-js）：node brand/make-icons.mjs
// 生成的文件都提交进 git，构建时不用再跑。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { colorIcon, monoIcon, adaptiveForeground, adaptiveMonochrome } from './awen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// RESVG_FROM=<某个装了 @resvg/resvg-js 的 package.json>：不想在 desktop-app 里 npm ci 时用
const { Resvg } = createRequire(process.env.RESVG_FROM || path.join(root, 'desktop-app', 'package.json'))('@resvg/resvg-js');
const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
const write = (rel, data) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
};

// ---------- 网页 / PWA ----------
const pub = 'relay/public';
write(`${pub}/icon.svg`, colorIcon('squircle'));
// 界面里的品牌标记（秘书头像等，style.css 的 svg.ic-mark）：圆形
write(`${pub}/awen.svg`, colorIcon('circle'));
write(`${pub}/icon-192.png`, png(colorIcon('squircle'), 192));
write(`${pub}/icon-512.png`, png(colorIcon('squircle'), 512));
// maskable：满版方形，系统自己裁（天线、脑袋都在 80% 安全圆内）
write(`${pub}/icon-maskable-512.png`, png(colorIcon('square'), 512));
// iOS 主屏：满版方形，系统自己加圆角
write(`${pub}/apple-touch-icon.png`, png(colorIcon('square'), 180));
// 通知角标（安卓状态栏只看透明度）
write(`${pub}/badge-96.png`, png(monoIcon('#fff'), 96));

// ---------- 安卓 ----------
const res = 'android-app/android/app/src/main/res';
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(DENS)) {
  write(`${res}/drawable-${d}/ic_launcher_foreground.png`, png(adaptiveForeground(), 108 * k));
  write(`${res}/drawable-${d}/ic_launcher_monochrome.png`, png(adaptiveMonochrome(), 108 * k));
  write(`${res}/drawable-${d}/ic_stat_errand.png`, png(monoIcon('#fff'), 24 * k));
}
// Android 8–11 的启动页图标（96dp，按 xxxhdpi 出图）
write(`${res}/drawable-nodpi/ic_splash.png`, png(colorIcon('squircle'), 384));

// ---------- iPhone（ios-app）----------
// App 图标：1024 满版方形（系统自己加圆角）；App Store 不收带透明通道的图标，用 sips 转一道 JPEG 去掉 alpha
const ios = 'ios-app/ios/App/App/Assets.xcassets';
write(`${ios}/AppIcon.appiconset/AppIcon-512@2x.png`, png(colorIcon('square'), 1024));
try {
  const { execFileSync } = await import('node:child_process');
  const f = path.join(root, `${ios}/AppIcon.appiconset/AppIcon-512@2x.png`);
  execFileSync('sips', ['-s', 'format', 'jpeg', f, '--out', `${f}.jpg`], { stdio: 'ignore' });
  execFileSync('sips', ['-s', 'format', 'png', `${f}.jpg`, '--out', f], { stdio: 'ignore' });
  fs.rmSync(`${f}.jpg`);
} catch {
  console.warn('没有 sips（不是 Mac）：iOS 图标带透明通道，上传 App Store 前要去掉');
}
// 启动画面：米色底 + 居中的 Awen 图标（Capacitor 的 Splash.imageset，三个文件同一张图）
const splash = `<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732" viewBox="0 0 2732 2732"><rect width="2732" height="2732" fill="#F4EFE4"/>
<g transform="translate(1110 1110) scale(1)">${colorIcon('squircle').replace(/^<svg[^>]*>/, '<svg x="0" y="0" width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">')}</g></svg>`;
for (const n of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) write(`${ios}/Splash.imageset/${n}`, png(splash, 2732));

console.log('图标已生成');
