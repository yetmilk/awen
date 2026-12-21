# 朗读（agent/src/voicetts.ts 调用，用 setup-tts 装的虚拟环境里的 Python 跑）：免费的本机神经网络音色（MeloTTS 中英，sherpa-onnx），不联网。
#   python -I tts.py --serve --model-dir 模型目录   常驻：先输出一行 {"ready": true}，
#     之后每从 stdin 读一行 {"text": ..., "out": wav 路径, "speed": 1.0, "sid": 0} 输出一行 {"ok": true, "seconds": 时长}（出错是 {"error": ...}）
import argparse
import json
import os
import sys
import wave


def load(d: str, threads: int):
    import sherpa_onnx

    fsts = ','.join(os.path.join(d, n) for n in ('date.fst', 'phone.fst', 'number.fst', 'new_heteronym.fst') if os.path.exists(os.path.join(d, n)))
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                model=os.path.join(d, 'model.onnx'),
                lexicon=os.path.join(d, 'lexicon.txt'),
                tokens=os.path.join(d, 'tokens.txt'),
                dict_dir=os.path.join(d, 'dict'),
            ),
            num_threads=threads,
            provider='cpu',
        ),
        rule_fsts=fsts,
        max_num_sentences=1,
    )
    return sherpa_onnx.OfflineTts(cfg)


def synth(tts, text: str, out: str, speed: float, sid: int) -> dict:
    import numpy as np

    a = tts.generate(text, sid=sid, speed=speed)
    s = np.clip(np.asarray(a.samples, dtype=np.float32), -1, 1)
    with wave.open(out, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(a.sample_rate)
        w.writeframes((s * 32767).astype(np.int16).tobytes())
    return {'ok': True, 'seconds': round(len(s) / max(1, a.sample_rate), 2)}


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--model-dir', required=True)
    ap.add_argument('--threads', type=int, default=min(4, os.cpu_count() or 2))
    ap.add_argument('--serve', action='store_true')
    ap.add_argument('--text')
    ap.add_argument('--out')
    a = ap.parse_args()
    tts = load(a.model_dir, a.threads)
    if not a.serve:
        emit(synth(tts, a.text or '你好', a.out or 'out.wav', 1.0, 0))
        return
    emit({'ready': True})
    for raw in sys.stdin.buffer:
        line = raw.decode('utf-8', 'replace').strip()
        if not line:
            continue
        try:
            job = json.loads(line)
            emit(synth(tts, job['text'], job['out'], float(job.get('speed') or 1.0), int(job.get('sid') or 0)))
        except Exception as e:  # 一个出错不影响后面的
            emit({'error': str(e) or type(e).__name__})


if __name__ == '__main__':
    main()
