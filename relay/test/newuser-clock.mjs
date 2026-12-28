// 给“新用户走一遍”（newuser-rig.mjs）用：relay / 电脑端的时钟按文件里的毫秒数往前拨，用来体验“一周以后”。
import fs from 'node:fs';
const file = process.env.NU_CLOCK_FILE;
if (file) {
  const Real = Date;
  let off = 0, seen = 0;
  const now = () => {
    const t = Real.now();
    if (t - seen > 200) { seen = t; try { off = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {} }
    return t + off;
  };
  globalThis.Date = class Date extends Real {
    constructor(...a) { if (a.length) super(...a); else super(now()); }
    static now() { return now(); }
  };
}
