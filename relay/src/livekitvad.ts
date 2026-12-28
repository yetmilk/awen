/**
 * LiveKit 实时通话轻量神经网络 VAD（Silero VAD v5 ONNX，单线程执行适配 1 vCPU）。
 * 惰性加载 onnxruntime-node：未通话时零内存占用；若模型未就绪则自动退化为自适应能量 VAD。
 */
import fs from 'node:fs';
import path from 'node:path';

export const SILERO_SAMPLE_RATE = 16000;
export const SILERO_FRAME_SAMPLES = 512; // 32ms @ 16kHz
const CONTEXT_SAMPLES = 64; // Silero VAD v5 context window for 16kHz

export interface VadDetector {
  mode: string;
  reset(): void;
  processFrame512(int16: Int16Array): Promise<number>;
}

interface LoadedModel {
  ort: typeof import('onnxruntime-node');
  session: import('onnxruntime-node').InferenceSession;
  mode: string;
}

let cachedPath = '';
let cachedPromise: Promise<LoadedModel | null> | null = null;
let lastMode = 'unloaded';

export function getLiveKitVadMode(): string {
  return lastMode;
}

async function loadSileroSession(modelPath?: string): Promise<LoadedModel | null> {
  const resolved = modelPath ? path.resolve(modelPath) : '';
  if (cachedPromise && cachedPath === resolved) return cachedPromise;
  cachedPath = resolved;
  cachedPromise = (async () => {
    if (!resolved || !fs.existsSync(resolved)) {
      lastMode = 'energy-fallback';
      return null;
    }
    const ort = await import('onnxruntime-node');
    const session = await ort.InferenceSession.create(resolved, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      executionMode: 'sequential',
      enableCpuMemArena: false,
      enableMemPattern: false,
      graphOptimizationLevel: 'all',
    });
    lastMode = `silero-v5-onnx (${path.basename(resolved)})`;
    return { ort, session, mode: lastMode };
  })().catch((err) => {
    console.warn('[livekit-vad] Silero ONNX 加载失败，降级为自适应能量 VAD:', (err as Error)?.message || err);
    lastMode = 'energy-fallback';
    return null;
  });
  return cachedPromise;
}

export async function createVadDetector(modelPath?: string): Promise<VadDetector> {
  const loaded = await loadSileroSession(modelPath);

  if (!loaded) {
    let noiseFloor = 0.008;
    return {
      mode: 'energy-fallback',
      reset() {
        noiseFloor = 0.008;
      },
      async processFrame512(int16: Int16Array): Promise<number> {
        let sumSq = 0;
        for (let i = 0; i < int16.length; i++) {
          const s = int16[i] / 32768;
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, int16.length));
        if (rms < noiseFloor * 1.8) {
          noiseFloor = noiseFloor * 0.95 + rms * 0.05;
        }
        const ratio = rms / Math.max(0.006, noiseFloor * 2.6);
        return Math.max(0, Math.min(1, (ratio - 0.5) / 1.5));
      },
    };
  }

  const { ort, session } = loaded;
  const isV5 = session.inputNames.includes('state');
  let stateData = new Float32Array(2 * 1 * 128);
  let hData = new Float32Array(2 * 1 * 64);
  let cData = new Float32Array(2 * 1 * 64);
  let context = new Float32Array(CONTEXT_SAMPLES);
  const srTensor = new ort.Tensor('int64', BigInt64Array.from([BigInt(SILERO_SAMPLE_RATE)]), [1]);

  return {
    mode: isV5 ? 'silero-v5-onnx' : 'silero-v4-onnx',
    reset() {
      stateData.fill(0);
      hData.fill(0);
      cData.fill(0);
      context.fill(0);
    },
    async processFrame512(int16: Int16Array): Promise<number> {
      if (isV5) {
        const input = new Float32Array(CONTEXT_SAMPLES + SILERO_FRAME_SAMPLES);
        input.set(context, 0);
        for (let i = 0; i < SILERO_FRAME_SAMPLES; i++) {
          input[CONTEXT_SAMPLES + i] = int16[i] / 32768;
        }
        context.set(input.subarray(SILERO_FRAME_SAMPLES));
        const out = await session.run({
          input: new ort.Tensor('float32', input, [1, CONTEXT_SAMPLES + SILERO_FRAME_SAMPLES]),
          state: new ort.Tensor('float32', stateData, [2, 1, 128]),
          sr: srTensor,
        });
        stateData = new Float32Array(out.stateN.data as Float32Array);
        return Number((out.output.data as Float32Array)[0] ?? 0);
      } else {
        const input = new Float32Array(SILERO_FRAME_SAMPLES);
        for (let i = 0; i < SILERO_FRAME_SAMPLES; i++) {
          input[i] = int16[i] / 32768;
        }
        const out = await session.run({
          input: new ort.Tensor('float32', input, [1, SILERO_FRAME_SAMPLES]),
          h: new ort.Tensor('float32', hData, [2, 1, 64]),
          c: new ort.Tensor('float32', cData, [2, 1, 64]),
          sr: srTensor,
        });
        hData = new Float32Array(out.hn.data as Float32Array);
        cData = new Float32Array(out.cn.data as Float32Array);
        return Number((out.output.data as Float32Array)[0] ?? 0);
      }
    },
  };
}
