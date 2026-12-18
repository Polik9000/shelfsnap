import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Relative base so the build works from any sub-path (e.g. GitHub Pages /shelfsnap/).
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [preact()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: { main: 'index.html', bench: 'bench.html' } },
  },
  server: { host: true },
});
