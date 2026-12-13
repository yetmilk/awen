// 下载时浏览器存成的文件名：服务器上的文件名保持 ASCII（Awen-…，下载地址、更新检查、部署脚本都按它找），
// 只在 content-disposition 里用 filename* 告诉浏览器存成“Awen-…”（RFC 6266 / 5987；不认 filename* 的老浏览器用 filename）。
export function attachment(file: string) {
  const ascii = file.replace(/[^\w.-]/g, '');
  const shown = ascii.replace(/^Awen(?=[-_.])/, 'Awen');
  return shown === ascii ? `attachment; filename="${ascii}"` : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(shown)}`;
}
