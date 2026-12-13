; Windows 安装器（electron-builder NSIS）的自定义部分，package.json 的 build.nsis.include 引入。
;
; 安装器会把自己拷一份到 %LOCALAPPDATA%\errand-desktop-updater\installer.exe（约 120MB，给 electron-updater 做差量更新用；
; 我们不用 electron-updater，见 src/appupdater.js），默认卸载时不删，卸完留下这个大文件。
; 这里在真正卸载时删掉它。覆盖安装 / 升级时，新安装器调用旧卸载器总会带 --updated（isUpdated 为真），
; 那时跳过，免得删掉新安装器刚存的文件。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; 和安装时一样，按当前用户的 LOCALAPPDATA 找。目录名 = package.json 的 name + "-updater"（改了 name 这里要跟着改）
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    Delete "$LOCALAPPDATA\errand-desktop-updater\installer.exe"
    ; 只删空目录（不带 /r）：万一里面还有别的东西就留着
    RMDir "$LOCALAPPDATA\errand-desktop-updater"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endIf}
!macroend
