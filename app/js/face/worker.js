// Finds a face in a small picture, off the main thread (for gaze.js).
// Messages in:  { id, type: 'load', model: ArrayBuffer }
//               { id, type: 'find', rgba: Uint8ClampedArray (128 x 128 x 4) }
// Messages out: { id, ok, face?: { score, x, y, size } (0..1 of the picture), error? }

import * as ort from '../../vendor/onnxruntime-web-1.31.1/ort.wasm.min.mjs';

ort.env.wasm.numThreads = 1; // threads need a cross-origin isolated page
ort.env.wasm.wasmPaths = new URL('../../vendor/onnxruntime-web-1.31.1/', import.meta.url).href;

const SIZE = 128;
let session = null;

// BlazeFace's 896 anchor points: a 16x16 grid with 2 per cell, then an 8x8
// grid with 6 per cell.
const ANCHORS = (() => {
  const out = [];
  for (const [stride, per] of [[8, 2], [16, 6]]) {
    const n = SIZE / stride;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let k = 0; k < per; k++) out.push([(x + 0.5) / n, (y + 0.5) / n]);
  }
  return out;
})();

export function decode(regressors, scores) {
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < ANCHORS.length; i++) {
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      best = i;
    }
  }
  const score = 1 / (1 + Math.exp(-Math.max(-80, Math.min(80, bestScore))));
  const r = best * 16;
  return {
    score,
    x: regressors[r] / SIZE + ANCHORS[best][0],
    y: regressors[r + 1] / SIZE + ANCHORS[best][1],
    size: Math.max(regressors[r + 2], regressors[r + 3]) / SIZE,
  };
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') {
      if (!session) session = await ort.InferenceSession.create(new Uint8Array(e.data.model), { executionProviders: ['wasm'] });
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'find') {
      if (!session) throw new Error('The face model is not loaded yet.');
      const px = e.data.rgba;
      const input = new Float32Array(3 * SIZE * SIZE);
      for (let i = 0; i < SIZE * SIZE; i++) {
        input[i] = px[i * 4] / 127.5 - 1;
        input[SIZE * SIZE + i] = px[i * 4 + 1] / 127.5 - 1;
        input[2 * SIZE * SIZE + i] = px[i * 4 + 2] / 127.5 - 1;
      }
      const out = await session.run({ input: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
      self.postMessage({ id, ok: true, face: decode(out.regressors.data, out.classificators.data) });
      return;
    }
    throw new Error(`unknown message ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message || String(err) });
  }
};
