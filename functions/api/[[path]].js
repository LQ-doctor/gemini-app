/**
 * AI 服务同域代理 v2 — Cloudflare Pages Functions
 * 路径：functions/api/[[path]].js  →  接管所有 /api/* 请求
 *
 * 作用：把浏览器会被 CORS 拦住的 AI 接口，从同域 /api/<服务>/... 转发到真实地址。
 * 代理只做「转发 + 补必要请求头」，不保存、不改写 Key，也不解析模型列表
 * （模型列表由前端 ai-providers.js 实时拉取并归一化）。
 *
 * 与旧版相比：
 *  1. 路由表按各家官方文档重新核对，补上国际站 / 新域名（Agnes、Z.ai、硅基 .com、Moonshot .ai、百炼业务空间域名等）。
 *  2. 新增 GET /api/_ping：返回代理版本 + 路由表 + 白名单，前端据此自动探测并按需走代理（路由表只在这里维护一份）。
 *  3. 新增 /api/_relay + X-Target-URL：任意「白名单内」地址都能转发（自定义端点也能走代理）。
 *  4. 白名单改为精确主机匹配（旧版允许任意子域，太宽）；X-Target-URL 必须 https、不带账号口令、不带端口。
 *  5. CORS 预检改为回显浏览器请求的 Headers，不再因为漏列 x-goog-api-key 之类的头被拦。
 *  6. 自动补齐上游必需头：Anthropic 的 anthropic-version、GitHub Models 的 Accept / X-GitHub-Api-Version。
 *  7. 响应加 Cache-Control: no-store（模型列表与 Key 相关，不可被缓存）+ x-aix-target 便于排错。
 *  8. 可选环境变量 ALLOWED_ORIGINS（逗号分隔）：设置后只允许这些来源调用，防止被人当开放代理。
 *
 * 路由约定：/api/<名字>/<上游路径>  →  <ROUTES[名字]><上游路径>
 *   例：/api/groq/openai/v1/models → https://api.groq.com/openai/v1/models
 */

const ROUTES = {
  // ── 海外 ──
  '/api/openai/':         'https://api.openai.com/',
  '/api/anthropic/':      'https://api.anthropic.com/',
  '/api/gemini/':         'https://generativelanguage.googleapis.com/',
  '/api/xai/':            'https://api.x.ai/',
  '/api/mistral/':        'https://api.mistral.ai/',
  '/api/groq/':           'https://api.groq.com/',                     // 前端路径自带 openai/v1/...
  '/api/nvidia/':         'https://integrate.api.nvidia.com/',
  '/api/openrouter/':     'https://openrouter.ai/api/',
  '/api/github/':         'https://models.github.ai/inference/',
  '/api/github-catalog/': 'https://models.github.ai/catalog/',         // 模型目录不在 /inference 下
  '/api/hf/':             'https://router.huggingface.co/',
  '/api/together/':       'https://api.together.xyz/',
  '/api/fireworks/':      'https://api.fireworks.ai/',
  '/api/deepinfra/':      'https://api.deepinfra.com/v1/openai/',
  '/api/cerebras/':       'https://api.cerebras.ai/',
  '/api/agnes/':          'https://apihub.agnes-ai.com/',              // Agnes 国际域名
  '/api/zai/':            'https://api.z.ai/',                         // 智谱国际站 Z.ai
  '/api/moonshot-ai/':    'https://api.moonshot.ai/',
  '/api/siliconflow-com/':'https://api.siliconflow.com/',              // 硅基流动国际站（与 .cn 账号体系不同）
  '/api/dashscope-intl/': 'https://dashscope-intl.aliyuncs.com/',      // 百炼 新加坡（旧域名，仍可用）
  '/api/dashscope-us/':   'https://dashscope-us.aliyuncs.com/',
  '/api/minimax-io/':     'https://api.minimax.io/',

  // ── 国内 ──
  '/api/agnes-cn/':       'https://apihub.agnes-ai.cn/',               // Agnes 国内域名
  '/api/zhipu/':          'https://open.bigmodel.cn/',
  '/api/siliconflow/':    'https://api.siliconflow.cn/',
  '/api/dashscope/':      'https://dashscope.aliyuncs.com/',           // 百炼 北京（旧域名）；新业务空间域名走 /api/_relay
  '/api/moonshot/':       'https://api.moonshot.cn/',
  '/api/hunyuan/':        'https://api.hunyuan.cloud.tencent.com/',
  '/api/modelscope/':     'https://api-inference.modelscope.cn/',
  '/api/ark/':            'https://ark.cn-beijing.volces.com/',
  '/api/qianfan/':        'https://qianfan.baidubce.com/',
  '/api/ppio/':           'https://api.ppinfra.com/',
  '/api/infini/':         'https://cloud.infini-ai.com/',
  '/api/302/':            'https://api.302.ai/',
  '/api/xunfei/':         'https://spark-api-open.xf-yun.com/',
  '/api/stepfun/':        'https://api.stepfun.com/',
  '/api/minimax/':        'https://api.minimax.chat/',
  '/api/deepseek/':       'https://api.deepseek.com/',
};

