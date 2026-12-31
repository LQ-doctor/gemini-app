/**
 * AI 数据库识别系统 — Cloudflare Pages Functions 同域代理
 * 路径：functions/api/[[path]].js  →  接管所有 /api/* 请求
 *
 * 三种用法（前端用第 1 种）：
 *   1. /api/p/<主机名>/<原始路径>      例：/api/p/api.openai.com/v1/models
 *      只要主机在白名单里就能转发，新增服务不用再写一条路由。
 *   2. /api/<简称>/<原始路径>          旧版短路径，继续兼容（见 ALIASES）
 *   3. X-Target-URL 请求头             指定完整 https 地址（同样受白名单限制）
 *
 * 诊断：
 *   /api/         帮助页
 *   /api/health   JSON，前端靠它判断「本站有没有部署代理」以及请求从哪个机房发出
 *
 * 可选环境变量（Pages → Settings → Variables and Secrets）：
 *   EXTRA_HOSTS      额外允许的主机，逗号分隔，例：my-gateway.example.com
 *   ALLOWED_ORIGINS  只允许这些网页来源跨域使用本代理，逗号分隔；不填则不限制来源
 *
 * 代理不保存、不打印任何 Key 和图片。
 */

const VERSION = '2026.12.31';
const MAX_BODY = 25 * 1024 * 1024;

/* 允许转发的主机。子域名自动放行。 */
const ALLOWED_HOSTS = [
  // 设置面板里的 6 家
  'apihub.agnes-ai.com', 'apihub.agnes-ai.cn', 'api.agnes-ai.cn',
  'generativelanguage.googleapis.com',
  'open.bigmodel.cn', 'api.z.ai',
  'integrate.api.nvidia.com',
  'openrouter.ai',
  'api.openai.com',
  // 「自定义 → 快速预设」里的服务
  'api.anthropic.com',
  'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com',
  'ark.cn-beijing.volces.com',
  'api.siliconflow.cn', 'api.siliconflow.com',
  'api-inference.modelscope.cn',
  'tokenhub.tencentmaas.com', 'tokenhub.tencentcloudmaas.com', 'tokenhub-intl.tencentcloudmaas.com',
  'api.moonshot.cn', 'api.moonshot.ai',
  'api.groq.com',
  'router.huggingface.co',
  'qianfan.baidubce.com',
  'api.ppio.com', 'api.ppinfra.com',
  'cloud.infini-ai.com',
  'api.302.ai',
  'spark-api-open.xf-yun.com',
  // 其他常见服务
  'api.x.ai', 'api.mistral.ai', 'api.deepseek.com', 'api.stepfun.com',
  'api.minimaxi.com', 'api.minimax.io', 'api.minimax.chat',
  'api.together.xyz', 'api.together.ai', 'api.fireworks.ai', 'api.deepinfra.com',
  'api.cerebras.ai', 'api.cohere.ai',
];

