// Awen 的图标图形（512 网格）：沉稳的老搭档，圆眼镜 + 侧分短发 + 深色外套。
// 网页、安卓、电脑端的所有图标都从这里生成（brand/make-icons.mjs、desktop-app/scripts/make-icons.mjs），改图形只改这里。
// 只用基本图形，不含文字，不依赖字体。

const SHOULDERS = 'M84 560 C84 424 166 370 256 370 C346 370 428 424 428 560 Z';

export const COLORS = { bg: ['#2f5d4d', '#1a382e'], face: '#f5ecda', neck: '#e3d5bb', hair: '#132620', suit: '#132620', shirt: '#f5ecda', line: '#132620' };
/** 单色版：'#fff' = 留，'#000' = 抠掉（作遮罩用） */
const MONO = { face: '#fff', neck: '#000', hair: '#fff', suit: '#fff', shirt: '#000', line: '#000' };
const MONO_EXTRA = '<path d="M148 218 C184 212 214 194 252 182 C296 168 336 180 366 210" fill="none" stroke="#000" stroke-width="12"/>';

const figure = (c) => `<path d="${SHOULDERS}" fill="${c.suit}"/>
<path d="M218 370 L256 428 L294 370 Z" fill="${c.shirt}"/>
<rect x="228" y="290" width="56" height="92" rx="22" fill="${c.neck}"/>
<circle cx="256" cy="222" r="104" fill="${c.face}"/>
<path d="M148 218 C134 146 186 104 258 104 C332 104 376 148 366 210 C336 180 296 168 252 182 C214 194 184 212 148 218 Z" fill="${c.hair}"/>
<g fill="none" stroke="${c.line}" stroke-linecap="round">
<circle cx="214" cy="240" r="33" stroke-width="12"/><circle cx="298" cy="240" r="33" stroke-width="12"/>
<path d="M247 236 Q256 229 265 236" stroke-width="10"/>
<path d="M201 246 q13 -10 26 0 M285 246 q13 -10 26 0" stroke-width="9"/>
<path d="M238 290 q18 12 36 0" stroke-width="9"/>
</g>`;

// 人物在图标里放大 1.16 倍（以 256,330 为中心），肩膀出画
const placed = (inner) => `<g transform="translate(256 330) scale(1.16) translate(-256 -330)">${inner}</g>`;

export const SHAPES = {
  squircle: 'M256,0 C460,0 512,52 512,256 S460,512 256,512 S0,460 0,256 S52,0 256,0 Z',
  circle: 'M256,0 A256,256 0 1 1 255.9,0 Z',
  rounded: 'M92,0 H420 A92,92 0 0 1 512,92 V420 A92,92 0 0 1 420,512 H92 A92,92 0 0 1 0,420 V92 A92,92 0 0 1 92,0 Z',
  square: 'M0,0 H512 V512 H0 Z',
};

const grad = '<linearGradient id="awbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f5d4d"/><stop offset="1" stop-color="#1a382e"/></linearGradient>';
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
