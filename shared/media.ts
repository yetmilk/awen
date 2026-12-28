// 可以在网页上预览的媒体文件类型（relay 和 agent 共用；网页端 app.js 里有同样的扩展名列表）。

export const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf',
};

export function mediaType(file: string): string | undefined {
  const ext = /\.[^./\\]+$/.exec(file.toLowerCase())?.[0];
  return ext ? MEDIA_TYPES[ext] : undefined;
}

/** agent 一次最多返回的字节数（relay 的 WebSocket 单条消息上限是 16MB）。 */
export const FILE_CHUNK_MAX = 4 * 1024 * 1024;
