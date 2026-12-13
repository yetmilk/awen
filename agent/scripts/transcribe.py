# 旁白转文字（agent/src/video.ts 调用，用 agent/.local/whisper/venv 里的 Python 跑）：
#   python -I transcribe.py --wav 声音.wav --models 模型目录 [--model small] [--prompt 专用词提示]   转一个
#   python -I transcribe.py --serve --models 模型目录 [--model small]   常驻：模型只加载一次（省 1~2 秒冷启动），
#     先输出一行 {"ready": true}，之后每从 stdin 读一行 {"wav": ..., "prompt": ...} 输出一行结果（出错是 {"error": ...}）
# 输入：16kHz 单声道 16 位 wav（agent 用 ffmpeg 转好）。只在本机识别，不联网（模型已由 setup-whisper 下载好）。
# 输出（stdout 最后一行）：{"segments": [{"start": 秒, "end": 秒, "text": "..."}], "speech": 有声秒数}
import argparse
import json
import os
import re
import sys
import wave


# whisper 在只有背景声（游戏、音乐、按键）时常编出的话：多来自视频字幕网站的署名和片尾
HALLUCINATION = re.compile(
    r'字幕|by\s*索兰娅|索兰娅|请不吝点赞|点赞|订阅|转发|打赏|明镜|栏目|感谢观看|謝謝觀看|谢谢观看|下期再见|Amara\.org|优优独播剧场|YoYo Television',
    re.I,
)


def hallucination(s, text: str) -> bool:
    """像是编出来的：模型自己觉得多半没人说话、把握很低，或者是常见的编造句"""
    if s.no_speech_prob > 0.6 and s.avg_logprob < -0.5:
        return True
    if s.avg_logprob < -1.2:
        return True
    return len(text) <= 30 and bool(HALLUCINATION.search(text))


def load(a):
    from faster_whisper import WhisperModel

    return WhisperModel(a.model, device='cpu', compute_type='int8', download_root=a.models, cpu_threads=min(8, os.cpu_count() or 4), local_files_only=True)


def run(model, wav_path: str, language: str, prompt: str) -> dict:
    import numpy as np

    with wave.open(wav_path) as w:
        if w.getframerate() != 16000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError('需要 16kHz 单声道 16 位 wav')
        audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    segs, info = model.transcribe(
        audio,
        language=language,
        vad_filter=True,  # 没人说话的地方跳过（录屏常常只有系统声音，不跳会编出字来）
        beam_size=5,
        initial_prompt=prompt or None,
        condition_on_previous_text=False,
        word_timestamps=True,  # 句子的起止按第一个 / 最后一个字算（不按字算时会对齐到整秒、跨过前面的静音）
    )
    out = []
    for s in segs:
        text = s.text.strip()
        if not text or hallucination(s, text):
            continue
        words = [w for w in (s.words or []) if w.word.strip()]
        start, end = (words[0].start, words[-1].end) if words else (s.start, s.end)
        out.append({'start': round(start, 2), 'end': round(end, 2), 'text': text})
    return {'segments': out, 'speech': round(info.duration_after_vad, 2)}


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--wav')
    ap.add_argument('--models', required=True)
    ap.add_argument('--model', default='small')
    ap.add_argument('--language', default='zh')
    ap.add_argument('--prompt', default='')
    ap.add_argument('--serve', action='store_true')
    a = ap.parse_args()

    model = load(a)
    if not a.serve:
        if not a.wav:
            raise SystemExit('要 --wav 或 --serve')
        emit(run(model, a.wav, a.language, a.prompt))
        return
    emit({'ready': True})
    # 按 UTF-8 读（-I 会忽略 PYTHONIOENCODING，中文 Windows 默认按 GBK 解码，专用词提示会变成乱码）
    for raw in sys.stdin.buffer:
        line = raw.decode('utf-8', 'replace').strip()
        if not line:
            continue
        try:
            job = json.loads(line)
            emit(run(model, job['wav'], job.get('language') or a.language, job.get('prompt') or ''))
        except Exception as e:  # 一个出错不影响后面的
            emit({'error': str(e) or type(e).__name__})


if __name__ == '__main__':
    main()