#!/bin/sh
# 装朗读用的本机自然音色（macOS / Linux）：在 agent 目录下运行  sh scripts/setup-tts.sh
# 装到 ~/.awen/tts/（不在项目目录里，不进 git；可用 AWEN_TTS_DIR 换位置）：Python 虚拟环境 + sherpa-onnx（约 30MB）
# + Kokoro v1.1 中英音色（约 348MB，免费、不联网合成，Apache-2.0 许可，默认音色 zf_001 / sid=3，可用 AWEN_TTS_SID 切换）。
# 需要 python3（3.9 以上）；装好后重启 Awen 电脑端即可；没装时朗读用手机 / 浏览器自带的声音。
set -e
dir="${AWEN_TTS_DIR:-$HOME/.awen/tts}"
py="$dir/venv/bin/python"
model="$dir/kokoro-multi-lang-v1_1"
sid="${AWEN_TTS_SID:-3}"
mkdir -p "$dir"
if [ ! -x "$py" ]; then
  command -v python3 >/dev/null 2>&1 || { echo '没找到 python3：先装 Python 3.9 以上（macOS：brew install python）'; exit 1; }
  python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo 'Python 版本太旧，需要 3.9 以上'; exit 1; }
  echo '创建虚拟环境...'
  python3 -m venv "$dir/venv"
fi
echo '安装 sherpa-onnx...'
"$py" -m pip install --disable-pip-version-check -q 'sherpa-onnx==2.0.4' numpy
if [ ! -f "$model/model.onnx" ] || [ ! -f "$model/voices.bin" ] || [ ! -f "$model/tokens.txt" ]; then
  echo '下载 Kokoro v1.1 中英音色（约 348MB，可能要几分钟）...'
  url="${AWEN_TTS_MODEL_URL:-https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2}"
  curl -fL --retry 3 -o "$dir/model.tar.bz2" "$url"
  tar xjf "$dir/model.tar.bz2" -C "$dir"
  rm -f "$dir/model.tar.bz2"
fi
"$py" -I "$(cd "$(dirname "$0")" && pwd)/tts.py" --model-dir "$model" --engine kokoro --sid "$sid" --text '装好了' --out "$dir/check.wav" >/dev/null
echo "装好了：$dir（Kokoro v1.1，sid=$sid）"
