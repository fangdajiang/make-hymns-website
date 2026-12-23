import { defineConfig } from 'vite';

// 静态单页构建配置，输出至 dist/ 供 Cloudflare Workers Static Assets 部署
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 4096,
  },
});
