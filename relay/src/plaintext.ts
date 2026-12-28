/**
 * 手机推送、通知栏只能显示纯文字：去掉执行 AI / Awen 写的 Markdown 符号（星号、反引号、井号、链接地址……），文字和换行不变。
 * 和网页的 public/cardmd.js 的 plain 是同一套规则，改一边要改另一边（cardmd.test.ts 用同一组例子对着测）。
 */
export function plainText(text: unknown): string {
  const codes: string[] = [];
  const hold = (c: string) => `\u0001${codes.push(c) - 1}\u0001`;
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0002]/g, '')
    .replace(/^[ \t]*```[^\n`]*(?:\n|$)/gm, '')
    .replace(/`+([^`\n]+)`+/g, (_, c) => hold(c))
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*(?:\n|$)/gm, '')
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, r: string) => r.split('|').map((c) => c.trim()).join(' · '))
    .replace(/^([ \t]*)(?:#{1,6}[ \t]+|>(?![ \t]*[\d=])[ \t]?)/gm, '$1')
    .replace(/^([ \t]*)[-*+][ \t]+(?=\S)/gm, '$1• ')
    .replace(/!?\[([^\]\n]+)\]\([^)\n]*(?:\)|$)/gm, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(^|[^\w*])\*\*(?=\S)/gm, '$1') // 被截断、没配对的
    .replace(/`/g, '')
    .replace(/\u0001(\d+)\u0001/g, (_, i) => codes[Number(i)])
    .trim();
}
