// Awen 往聊天里发文件（post_message 的 files）的上限，电脑端和 relay 共用。
/** 一条消息最多几个 */
export const CHAT_FILES_MAX = 9;
/** 单个文件最大 */
export const CHAT_FILE_MAX = 100 * 1024 * 1024;
/** 图片原样发的上限（relay 存图片副本的上限一样），更大的转成 JPEG */
export const CHAT_IMAGE_MAX = 10 * 1024 * 1024;
/** 电脑端认 send_files */
export const SEND_FILES_FEATURE = 'send_files';

export const REPORT_FILES_MAX = 20;
export const REPORT_HTML_MAX = 8 * 1024 * 1024;
export const officeFile = (name: string) => /\.(pptx?|pdf|xlsx?|docx?|odt|ods|odp|csv|tsv|rtf|txt)$/i.test(name);
const SECRET_RE = /^(id_(rsa|dsa|ecdsa|ed25519).*|.*\.(pem|key|p12|pfx|keystore|jks|mobileprovision|kdbx)|(credentials?|secrets?|auth|token|config)\.(json|ya?ml|toml|ini|txt))$/i;
export function privateFile(relative: string): boolean {
  const parts = relative.split(/[\\/]/);
  return parts.some(x => x.startsWith('.')) || SECRET_RE.test(parts.at(-1)!);
}
