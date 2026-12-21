// 资源兜底线：Awen 不给固定的个数 / 阈值（“同时最多 N 个 Unity”“低于 4GB 不开新工人”这类都去掉了），
// 平时随便开；只有内存 / 磁盘真的快耗尽、再开就可能卡死或写满盘时才排队，资源一释放系统自动开始（不拒绝、不找用户）。
// 线按机器大小算（按比例，再夹在上下限之间），电脑端（agent/src/memguard.ts、diskguard.ts）和 relay（curmachine.ts）共用这一份。

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** 内存兜底线：总内存的 3%，夹在 512MB–1.5GB 之间（16GB 的机器是 512MB，32GB 约 1GB，64GB 以上 1.5GB）。
 *  可用内存低于它：新工人 / 新开的 Unity 先排队，并先自动关掉空闲的 Unity 腾内存 */
export const MEM_FLOOR = { ratio: 0.03, min: 512 * MB, max: 1.5 * GB } as const;

/** 磁盘红线：盘总量的 5%，夹在 8GB–25GB 之间（256GB 盘约 12.8GB，512GB 以上 25GB）。
 *  以前是 0.5%（1–3GB），大项目（Unity）检出一次就能把盘写满，2026-12 抬高。
 *  剩余空间低于它：不新建工作目录、新会话先排队，清空预备池并紧急收起工作目录（见 agent/src/reclaim.ts） */
export const DISK_FLOOR = { ratio: 0.05, min: 8 * GB, max: 25 * GB } as const;

/** 磁盘预警线：盘总量的 12%，夹在 20GB–60GB 之间（256GB 盘约 30.7GB，512GB 以上 60GB）。
 *  剩余空间低于它：清掉预备池里闲置的条目，按“已关闭 → 闲置最久”主动收起工作目录，新会话照常开 */
export const DISK_WARN = { ratio: 0.12, min: 20 * GB, max: 60 * GB } as const;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** 这台电脑的内存兜底线（字节）；total 读不到（0）时取下限 */
export function memFloorBytes(total: number): number {
  return Math.round(clamp((Number(total) || 0) * MEM_FLOOR.ratio, MEM_FLOOR.min, MEM_FLOOR.max));
}

/** 这块盘的磁盘兜底线（字节）；total 读不到（0）时取下限 */
export function diskFloorBytes(total: number): number {
  return Math.round(clamp((Number(total) || 0) * DISK_FLOOR.ratio, DISK_FLOOR.min, DISK_FLOOR.max));
}

/** 这块盘的磁盘预警线（字节）；total 读不到（0）时取下限 */
export function diskWarnBytes(total: number): number {
  return Math.round(clamp((Number(total) || 0) * DISK_WARN.ratio, DISK_WARN.min, DISK_WARN.max));
}

/** 内存：只用来显示 / 提醒的“偏紧”线（不拦任何东西）：兜底线的几倍（磁盘改用 diskWarnBytes） */
export const TIGHT_FACTOR = 3;