/* 旧版短路径（保留兼容，前端已不再依赖） */
const ALIASES = {
  '/api/agnes/':       'https://apihub.agnes-ai.com/',
  '/api/groq/':        'https://api.groq.com/',
  '/api/nvidia/':      'https://integrate.api.nvidia.com/',
  '/api/hunyuan/':     'https://tokenhub.tencentmaas.com/',   // 混元旧平台已停售，迁到 TokenHub
  '/api/hf/':          'https://router.huggingface.co/',
  '/api/deepinfra/':   'https://api.deepinfra.com/v1/openai/',
  '/api/openrouter/':  'https://openrouter.ai/api/',
  '/api/together/':    'https://api.together.xyz/',
  '/api/fireworks/':   'https://api.fireworks.ai/',
  '/api/mistral/':     'https://api.mistral.ai/',
  '/api/openai/':      'https://api.openai.com/',
  '/api/anthropic/':   'https://api.anthropic.com/',
  '/api/xai/':         'https://api.x.ai/',
  '/api/gemini/':      'https://generativelanguage.googleapis.com/',
  '/api/dashscope/':   'https://dashscope.aliyuncs.com/',
  '/api/moonshot/':    'https://api.moonshot.cn/',
  '/api/stepfun/':     'https://api.stepfun.com/',
  '/api/minimax/':     'https://api.minimaxi.com/',
  '/api/deepseek/':    'https://api.deepseek.com/',
  '/api/zhipu/':       'https://open.bigmodel.cn/',
  '/api/siliconflow/': 'https://api.siliconflow.cn/',
  '/api/modelscope/':  'https://api-inference.modelscope.cn/',
  '/api/ark/':         'https://ark.cn-beijing.volces.com/',
  '/api/qianfan/':     'https://qianfan.baidubce.com/',
  '/api/ppio/':        'https://api.ppinfra.com/',
  '/api/infini/':      'https://cloud.infini-ai.com/',
  '/api/302/':         'https://api.302.ai/',
  '/api/xunfei/':      'https://spark-api-open.xf-yun.com/',
  '/api/cerebras/':    'https://api.cerebras.ai/',
};

/* 已停服的服务：直接说清楚，别让人对着 404 猜 */
const RETIRED = {
  '/api/github/':         'GitHub Models 已于 2026-07-30 停止服务，请改用其他服务',
  '/api/github-catalog/': 'GitHub Models 已于 2026-07-30 停止服务，请改用其他服务',
};
const RETIRED_HOSTS = {
  'models.github.ai':              'GitHub Models 已于 2026-07-30 停止服务',
  'models.inference.ai.azure.com': 'GitHub Models 已于 2026-07-30 停止服务',
  'api.hunyuan.cloud.tencent.com': '腾讯混元旧平台已迁移，请改用 tokenhub.tencentmaas.com（需在 TokenHub 重新申请 Key）',
};

const list = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

function originAllowed(request, env) {
  const allow = list(env && env.ALLOWED_ORIGINS);
  const origin = request.headers.get('Origin');
  if (!allow.length || !origin) return true;
  return origin === new URL(request.url).origin || allow.includes(origin);
}

function corsHeaders(request) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      (request && request.headers.get('Access-Control-Request-Headers')) ||
      'Content-Type, Authorization, X-Target-URL, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, HTTP-Referer, X-Title',
    'Access-Control-Expose-Headers': 'X-AI-Proxy, X-Proxy-Colo, Retry-After, X-RateLimit-Reset',
    'Access-Control-Max-Age': '86400',
  };
}

