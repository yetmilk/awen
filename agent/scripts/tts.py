# 朗读（agent/src/voicetts.ts 调用，用 setup-tts 装的虚拟环境里的 Python 跑）：免费的本机神经网络音色（默认 Kokoro v1.1 中英 zf_001，向下兼容 MeloTTS），不联网。
#   python -I tts.py --serve --model-dir 模型目录   常驻：加载并预热后输出一行 {"ready": true, ...}，
#     之后每从 stdin 读一行 {"text": ..., "out": wav 路径, "speed": 1.0, "sid": 3} 输出一行 {"ok": true, "seconds": 时长}（出错是 {"error": ...}）
import argparse
import json
import os
import re
import sys
import wave

# 全大写技术缩写：防止 OOV 吞词或被英文词典当普通单词读歪（如 MR 读成 Mister、OS 读成 oss）
SPELL_ACRONYMS = {
    'MR', 'OS', 'PR', 'API', 'SDK', 'TTS', 'ASR', 'UI', 'UX', 'URL',
    'CPU', 'GPU', 'CSS', 'HTML', 'JSON', 'HTTP', 'HTTPS', 'SSH', 'SQL',
    'CLI', 'DNS', 'VPN', 'VPS', 'CDN', 'FPS', 'RTF', 'WAV', 'MP3', 'PNG',
    'JPG', 'SVG', 'PDF', 'CSV', 'DMG', 'APK', 'IPA', 'MCP', 'LLM', 'RAM',
    'SSD', 'USB', 'IP', 'ID', 'QA', 'PM', 'VIP',
}
EN_WORD_RE = re.compile(r'[A-Za-z]+')
ZH_EN_BOUNDARY_1 = re.compile(r'([\u4e00-\u9fff])([A-Za-z])')
ZH_EN_BOUNDARY_2 = re.compile(r'([A-Za-z])([\u4e00-\u9fff])')


def detect_engine(model_dir: str, engine: str) -> str:
    if engine != 'auto':
        return engine
    if os.path.exists(os.path.join(model_dir, 'voices.bin')):
        return 'kokoro'
    return 'melo'


def load_en_lexicon(model_dir: str) -> set:
    words = set()
    for name in ('lexicon-us-en.txt', 'lexicon-gb-en.txt'):
        p = os.path.join(model_dir, name)
        if not os.path.exists(p):
            continue
        with open(p, 'r', encoding='utf-8', errors='ignore') as f:
            for line in f:
                sp = line.find(' ')
                if sp > 0:
                    words.add(line[:sp].lower())
    return words


def normalize_en_for_kokoro(text: str, en_words: set) -> str:
    if not en_words:
        return text

    def fix_piece(piece: str) -> str:
        if piece in SPELL_ACRONYMS:
            return ' '.join(piece)
        low = piece.lower()
        if low in en_words:
            return piece
        if piece.isupper() and 2 <= len(piece) <= 6:
            return ' '.join(piece)
        return piece

    def repl(m: re.Match) -> str:
        w = m.group(0)
        if w in SPELL_ACRONYMS:
            return ' '.join(w)
        if w.lower() in en_words:
            return w
        # 拆开不在词典里的驼峰/大小写拼接词（如 TestFlight -> Test Flight、iPhone -> i Phone、macOS -> mac OS）
        split = re.sub(r'([a-z])([A-Z])', r'\1 \2', w)
        split = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1 \2', split)
        parts = [fix_piece(p) for p in split.split(' ') if p]
        return ' '.join(parts)

    out = EN_WORD_RE.sub(repl, text)
    out = ZH_EN_BOUNDARY_1.sub(r'\1 \2', out)
    out = ZH_EN_BOUNDARY_2.sub(r'\1 \2', out)
    return out


