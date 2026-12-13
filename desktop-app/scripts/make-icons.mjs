// 从 relay/public/icon.svg（Awen，由 brand/make-icons.mjs 从 brand/awen.mjs 生成）生成桌面端需要的所有图标：
//   build/icon.icns（macOS 应用图标）、build/icon.ico（Windows 安装包/exe 图标）、build/icon.png
//   assets/trayTemplate*.png（macOS 菜单栏模板图）、assets/tray*.png（Windows 托盘彩色图）
//   assets/badge-*.png（Windows 任务栏角标：1..9 和 9+）
// 只用 npm 包 @resvg/resvg-js 和 macOS 自带的 sips / iconutil（.icns 只在 macOS 上生成）。
import { Resvg } from '@resvg/resvg-js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { monoIcon } from '../../brand/awen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svgPath = path.resolve(root, '..', 'relay', 'public', 'icon.svg');
const buildDir = path.join(root, 'build');
const assetsDir = path.join(root, 'assets');
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });

const render = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

const src = fs.readFileSync(svgPath, 'utf8');
const inner = src.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

// macOS 图标网格：内容占 1024 画布中的 824，四周留白（viewBox 每边扩 62）
const macSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-62 -62 636 636">${inner}</svg>`;
// Windows 图标不留白
const winSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${inner}</svg>`;

// ---------- macOS .icns ----------
fs.writeFileSync(path.join(buildDir, 'icon.png'), render(macSvg, 1024));
if (process.platform === 'darwin') {
  const iconset = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-')) + '/icon.iconset';
  fs.mkdirSync(iconset);
  for (const s of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(iconset, `icon_${s}x${s}.png`), render(macSvg, s));
    fs.writeFileSync(path.join(iconset, `icon_${s}x${s}@2x.png`), render(macSvg, s * 2));
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(buildDir, 'icon.icns')]);
  fs.rmSync(path.dirname(iconset), { recursive: true, force: true });
} else {
  console.warn('不是 macOS，跳过 icon.icns（已有的会保留）');
}

// ---------- Windows .ico（PNG 内嵌格式，Vista 起支持） ----------
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = icoSizes.map((s) => render(winSvg, s));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
const dir = Buffer.alloc(16 * pngs.length);
let offset = 6 + dir.length;
pngs.forEach((png, i) => {
  const s = icoSizes[i];
  const o = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, o);
  dir.writeUInt8(s >= 256 ? 0 : s, o + 1);
  dir.writeUInt8(0, o + 2);
  dir.writeUInt8(0, o + 3);
  dir.writeUInt16LE(1, o + 4);
  dir.writeUInt16LE(32, o + 6);
  dir.writeUInt32LE(png.length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  offset += png.length;
});
fs.writeFileSync(path.join(buildDir, 'icon.ico'), Buffer.concat([header, dir, ...pngs]));

// ---------- 托盘图标 ----------
// macOS：黑色剪影 + 透明底的模板图（Awen 的单色版），系统按深浅色自动反色
const glyph = (color) => monoIcon(color);
fs.writeFileSync(path.join(assetsDir, 'trayTemplate.png'), render(glyph('#000'), 16));
fs.writeFileSync(path.join(assetsDir, 'trayTemplate@2x.png'), render(glyph('#000'), 32));
// Windows：彩色应用图标
fs.writeFileSync(path.join(assetsDir, 'tray.png'), render(winSvg, 16));
fs.writeFileSync(path.join(assetsDir, 'tray@2x.png'), render(winSvg, 32));
// 窗口图标（Windows/Linux 运行时使用）
fs.writeFileSync(path.join(assetsDir, 'icon.png'), render(winSvg, 256));

// ---------- Windows 任务栏角标（setOverlayIcon，16×16 显示，渲染 32 像素） ----------
for (const label of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+']) {
  const fontSize = label.length > 1 ? 15 : 20;
  const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="15" fill="#dc2626" stroke="#fff" stroke-width="2"/>
  <text x="16" y="16" dy="0.36em" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${fontSize}" fill="#fff">${label}</text>
</svg>`;
  const name = label === '9+' ? 'badge-more' : `badge-${label}`;
  fs.writeFileSync(path.join(assetsDir, `${name}.png`),
    new Resvg(badge, { fitTo: { mode: 'width', value: 32 }, font: { loadSystemFonts: true } }).render().asPng());
}

console.log('图标已生成：', buildDir, assetsDir);
