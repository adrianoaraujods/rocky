import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: ['@rocky/core'],
  },
  build: {
    outDir: 'dist/app',
    emptyOutDir: true,
  },
});