def trim_silence(samples, sr: int, threshold: float = 0.004, pad_head_ms: int = 15, pad_tail_ms: int = 25):
    import numpy as np

    if len(samples) == 0:
        return samples
    nz = np.flatnonzero(np.abs(samples) > threshold)
    if len(nz) == 0:
        return samples[: int(sr * 0.08)]
    pad_head = int(sr * pad_head_ms / 1000)
    pad_tail = int(sr * pad_tail_ms / 1000)
    start = max(0, int(nz[0]) - pad_head)
    end = min(len(samples), int(nz[-1]) + 1 + pad_tail)
    out = samples[start:end].copy()
    # 轻微首尾淡入淡出（5ms），避免拼接处产生咔哒声
    fade = min(int(sr * 0.005), len(out) // 4)
    if fade > 1:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        out[:fade] *= ramp
        out[-fade:] *= ramp[::-1]
    return out


def load(d: str, threads: int, engine: str):
    import sherpa_onnx

    eng = detect_engine(d, engine)
    if eng == 'kokoro':
        model_file = os.path.join(d, 'model.onnx')
        if not os.path.exists(model_file):
            model_file = os.path.join(d, 'model.int8.onnx')
        lex = ','.join(os.path.join(d, n) for n in ('lexicon-us-en.txt', 'lexicon-zh.txt') if os.path.exists(os.path.join(d, n)))
        fsts = ','.join(os.path.join(d, n) for n in ('date-zh.fst', 'phone-zh.fst', 'number-zh.fst') if os.path.exists(os.path.join(d, n)))
        data_dir = os.path.join(d, 'espeak-ng-data') if os.path.isdir(os.path.join(d, 'espeak-ng-data')) else ''
        dict_dir = os.path.join(d, 'dict') if os.path.isdir(os.path.join(d, 'dict')) else ''
        cfg = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                    model=model_file,
                    voices=os.path.join(d, 'voices.bin'),
                    tokens=os.path.join(d, 'tokens.txt'),
                    data_dir=data_dir,
                    dict_dir=dict_dir,
                    lexicon=lex,
                ),
                num_threads=threads,
                provider='cpu',
            ),
            rule_fsts=fsts,
            max_num_sentences=1,
        )
        return sherpa_onnx.OfflineTts(cfg), eng, load_en_lexicon(d)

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
    return sherpa_onnx.OfflineTts(cfg), eng, set()


def synth(tts, eng: str, en_words: set, text: str, out: str, speed: float, sid: int) -> dict:
    import numpy as np

    paras = [p.strip() for p in re.split(r'\n+', str(text or '')) if p.strip()]
    if not paras:
        raise ValueError('没有要读的字')
    chunks = []
    sr = tts.sample_rate
    para_gap = np.zeros(int(sr * 0.35), dtype=np.float32)
    for idx, para in enumerate(paras):
        seg = normalize_en_for_kokoro(para, en_words) if eng == 'kokoro' else para
        a = tts.generate(seg, sid=sid, speed=speed)
        sr = a.sample_rate or sr
        s = np.clip(np.asarray(a.samples, dtype=np.float32), -1.0, 1.0)
        s = trim_silence(s, sr)
        if len(s) == 0:
            continue
        if chunks:
            chunks.append(para_gap)
        chunks.append(s)
    if not chunks:
        raise ValueError('没合成出声音')
    merged = chunks[0] if len(chunks) == 1 else np.concatenate(chunks)
    with wave.open(out, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((merged * 32767).astype(np.int16).tobytes())
    return {'ok': True, 'seconds': round(len(merged) / max(1, sr), 2), 'sampleRate': sr}


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--model-dir', required=True)
    ap.add_argument('--engine', default='auto', choices=('auto', 'kokoro', 'melo'))
    ap.add_argument('--sid', type=int, default=-1)
    ap.add_argument('--threads', type=int, default=min(8, os.cpu_count() or 4))
    ap.add_argument('--serve', action='store_true')
    ap.add_argument('--no-warmup', action='store_true')
    ap.add_argument('--text')
    ap.add_argument('--out')
    a = ap.parse_args()
    tts, eng, en_words = load(a.model_dir, a.threads, a.engine)
    default_sid = a.sid if a.sid >= 0 else (3 if eng == 'kokoro' else 0)
    if not a.serve:
        emit(synth(tts, eng, en_words, a.text or '你好', a.out or 'out.wav', 1.0, default_sid))
        return
    if not a.no_warmup:
        try:
            tts.generate('你好。', sid=default_sid, speed=1.0)
        except Exception:
            pass
    emit({'ready': True, 'engine': eng, 'sid': default_sid, 'sampleRate': tts.sample_rate})
    for raw in sys.stdin.buffer:
        line = raw.decode('utf-8', 'replace').strip()
        if not line:
            continue
        try:
            job = json.loads(line)
            sid = int(job['sid']) if job.get('sid') is not None else default_sid
            emit(synth(tts, eng, en_words, job['text'], job['out'], float(job.get('speed') or 1.0), sid))
        except Exception as e:  # 一个出错不影响后面的
            emit({'error': str(e) or type(e).__name__})


if __name__ == '__main__':
    main()
