#!/bin/sh
# 装旁白转文字（macOS / Linux）：在 agent 目录下运行  sh scripts/setup-whisper.sh
# 装到 agent/.local/whisper/（不进 git）：Python 虚拟环境 + faster-whisper（约 300MB）+ small 模型（约 470MB）。
# 需要 python3（3.9 以上）和 ffmpeg（截帧也要用；macOS：brew install ffmpeg）。
# 下载模型很慢或失败时，可以先设镜像再跑：HF_ENDPOINT=https://hf-mirror.com sh scripts/setup-whisper.sh
# 装好后重启 Awen 电脑端即可，上传视频时自动转文字。
set -e
agent="$(cd "$(dirname "$0")/.." && pwd)"
# 安装包版（旁边有 agent.mjs）的程序目录会随更新换掉，装到 ~/.awen/whisper
if [ -f "$agent/agent.mjs" ]; then dir="$HOME/.awen/whisper"; else dir="$agent/.local/whisper"; fi
py="$dir/venv/bin/python"
mkdir -p "$dir"

command -v ffmpeg >/dev/null 2>&1 || echo '提醒：没找到 ffmpeg，截帧和取声音都要用（macOS：brew install ffmpeg）'

if [ ! -x "$py" ]; then
  command -v python3 >/dev/null 2>&1 || { echo '没找到 python3：先装 Python 3.9 以上（macOS：brew install python）'; exit 1; }
  python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo 'Python 版本太旧，需要 3.9 以上'; exit 1; }
  echo '创建虚拟环境...'
  python3 -m venv "$dir/venv"
fi
echo '安装 faster-whisper...'
"$py" -m pip install --disable-pip-version-check -q 'faster-whisper==1.2.1'

echo '下载 small 模型（约 470MB，可能要几分钟）...'
HF_HUB_DISABLE_XET=1 "$py" -I -c "import sys; from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root=sys.argv[1]); print('模型就绪')" "$dir/models"
echo "装好了：$dir"
