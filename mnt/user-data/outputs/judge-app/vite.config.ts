import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // 백엔드 한 서비스에서 함께 서빙한다. 도메인이 하나면 CORS도 PWA 범위도 단순해진다.
  base: '/judge/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:3100', changeOrigin: true } },
  },
  build: { outDir: '../server/public/judge', emptyOutDir: true, sourcemap: true },
});
