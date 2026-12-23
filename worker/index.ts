// Cloudflare Worker：为 /media/* 中的 MP3 / MP4 静态资源提供标准 HTTP Range（206）分片响应，
// 解决 Workers 纯静态资源默认返回 200 且缺少 Accept-Ranges 导致浏览器无法拖动进度条的问题。

interface AssetsFetcher {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
}

interface Env {
  ASSETS: AssetsFetcher;
}

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const STREAMABLE_MEDIA = /^\/media\/.+\.(mp3|mp4)$/i;

interface ByteRange {
  start: number;
  end: number;
}

// 按 RFC 9110 解析单一字节范围（支持 bytes=start-end、bytes=start-、bytes=-suffix）
function parseRange(header: string, total: number): ByteRange | 'invalid' | 'unsatisfiable' {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return 'invalid';

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return 'invalid';

  let start: number;
  let end: number;

  if (startStr === '') {
    // 后缀范围：bytes=-N
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? total - 1 : Math.min(Number(endStr), total - 1);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return 'invalid';
  }

  if (start < 0 || start >= total || start > end) {
    return 'unsatisfiable';
  }

  return { start, end };
}

function buildMediaHeaders(source: Headers, contentLength: number): Headers {
  const headers = new Headers();
  const contentType = source.get('Content-Type');
  const etag = source.get('ETag');

  if (contentType) headers.set('Content-Type', contentType);
  if (etag) headers.set('ETag', etag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', IMMUTABLE_CACHE);
  headers.set('Content-Length', String(contentLength));
  return headers;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // 非音视频文件（如 WebP 歌谱与封面）直接交由静态资源引擎返回，并补全长效缓存头
    if (!STREAMABLE_MEDIA.test(url.pathname)) {
      const res = await env.ASSETS.fetch(request);
      if (!res.ok) return res;
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', IMMUTABLE_CACHE);
      return new Response(res.body, { status: res.status, headers });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { Allow: 'GET, HEAD' },
      });
    }

    // 向静态资源绑定请求完整媒体文件（不携带原 Range，避免干扰资产读取）
    const assetReq = new Request(url.toString(), { method: request.method === 'HEAD' ? 'HEAD' : 'GET' });
    const assetRes = await env.ASSETS.fetch(assetReq);

    if (!assetRes.ok) {
      return new Response('Not Found', { status: 404 });
    }

    const rawLength = assetRes.headers.get('Content-Length');
    const knownTotal = rawLength ? Number(rawLength) : NaN;

    // HEAD 请求直接返回元数据与 Accept-Ranges
    if (request.method === 'HEAD') {
      const headers = new Headers(assetRes.headers);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', IMMUTABLE_CACHE);
      return new Response(null, { status: 200, headers });
    }

    const rangeHeader = request.headers.get('Range');

    // 未携带 Range 时直接流式透传完整文件（补上 Accept-Ranges 告知浏览器支持拖动）
    if (!rangeHeader) {
      const etag = assetRes.headers.get('ETag');
      if (etag && request.headers.get('If-None-Match') === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: etag,
            'Cache-Control': IMMUTABLE_CACHE,
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const headers = new Headers(assetRes.headers);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', IMMUTABLE_CACHE);
      return new Response(assetRes.body, { status: 200, headers });
    }

    // 常见情况快速零拷贝路径：Chrome 首次播放发送 Range: bytes=0-
    if (Number.isInteger(knownTotal) && knownTotal > 0) {
      const parsedFast = parseRange(rangeHeader, knownTotal);
      if (parsedFast === 'unsatisfiable') {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${knownTotal}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }
      if (parsedFast !== 'invalid' && parsedFast.start === 0 && parsedFast.end === knownTotal - 1) {
        const headers = buildMediaHeaders(assetRes.headers, knownTotal);
        headers.set('Content-Range', `bytes 0-${knownTotal - 1}/${knownTotal}`);
        return new Response(assetRes.body, { status: 206, headers });
      }
    }

    // 任意字节区间切片（支持 Safari bytes=0-1 探测及拖动跳转至曲中任意秒数）
    const fullBuffer = await assetRes.arrayBuffer();
    const total = fullBuffer.byteLength;
    const parsed = parseRange(rangeHeader, total);

    if (parsed === 'invalid') {
      const headers = buildMediaHeaders(assetRes.headers, total);
      return new Response(fullBuffer, { status: 200, headers });
    }

    if (parsed === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${total}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }

    const slice = fullBuffer.slice(parsed.start, parsed.end + 1);
    const headers = buildMediaHeaders(assetRes.headers, slice.byteLength);
    headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${total}`);

    return new Response(slice, { status: 206, headers });
  },
};
