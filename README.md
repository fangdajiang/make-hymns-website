# 圣诗工坊官网（make-hymns-website）

传统圣诗风格的单页官网，展示如何由「伴奏音频 + 歌谱图片」制作带人声的圣诗音频（`MP3`）与简谱字幕视频（`MP4`）。

## 项目结构

- `index.html`：单页内容结构（首屏对照、三首精选示例试听、四大核心特点、四步制作流程与原谱放大灯箱）
- `src/styles.css`：传统圣诗本美学样式（宣纸底色、酒红主色、古铜金细线、深色视频展映区与窄屏自适应）
- `src/main.ts`：可拖动音频播放器、同进度多版本无缝切换、全局音视频互斥、高清原谱灯箱
- `worker/index.ts`：Cloudflare Worker，负责拦截 `/media/*` 并为 `MP3` / `MP4` 提供标准 HTTP `Range`（`206 Partial Content` + `Accept-Ranges: bytes`）分片响应，确保各浏览器拖动进度条稳定生效
- `public/media/`：压缩优化后的 WebP 歌谱与封面、96–112 kbps 立体声 MP3 与 720p faststart MP4
- `wrangler.jsonc`：Cloudflare Workers + Static Assets 部署配置

## 本地开发与校验

```bash
npm install
npm run dev      # 开发预览
npm run check    # 前端与 Worker TypeScript 类型检查
npm run build    # 构建静态产物至 dist/
```

## 部署到 Cloudflare

站点已绑定自定义二级域名：`https://sing.fearlesschurch.help`（见 `wrangler.jsonc` 中的 `routes` 配置）。

```bash
npm run build && npx wrangler deploy
```

也可直接运行 `npm run deploy`。
