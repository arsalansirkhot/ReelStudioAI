// Cuts the person out of the first seconds, so the hook's words can stand behind them. Runs on the phone, in the
// background, with Robust Video Matting: the same model as the desktop app.
import * as ort from './vendor/ort.wasm.min.mjs';

ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
let session, memory = null;
const one = (v) => new ort.Tensor('float32', Float32Array.of(v), [1]);

/** data: {first, w, h, pixels (RGBA)}. Answers with how much of each point is the person, 0 to 255. Frames go in order. */
onmessage = async ({ data: { first, w, h, pixels } }) => {
  try {
    session ??= await ort.InferenceSession.create(await (await fetch('./vendor/person.onnx')).arrayBuffer(), { executionProviders: ['wasm'] });
    if (first || !memory) memory = [0, 0, 0, 0].map(() => new ort.Tensor('float32', new Float32Array(1), [1, 1, 1, 1]));
    const n = w * h, x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = pixels[4 * i + c] / 255;
    const [r1i, r2i, r3i, r4i] = memory;
    const out = await session.run({ src: new ort.Tensor('float32', x, [1, 3, h, w]), r1i, r2i, r3i, r4i, downsample_ratio: one(0.5) }, ['pha', 'r1o', 'r2o', 'r3o', 'r4o']);
    memory = [out.r1o, out.r2o, out.r3o, out.r4o];
    const alpha = Uint8ClampedArray.from(out.pha.data, (v) => v * 255);
    postMessage({ alpha }, [alpha.buffer]);
  } catch (e) { postMessage({ error: String(e?.message || e) }); }
};
