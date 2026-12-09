import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';

// Cloudflare 플러그인이 개발 중에도 Worker·Durable Object·R2를 로컬에서 그대로 실행해 줘요.
export default defineConfig({
  plugins: [react(), cloudflare()],
});
