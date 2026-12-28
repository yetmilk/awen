// Gemini（agy）只读快速查询的权限与 PreToolUse hook 配置：
// - 不使用 --dangerously-skip-permissions，也不用 --mode plan（headless plan 模式会把 run_command / 工作区外 read_file 直接 auto-denied）。
// - 通过 --settings 放行 read_file(*) 和 command(*)、硬拒 write_file(*)，
//   同时通过本轮临时目录的 .agents/hooks.json（--add-dir 挂载，不污染用户项目）挂 PreToolUse 钩子，
//   对每次工具调用用 readonly-core.mjs 做精细校验：只放行只读工具与白名单只读命令，硬拦写工具、子代理（invoke_subagent 等）和 MCP。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeBin } from './nodeenv';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GEMINI_RO_HOOK = path.join(HERE, 'readonly-hook.mjs');

/** Gemini 只读快速查询的 --settings：放行读文件、读网址、命令和 errand 的工具（由 PreToolUse 钩子细粒度把关），底层硬拒写文件 */
export const GEMINI_READONLY_SETTINGS = {
  permissions: {
    allow: ['read_file(*)', 'command(*)', 'read_url(*)', 'mcp(errand/*)'],
    deny: ['write_file(*)'],
  },
};

/** 在临时目录 dir 下写入 .agents/hooks.json，返回传给 agy --add-dir 的目录 */
export function geminiReadOnlyDir(dir: string, hookScript = GEMINI_RO_HOOK, opts?: { plan?: boolean }): string {
  const agentsDir = path.join(dir, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const command = `${JSON.stringify(nodeBin())} ${JSON.stringify(hookScript)}${opts?.plan ? ' --plan' : ''}`;
  fs.writeFileSync(
    path.join(agentsDir, 'hooks.json'),
    JSON.stringify(
      {
        'errand-readonly': {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command, timeout: 10 }],
            },
          ],
        },
      },
      null,
      2,
    ),
  );
  return dir;
}
