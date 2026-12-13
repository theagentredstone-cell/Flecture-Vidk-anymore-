// Runs the voice-ID model off the main thread, so audio never stutters.
// Messages in:  { id, type: 'load', model: ArrayBuffer }
//               { id, type: 'embed', pcm: Int16Array (16 kHz) }
// Messages out: { id, ok, embedding?: Float32Array (192, length 1), error? }

import * as ort from '../../vendor/onnxruntime-web-1.31.1/ort.wasm.min.mjs';
import { fbank, int16ToFloat } from './fbank.js';

ort.env.wasm.numThreads = 1; // threads need a cross-origin isolated page
ort.env.wasm.wasmPaths = new URL('../../vendor/onnxruntime-web-1.31.1/', import.meta.url).href;

const MIN_FRAMES = 50; // half a second of audio

let session = null;

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') {
      if (!session) session = await ort.InferenceSession.create(new Uint8Array(e.data.model), { executionProviders: ['wasm'] });
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'embed') {
      if (!session) throw new Error('The voice model is not loaded yet.');
      const { data, frames } = fbank(int16ToFloat(e.data.pcm));
      if (frames < MIN_FRAMES) throw new Error('Not enough audio.');
      const out = await session.run({ x: new ort.Tensor('float32', data, [1, frames, 80]) });
      const raw = out.embedding.data;
      let norm = 0;
      for (let i = 0; i < raw.length; i++) norm += raw[i] * raw[i];
      norm = Math.sqrt(norm) || 1;
      const embedding = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) embedding[i] = raw[i] / norm;
      self.postMessage({ id, ok: true, embedding }, [embedding.buffer]);
      return;
    }
    throw new Error(`unknown message ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message || String(err) });
  }
};
