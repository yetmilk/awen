// 协作进程只继承运行 CLI、查找订阅登录和系统网络所需的变量。
// AGY_HOME：Antigravity CLI（Gemini）。agy 的 Google 登录存在 HOME 下 / 系统钥匙串里，GEMINI_API_KEY、GOOGLE_* 这类按 Key 计费的变量一律不带。
export function peerEnv(source: NodeJS.ProcessEnv, profile: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME' | 'AGY_HOME'): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [profile, 'PATH', 'HOME', 'USER', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA',
      'TEMP', 'TMP', 'TMPDIR', 'LANG', 'PATHEXT', 'ComSpec', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
      'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'])
    if (source[k]) env[k] = source[k];
  // agy 没登录时会想开浏览器：协作进程里不开
  if (profile === 'AGY_HOME') env.NO_BROWSER = 'true';
  return env;
}
