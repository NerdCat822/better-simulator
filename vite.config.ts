import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base를 상대 경로로 두어 GitHub Pages 같은 하위 경로에서도 그대로 열린다.
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});