/* 额外允许经 /api/_relay（X-Target-URL）访问的主机；ROUTES 里出现的主机自动允许 */
const EXTRA_HOSTS = [
  'api-inference.huggingface.co',
  'models.inference.ai.azure.com',
  'api.cohere.ai', 'api.cohere.com',
  'api.together.ai',
  'aip.baidubce.com',
  'openrouter.ai',
];
/* 允许的主机后缀（必须是子域，如 ws-xxxx.cn-beijing.maas.aliyuncs.com） */
const ALLOWED_SUFFIX = ['.maas.aliyuncs.com'];

const ALLOWED_EXACT = new Set(EXTRA_HOSTS);
for (const root of Object.values(ROUTES)) ALLOWED_EXACT.add(new URL(root).hostname);

const PROXY_VERSION = 2;

function hostAllowed(h) {
  h = String(h || '').toLowerCase();
  return ALLOWED_EXACT.has(h) || ALLOWED_SUFFIX.some(s => h.endsWith(s));
}

function corsHeaders(request) {
  const asked = request && request.headers.get('Access-Control-Request-Headers');
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': asked ||
      'Content-Type, Authorization, Accept, X-Target-URL, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, X-GitHub-Api-Version',
    'Access-Control-Expose-Headers': 'x-aix-target, x-aix-proxy, retry-after, x-request-id',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Access-Control-Request-Headers',
  };
}

function jsonResponse(obj, status, request, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      ...corsHeaders(request),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'x-aix-proxy': String(PROXY_VERSION),
      ...extraHeaders,
    },
  });
}

/* 代理自身产生的错误统一带 x-aix-proxy-error，前端据此区分「代理出错」与「上游出错」 */
function proxyError(message, status, request, extra = {}) {
  return jsonResponse({ error: message, proxy: true, ...extra }, status, request, { 'x-aix-proxy-error': '1' });
}

/* 校验自定义目标：https、无账号口令、无自定义端口、主机在白名单内 */
function validateTarget(raw) {
  let u;
  try { u = new URL(raw); } catch { return { error: '无效的目标 URL: ' + raw }; }
  if (u.protocol !== 'https:') return { error: '目标必须是 https' };
  if (u.username || u.password) return { error: '目标 URL 不能带账号口令' };
  if (u.port) return { error: '目标 URL 不能指定端口' };
  if (!hostAllowed(u.hostname)) return { error: `域名 ${u.hostname} 不在白名单中`, status: 403 };
  return { url: u.toString() };
}

const DROP_EXACT = new Set(['host', 'origin', 'referer', 'x-target-url', 'connection', 'cdn-loop', 'true-client-ip', 'x-real-ip']);

