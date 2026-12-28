// 桌面 App 外壳：有新版就推给每台电脑（app_release，电脑端 agent/src/shellassist.ts 收），记下更新进行到哪了，
// 没更新上的给界面和提醒用。判断“太旧”的规则在 shellstale.ts。server.ts 里只接线。
import { FAILED_PHASES, type ShellBehind, type ShellNote, cmpShell, shellBehind, shellStale } from './shellstale';

export const SHELL_PUSH_FEATURE = 'shell_push';

export interface ShellMachine {
  ws: unknown;
  features?: string[];
  appVersion?: string;
  appBehind?: ShellBehind;
  appNote?: ShellNote;
  appWasStale?: boolean;
}

export const canPush = (m: ShellMachine) => !!m.ws && !!m.features?.includes(SHELL_PUSH_FEATURE);

/** 电脑报的更新进度（app_update_log）记到电脑上。返回要不要存、告诉网页；'report' 是代报的旧日志，不算进度 */
export function noteShell(m: ShellMachine, phase: string, version: string, detail: string, now: number): boolean {
  if (phase === 'installed') {
    m.appNote = undefined;
    return true;
  }
  if (!TEXT[phase]) return false;
  m.appNote = { phase, at: now, ...(version ? { version } : {}), ...(detail ? { detail } : {}) };
  return true;
}

const TEXT: Record<string, string> = {
  downloading: '正在下载新版',
  downloaded: '新版下好了，空闲时自动装',
  waiting: '新版下好了，',
  applying: '正在装新版，装完自动重新连上',
  download_failed: '下载断了，会自动再试',
  apply_failed: '没装上',
  install_failed: '没装上',
  gave_up: '没装上',
  manual: '没法自动装',
};

/** 界面、Awen 看的一句话：没落后返回 undefined */
export function shellText(m: ShellMachine): string | undefined {
  if (!m.appBehind) return undefined;
  const n = m.appNote;
  // 报的是更早那个版本的事（之后又发了更新的）：已经会再来一遍
  if (!n || (n.version && m.appVersion && cmpShell(n.version, m.appVersion) <= 0)) return '会自动更新';
  const t = TEXT[n.phase];
  if (n.phase === 'waiting') return `${t}${n.detail || '等空闲'}再装`;
  return FAILED_PHASES.has(n.phase) && n.detail ? `${t}：${n.detail}` : t;
}

/**
 * 每分钟、以及电脑连上时看一遍：版本落后没有（部署时是先重启 relay、后换安装包，光在连上时算会漏）、过没过提醒的时限。
 * changed：要告诉网页、存盘；push：最新版变了或刚连上，且落后，要推。
 */
export class ShellWatch {
  private latest?: string;
  tick<M extends ShellMachine>(list: Iterable<M>, latest: string | undefined, now: number, d: { changed: (m: M) => void; push: (m: M, version: string) => void }) {
    const fresh = latest !== this.latest;
    this.latest = latest;
    for (const m of list) {
      const was = m.appBehind;
      m.appBehind = shellBehind(was, m.appVersion, latest, now);
      if (!m.appBehind) m.appNote = undefined;
      const stale = isStale(m, now);
      if (fresh || was?.since !== m.appBehind?.since || stale !== !!m.appWasStale) d.changed(m);
      m.appWasStale = stale;
      if (fresh && latest && m.appBehind && canPush(m)) d.push(m, latest);
    }
  }
}

export const isStale = (m: ShellMachine, now: number) => shellStale(m.appBehind, now, { note: m.appNote, assisted: !!m.features?.includes(SHELL_PUSH_FEATURE) });
