import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the build can be hosted under any folder.
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
