import { defineConfig, type Plugin } from 'vite';
import { cpSync, createReadStream, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const wasmSrc = resolve(import.meta.dirname, 'node_modules/@mediapipe/tasks-vision/wasm');
const WASM_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm'];

function visionWasm(): Plugin {
  return {
    name: 'vision-wasm',
    configureServer(server) {
      server.middlewares.use('/mediapipe/wasm', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        if (!WASM_FILES.includes(name)) return next();
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        createReadStream(resolve(wasmSrc, name)).pipe(res);
      });
    },
    closeBundle() {
      const out = resolve(import.meta.dirname, 'dist/mediapipe/wasm');
      mkdirSync(out, { recursive: true });
      for (const f of WASM_FILES) if (existsSync(resolve(wasmSrc, f))) cpSync(resolve(wasmSrc, f), resolve(out, f));
    },
  };
}

export default defineConfig({
  plugins: [visionWasm()],
  base: './',
  build: { outDir: 'dist', chunkSizeWarningLimit: 1200 },
});
