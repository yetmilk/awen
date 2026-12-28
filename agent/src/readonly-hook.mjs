#!/usr/bin/env node
// Gemini (agy) 只读快速查询的 PreToolUse hook：
// 读取 stdin 的 protojson 事件（{ toolCall: { name, args } }），复用 readonly-core.mjs 的只读规则，
// 放行只读工具与白名单只读命令，硬拦写文件、非只读命令、子代理（invoke_subagent 等）和外部 MCP。
import fs from 'node:fs';
import { planDenyText, planToolReason, readOnlyDenyText, readOnlyToolReason } from './readonly-core.mjs';

const planMode = process.argv.includes('--plan');

let raw = '';
try {
  raw = fs.readFileSync(0, 'utf8');
} catch {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: '只读钩子读取输入失败' }));
  process.exit(0);
}

let data = {};
try {
  data = JSON.parse(raw || '{}');
} catch {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: '只读钩子解析输入失败' }));
  process.exit(0);
}

const name = String(data?.toolCall?.name ?? '');
const args = data?.toolCall?.args && typeof data.toolCall.args === 'object' ? data.toolCall.args : {};
const reason = planMode ? planToolReason(name, args) : readOnlyToolReason(name, args);
if (reason) {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: planMode ? planDenyText(reason) : readOnlyDenyText(reason) }));
} else {
  process.stdout.write(JSON.stringify({ decision: 'allow' }));
}
