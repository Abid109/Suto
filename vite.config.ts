import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';

// The Rust crypto (matrix-sdk-crypto-wasm) ships a .wasm file. It must not be
// pre-bundled by esbuild, and needs top-level await support for old WebViews.
export default defineConfig({
  plugins: [react(), wasm(), topLevelAwait()],
  optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
  worker: { format: 'es', plugins: () => [wasm(), topLevelAwait()] },
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 6000 },
  define: { global: 'globalThis' },
});