function baseHeaders(request) {
  const cf = request.cf || {};
  return { ...corsHeaders(request), 'X-AI-Proxy': VERSION, 'X-Proxy-Colo': String(cf.colo || '') };
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...baseHeaders(request), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
const fail = (request, message, status = 400, extra = {}) =>
  json(request, { error: { message, type: 'proxy_error', ...extra } }, status);

/* 把请求路径换算成真实目标地址；返回 {url} 或 {error,status} */
function resolveTarget(url, request) {
  const path = url.pathname;

  for (const prefix in RETIRED) {
    if (path.startsWith(prefix)) return { error: RETIRED[prefix], status: 410 };
  }
  if (path.startsWith('/api/p/')) {
    const rest = path.slice('/api/p/'.length);
    const i = rest.indexOf('/');
    if (i <= 0) return { error: '路径格式应为 /api/p/<主机名>/<原始路径>', status: 400 };
    return { url: 'https://' + rest.slice(0, i) + rest.slice(i) + url.search };
  }
  for (const prefix in ALIASES) {
    if (path.startsWith(prefix)) return { url: ALIASES[prefix] + path.slice(prefix.length) + url.search };
  }
  const header = request.headers.get('X-Target-URL');
  if (header) return { url: header };
  return { error: '没有匹配的路由。用 /api/p/<主机名>/<原始路径>，或带上 X-Target-URL 请求头', status: 404 };
}

/* 不该转给上游的请求头：逐跳头、浏览器标记、Cloudflare 注入头、本站 Cookie */
const DROP_HEADERS = new Set([
  'host', 'origin', 'referer', 'cookie', 'connection', 'content-length', 'transfer-encoding',
  'accept-encoding', 'x-target-url', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-proto',
  'x-forwarded-host', 'cdn-loop', 'priority', 'upgrade-insecure-requests', 'dnt',
]);

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (!originAllowed(request, env)) return fail(request, '此来源不允许使用本代理', 403);

  const url = new URL(request.url);
  const hosts = ALLOWED_HOSTS.concat(list(env && env.EXTRA_HOSTS));

  if (url.pathname === '/api' || url.pathname === '/api/') {
    return new Response(helpPage(hosts), {
      headers: { ...baseHeaders(request), 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  if (url.pathname === '/api/health') {
    const cf = request.cf || {};
    return json(request, { ok: true, service: 'ai-proxy', version: VERSION, colo: cf.colo || '', hosts });
  }

  const target = resolveTarget(url, request);
  if (target.error) return fail(request, target.error, target.status);

  let t;
  try { t = new URL(target.url); } catch { return fail(request, '无效的目标地址', 400); }
  if (RETIRED_HOSTS[t.hostname]) return fail(request, RETIRED_HOSTS[t.hostname], 410);
  if (t.protocol !== 'https:' || t.port || t.username || t.password) {
    return fail(request, '只允许转发到标准端口的 https 地址', 400);
  }
  if (!hosts.some(h => t.hostname === h || t.hostname.endsWith('.' + h))) {
    return fail(request, `域名 ${t.hostname} 不在白名单中，可用环境变量 EXTRA_HOSTS 添加`, 403);
  }

  const headers = new Headers();
  for (const [key, value] of request.headers) {
    const k = key.toLowerCase();
    if (DROP_HEADERS.has(k) || k.startsWith('cf-') || k.startsWith('sec-')) continue;
    headers.set(key, value);
  }

  // 先读完请求体再转发：带上准确的 Content-Length，避免部分上游拒绝分块上传
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY) return fail(request, '请求体超过 25 MB，请降低图片尺寸', 413);
  }

  try {
    const upstream = await fetch(t.toString(), { method: request.method, headers, body });
    const out = new Headers(upstream.headers);
    ['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie',
     'content-security-policy', 'strict-transport-security'].forEach(h => out.delete(h));
    for (const [k, v] of Object.entries(baseHeaders(request))) out.set(k, v);
    out.set('Cache-Control', 'no-store');
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  } catch (e) {
    return fail(request, `代理连不上 ${t.hostname}：` + ((e && e.message) || String(e)), 502);
  }
}

function helpPage(hosts) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>AI 接口同域代理</title>
<style>body{font-family:-apple-system,"PingFang SC","Microsoft Yahei",sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#16201f;background:#fffdf8;line-height:1.7}
code{background:#f1ede2;padding:2px 6px;border-radius:4px;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px}ul{padding-left:20px;margin:0}li{margin:3px 0}
.ok{color:#15803d;font-weight:700}</style></head><body>
<h1>AI 接口同域代理</h1>
<p class="ok">运行中 · 版本 ${VERSION}</p>
<h2>用法</h2>
<p><code>/api/p/&lt;主机名&gt;/&lt;原始路径&gt;</code><br>例：<code>/api/p/integrate.api.nvidia.com/v1/models</code></p>
<p>页面会自动检测本代理，不需要手动填地址。检测接口：<code>/api/health</code></p>
<h2>允许转发的主机（${hosts.length} 个）</h2>
<ul>${hosts.map(h => `<li><code>${h.replace(/[<>&"]/g, '')}</code></li>`).join('')}</ul>
</body></html>`;
}
