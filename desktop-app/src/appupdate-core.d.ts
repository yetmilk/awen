// 给 agent/src/shellassist.ts（TypeScript）用的类型；实现在 appupdate-core.js
declare const core: {
  cmpVer(a: string, b: string): number;
  pickUpdate(latest: unknown, o: { current: string; key: string; bad?: string[] }): { version: string; file: string; sha256: string; size: number } | null;
  download(url: string, dest: string, want: { sha256: string; size: number }, opts?: { signal?: AbortSignal }): Promise<string>;
  alreadyHave(file: string, want: { sha256: string; size: number }): Promise<boolean>;
  winInstallDir(execPath: string, exists?: (p: string) => boolean): string | null;
  winUpdateScript(o: { pid: number; installer: string; dir: string; exeName?: string; version: string; resultFile: string; okFile: string; okWaitS?: number; log: string; stopApp?: boolean; hidden?: boolean }): string;
  readWinResult(file: string, currentVersion: string): { failed: string | null; message: string } | null;
  psq(s: string): string;
  macBundle(execPath: string): string | null;
  macUpdateScript(o: { pid: number; app: string; zip: string; okFile: string; okWaitS?: number; version: string; hidden?: boolean; agentPid?: number; readyFile?: string }): string;
  launchWinScript(script: string, env?: NodeJS.ProcessEnv): Promise<void>;
};
export = core;
