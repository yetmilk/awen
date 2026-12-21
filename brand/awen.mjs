// Awen 的图标图形（512 网格）：小机器人“小稳”——圆润的奶油色脑袋、深色屏幕脸、两颗发光胶囊眼、头顶小天线。
// 网页、安卓、iPhone、电脑端的所有图标都从这里生成（brand/make-icons.mjs、desktop-app/scripts/make-icons.mjs），改图形只改这里。
// 只用基本图形，不含文字，不依赖字体。背景渐变要和 android-app/.../drawable/ic_launcher_background.xml 保持一致。

export const COLORS = { bg: ['#2f5d4d', '#1a382e'], head: '#f5ecda', ear: '#d9ccb3', screen: '#18302a', glow: '#8ff0c6', body: '#e3d5bb', antenna: '#f3b54a', spark: '#fff3d0' };

const ANTENNA = 'M256 150 V104';
const BODY = 'M150 700 V560 C150 480 196 452 256 452 C316 452 362 480 362 560 V700 Z';
const figure = (c) => `<path d="${ANTENNA}" stroke="${c.head}" stroke-width="14" stroke-linecap="round"/>
<circle cx="256" cy="92" r="24" fill="${c.antenna}"/><circle cx="249" cy="85" r="8" fill="${c.spark}"/>
<rect x="74" y="258" width="44" height="96" rx="22" fill="${c.ear}"/><rect x="394" y="258" width="44" height="96" rx="22" fill="${c.ear}"/>
<path d="${BODY}" fill="${c.body}"/>
<rect x="100" y="150" width="312" height="290" rx="112" fill="${c.head}"/>
<rect x="140" y="204" width="232" height="176" rx="78" fill="${c.screen}"/>
<rect x="190" y="248" width="38" height="66" rx="19" fill="${c.glow}"/><rect x="284" y="248" width="38" height="66" rx="19" fill="${c.glow}"/>
<path d="M228 338 Q256 358 284 338" fill="none" stroke="${c.glow}" stroke-width="11" stroke-linecap="round"/>`;
/** 单色版（作遮罩用）：'#fff' = 留，'#000' = 抠掉；屏幕抠空、眼睛留下 */
const MONO = { head: '#fff', ear: '#fff', screen: '#000', glow: '#fff', body: '#fff', antenna: '#fff', spark: '#fff' };
// 单色版里头和身体之间抠一道缝，脑袋轮廓才分得开
const MONO_EXTRA = '<rect x="100" y="150" width="312" height="290" rx="112" fill="none" stroke="#000" stroke-width="10"/><rect x="140" y="204" width="232" height="176" rx="78" fill="#000"/><rect x="190" y="248" width="38" height="66" rx="19" fill="#fff"/><rect x="284" y="248" width="38" height="66" rx="19" fill="#fff"/><path d="M228 338 Q256 358 284 338" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round"/>';

// 机器人按 512 方框画好，不再缩放
const placed = (inner) => `<g>${inner}</g>`;

export const SHAPES = {
  squircle: 'M256,0 C460,0 512,52 512,256 S460,512 256,512 S0,460 0,256 S52,0 256,0 Z',
  circle: 'M256,0 A256,256 0 1 1 255.9,0 Z',
  rounded: 'M92,0 H420 A92,92 0 0 1 512,92 V420 A92,92 0 0 1 420,512 H92 A92,92 0 0 1 0,420 V92 A92,92 0 0 1 92,0 Z',
  square: 'M0,0 H512 V512 H0 Z',
};

const grad = `<linearGradient id="awbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${COLORS.bg[0]}"/><stop offset="1" stop-color="${COLORS.bg[1]}"/></linearGradient>`;
const svg = (vb, defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"><defs>${defs}</defs>${body}</svg>\n`;

/** 彩色图标：shape 为外形（squircle / circle / rounded / square = 满版，给系统自己裁） */
export function colorIcon(shape = 'squircle') {
  const body = `<rect x="-200" y="-200" width="912" height="912" fill="url(#awbg)"/>${placed(figure(COLORS))}`;
  return svg('0 0 512 512', `${grad}<clipPath id="awclip"><path d="${SHAPES[shape]}"/></clipPath>`, `<g clip-path="url(#awclip)">${body}</g>`);
}

const monoMask = `<mask id="awm" maskUnits="userSpaceOnUse" x="-200" y="-200" width="912" height="912"><rect x="-200" y="-200" width="912" height="912" fill="#000"/>${placed(figure(MONO) + MONO_EXTRA)}</mask>`;

/** 单色剪影（透明底）：color 是剪影颜色；vb 默认整个 512 方框 */
export function monoIcon(color = '#000', vb = '0 0 512 512', clip = true) {
  const clipDef = clip ? '<clipPath id="awsq"><path d="M0,0 H512 V512 H0 Z"/></clipPath>' : '';
  const body = `<rect x="-200" y="-200" width="912" height="912" fill="${color}" mask="url(#awm)"/>`;
  return svg(vb, monoMask + clipDef, clip ? `<g clip-path="url(#awsq)">${body}</g>` : body);
}

/** 安卓自适应图标的 108dp 画布（-128..640）：前景 = 只有人物（透明底），背景 = 渐变 */
export const ADAPTIVE_VB = '-128 -128 768 768';
export const adaptiveForeground = () => svg(ADAPTIVE_VB, '', placed(figure(COLORS)));
export const adaptiveMonochrome = () => monoIcon('#fff', ADAPTIVE_VB, false);