function buildUpstreamHeaders(request, targetHost) {
  const h = new Headers();
  for (const [key, value] of request.headers) {
    const k = key.toLowerCase();
    if (DROP_EXACT.has(k) || k.startsWith('cf-') || k.startsWith('x-forwarded-') || k.startsWith('sec-')) continue;
    h.set(key, value);
  }
  // 补齐上游必需头（前端没带时才补）
  if (targetHost === 'api.anthropic.com' && !h.has('anthropic-version')) h.set('anthropic-version', '2023-06-01');
  if (targetHost === 'models.github.ai') {
    if (!h.has('accept') || h.get('accept') === '*/*') h.set('accept', 'application/vnd.github+json');
    if (!h.has('x-github-api-version')) h.set('x-github-api-version', '2022-11-28');
  }
  return h;
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  // 可选：来源白名单（env.ALLOWED_ORIGINS="https://a.pages.dev,https://b.com"）
  const allow = env && env.ALLOWED_ORIGINS;
  if (allow) {
    const origin = request.headers.get('Origin');
    const list = String(allow).split(',').map(s => s.trim()).filter(Boolean);
    if (origin && !list.includes(origin)) return proxyError('来源不被允许: ' + origin, 403, request);
  }

  // 帮助页 / 探活
  if (url.pathname === '/api' || url.pathname === '/api/') {
    return new Response(helpPage(), { headers: { ...corsHeaders(request), 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (url.pathname === '/api/_ping') {
    return jsonResponse({
      ok: true, v: PROXY_VERSION, time: Date.now(),
      routes: ROUTES, hosts: [...ALLOWED_EXACT], suffixes: ALLOWED_SUFFIX,
    }, 200, request);
  }

  // 1. 路径前缀路由
  let targetUrl = null;
  for (const prefix in ROUTES) {
    if (url.pathname.startsWith(prefix)) {
      targetUrl = ROUTES[prefix] + url.pathname.slice(prefix.length) + url.search;
      break;
    }
  }

  // 2. X-Target-URL 兜底（/api/_relay 或任何未命中前缀的 /api/*）
  if (!targetUrl) targetUrl = request.headers.get('X-Target-URL');
  if (!targetUrl) {
    return proxyError('未命中任何路由，也没有 X-Target-URL 请求头', 400, request, { shortcuts: Object.keys(ROUTES) });
  }

  // 3. 目标校验（路由命中的目标同样过一遍，防止路由表写错）
  const checked = validateTarget(targetUrl);
  if (checked.error) return proxyError(checked.error, checked.status || 400, request);
  const target = new URL(checked.url);

  // 4. 转发请求头
  const headers = buildUpstreamHeaders(request, target.hostname);

  // 5. 转发，body 直接透传（保持流式响应能力）
  try {
    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      body: (request.method === 'GET' || request.method === 'HEAD') ? undefined : request.body,
    });

    const respHeaders = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(corsHeaders(request))) respHeaders.set(k, v);
    respHeaders.delete('content-encoding');   // 运行时已解压，保留会导致浏览器二次解压失败
    respHeaders.delete('content-length');
    respHeaders.delete('transfer-encoding');
    respHeaders.set('Cache-Control', 'no-store');
    respHeaders.set('x-aix-target', target.hostname);
    respHeaders.set('x-aix-proxy', String(PROXY_VERSION));

    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: respHeaders });
  } catch (e) {
    return proxyError('转发失败: ' + (e && e.message || String(e)), 502, request, { target: target.hostname });
  }
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function helpPage() {
  const rows = Object.entries(ROUTES)
    .map(([p, t]) => `<tr><td><code>${esc(p)}</code></td><td><code>${esc(t)}</code></td></tr>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI API Proxy v${PROXY_VERSION}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:820px;margin:40px auto;padding:0 20px;color:#1d1d1f;line-height:1.7}
code{background:#f5f5f7;padding:2px 6px;border-radius:4px;font-size:12.5px;font-family:ui-monospace,Menlo,monospace}
h1{color:#007AFF;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px}table{border-collapse:collapse;width:100%;font-size:13px}
td{border-bottom:1px solid #e5e5ea;padding:5px 6px;vertical-align:top}.tag{background:#34c759;color:#fff;padding:2px 8px;border-radius:6px;font-size:11px;margin-left:6px}</style></head><body>
<h1>🌐 AI API 同域代理 <span class="tag">v${PROXY_VERSION} 运行中</span></h1>
<p style="color:#86868b;margin:0">Cloudflare Pages Functions · 只转发，不保存 Key</p>
<h2>用法</h2>
<p>前端请求 <code>/api/&lt;名字&gt;/&lt;上游路径&gt;</code> 即可；也可请求 <code>/api/_relay</code> 并带 <code>X-Target-URL: https://…</code>（主机须在白名单内）。<br>
探活：<a href="/api/_ping"><code>/api/_ping</code></a>（返回路由表与白名单，前端据此自动判断是否走代理）。</p>
<h2>已注册路由（${Object.keys(ROUTES).length}）</h2>
<table>${rows}</table>
<p style="color:#86868b;font-size:12px;margin-top:24px">百炼新「业务空间域名」<code>*.maas.aliyuncs.com</code> 已加入后缀白名单，走 /api/_relay。</p>
</body></html>`;
}
