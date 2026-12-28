# 装朗读用的本机自然音色（Windows）：在 agent 目录下运行  powershell -ExecutionPolicy Bypass -File scripts\setup-tts.ps1
# 装到 %USERPROFILE%\.awen\tts\（不在项目目录里；可用 AWEN_TTS_DIR 换位置）：Python 虚拟环境 + sherpa-onnx + Kokoro v1.1 中英音色（约 348MB，免费、不联网，默认 zf_001 / sid=3）。
# 装好后重启 Awen 电脑端即可；没装时朗读用手机 / 浏览器自带的声音。
$ErrorActionPreference = 'Stop'
$dir = if ($env:AWEN_TTS_DIR) { $env:AWEN_TTS_DIR } else { Join-Path $env:USERPROFILE '.awen\tts' }
$py = Join-Path $dir 'venv\Scripts\python.exe'
$model = Join-Path $dir 'kokoro-multi-lang-v1_1'
$sid = if ($env:AWEN_TTS_SID) { $env:AWEN_TTS_SID } else { '3' }
New-Item -ItemType Directory -Force $dir | Out-Null
if (-not (Test-Path $py)) {
  $sys = (Get-Command python -ErrorAction SilentlyContinue).Source
  if (-not $sys) { throw '没找到 python：先装 Python 3.9 以上（安装时勾选 Add to PATH）' }
  Write-Host '创建虚拟环境...'
  & $sys -m venv (Join-Path $dir 'venv')
}
Write-Host '安装 sherpa-onnx...'
& $py -m pip install --disable-pip-version-check -q 'sherpa-onnx==2.0.4' numpy
if ($LASTEXITCODE -ne 0) { throw 'pip 安装失败' }
if (-not ((Test-Path (Join-Path $model 'model.onnx')) -and (Test-Path (Join-Path $model 'voices.bin')))) {
  Write-Host '下载 Kokoro v1.1 中英音色（约 348MB，可能要几分钟）...'
  $url = if ($env:AWEN_TTS_MODEL_URL) { $env:AWEN_TTS_MODEL_URL } else { 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2' }
  $tar = Join-Path $dir 'model.tar.bz2'
  Invoke-WebRequest $url -OutFile $tar
  tar xjf $tar -C $dir
  if ($LASTEXITCODE -ne 0) { throw '解压失败' }
  Remove-Item $tar
}
& $py -I (Join-Path $PSScriptRoot 'tts.py') --model-dir $model --engine kokoro --sid $sid --text '装好了' --out (Join-Path $dir 'check.wav') | Out-Null
if ($LASTEXITCODE -ne 0) { throw '试合成失败' }
Write-Host "装好了：$dir（Kokoro v1.1，sid=$sid）"
