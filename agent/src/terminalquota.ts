// 只识别供应商的整条终止提示。普通回复、工具输出及引用不参与分类。
export function terminalQuota(text?: string, now = Date.now()) {
  const line = text?.trim();
  if (!line || line.length > 600) return;
  const match = /^(?:⚠️?\s*)?Individual quota reached\. Please upgrade your subscription to increase your limits\. Resets in ((?:\d+[dhms]\s*)+)\.?$/i.exec(line);
  if (!match) return;
  const seconds = [...match[1].toLowerCase().matchAll(/(\d+)([dhms])/g)].reduce((sum, m) =>
    sum + Number(m[1]) * ({ d:86400, h:3600, m:60, s:1 }[m[2]] ?? 0), 0);
  return { kind:'interrupt' as const, reason:'quota' as const,
    ...(seconds > 0 && seconds <= 31 * 86400 ? { until: now + seconds * 1000 } : {}) };
}

export function quotaError(text?: string) {
  return terminalQuota(text) ?? (text && /RESOURCE_EXHAUSTED|usage_limit_reached|you.ve hit your usage limit|insufficient_quota|\b429\b|quota exceeded/i.test(text)
    ? { kind:'interrupt' as const, reason:'quota' as const } : undefined);
}
