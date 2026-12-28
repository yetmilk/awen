// 上线班次的时间计算，deploy.sh 用。输出 SLOT（现在算哪一班，不在班次里是 -）、NEXT（下一班怎么说）、BY（下一班最晚什么时候该上完）。
// 环境变量：WINDOWS="05:00,13:00"  WTZ=时区  GRACE=开始后几分钟内还算这一班；SLOTS_NOW=<ISO> 给测试用。
const { WINDOWS = '', WTZ = 'Asia/Taipei', GRACE = '90', SLOTS_NOW } = process.env;
const MIN = 60_000;
const times = WINDOWS.split(',').map((x) => x.trim());
if (!times.length || times.some((x) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(x)) || !(Number(GRACE) > 0)) process.exit(1);
const now = SLOTS_NOW ? Date.parse(SLOTS_NOW) : Date.now();
const fmt = (ts) => new Date(ts).toLocaleString('sv-SE', { timeZone: WTZ }); // 2026-12-25 05:00:00
/** 这个时区当天的 hh:mm 是哪个时刻 */
const at = (day, hm) => {
  const want = Date.parse(`${day}T${hm}:00Z`);
  const off = (ts) => Date.parse(fmt(ts).replace(' ', 'T') + 'Z') - Math.floor(ts / 1000) * 1000;
  return want - off(want - off(want));
};
const slots = [-1, 0, 1].flatMap((d) => times.map((hm) => at(fmt(now + d * 1440 * MIN).slice(0, 10), hm))).sort((a, b) => a - b);
const cur = slots.filter((s) => s <= now && now < s + Number(GRACE) * MIN).pop();
const next = slots.find((s) => s > now);
const day = fmt(next).slice(0, 10) === fmt(now).slice(0, 10) ? '今天' : '明天';
console.log(`SLOT=${cur ? fmt(cur).slice(0, 16) : '-'}`);
console.log(`NEXT=${day} ${fmt(next).slice(11, 16)}`);
console.log(`BY=${new Date(next + Number(GRACE) * MIN).toISOString().slice(0, 16)}Z`);
