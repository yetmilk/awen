# 装旁白转文字（Windows）：在 agent 目录下运行  powershell -ExecutionPolicy Bypass -File scripts\setup-whisper.ps1
# 装到 agent\.local\whisper\（不进 git）：Python 虚拟环境 + faster-whisper（约 300MB）+ small 模型（约 470MB）。
# 需要 Python 3.9 以上（python 命令能用）。下载模型很慢或失败时，可以先设镜像再跑：$env:HF_ENDPOINT = 'https://hf-mirror.com'
# 装好后重启 Awen 电脑端（或等空闲重启）即可，上传视频时自动转文字。
$ErrorActionPreference = 'Stop'
$agent = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $agent '.local\whisper'
if (Test-Path (Join-Path $agent 'agent.mjs')) { $dir = Join-Path $HOME '.awen\whisper' }
$py = Join-Path $dir 'venv\Scripts\python.exe'
New-Item -ItemType Directory -Force $dir | Out-Null

if (-not (Test-Path $py)) {
  $sys = (Get-Command python -ErrorAction SilentlyContinue).Source
  if (-not $sys) { throw '没找到 python：先装 Python 3.9 以上（https://www.python.org/downloads/，安装时勾选 Add to PATH）' }
  & $sys -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)"
  if ($LASTEXITCODE -ne 0) { throw 'Python 版本太旧，需要 3.9 以上' }
  Write-Host '创建虚拟环境...'
  & $sys -m venv (Join-Path $dir 'venv')
}
Write-Host '安装 faster-whisper...'
& $py -m pip install --disable-pip-version-check -q 'faster-whisper==1.2.1'
if ($LASTEXITCODE -ne 0) { throw 'pip 安装失败' }

Write-Host '下载 small 模型（约 470MB，可能要几分钟）...'
$env:HF_HUB_DISABLE_XET = '1'
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'
$models = Join-Path $dir 'models'
& $py -I -c "import sys; from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root=sys.argv[1]); print('模型就绪')" $models
if ($LASTEXITCODE -ne 0) { throw '模型下载失败（可设 HF_ENDPOINT 镜像后重试）' }
Write-Host "装好了：$dir"
