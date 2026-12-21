/**
 * 同时最多跑几个的排队器：Awen 的判断轮（manager）一台电脑同时只跑得下几个（电脑端只读核对轮上限 3，见 agent supervisor.ts），
 * 多出来的排队等空位，而不是直接失败。2026-12-17 补看时几个事项一起叫醒 Awen，后面的报“正在核对另一件事”判断没做成。
 */
export class Slots {
  private active = new Map<string, number>();
  private waiting = new Map<string, Array<() => void>>();
  constructor(private max: number) {}

  /** 拿一个空位（key：哪台电脑）；返回放回空位的函数，只能调一次 */
  async take(key: string): Promise<() => void> {
    if ((this.active.get(key) ?? 0) < this.max) this.active.set(key, (this.active.get(key) ?? 0) + 1);
    else await new Promise<void>(resolve => this.waiting.set(key, [...(this.waiting.get(key) ?? []), resolve]));
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiting.get(key)?.shift();
      if (next) return next(); // 空位直接交给排队的下一个
      this.active.set(key, Math.max(0, (this.active.get(key) ?? 1) - 1));
    };
  }

  /** 正在跑的 + 排队的 */
  load(key: string) {
    return (this.active.get(key) ?? 0) + (this.waiting.get(key)?.length ?? 0);
  }
}
