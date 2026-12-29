const ROUTES = {
  '/api/agnes/': 'https://apihub.agnes-ai.com/',
  '/api/groq/':        'https://api.groq.com/',        // 修复：base 去掉 openai/，避免与前端路径的 openai/ 重复（原来会拼成 /openai/openai/ → 404）
  '/api/nvidia/':      'https://integrate.api.nvidia.com/',
  '/api/github/':      'https://models.github.ai/inference/',
  '/api/github-catalog/': 'https://models.github.ai/catalog/',   // GitHub 的模型目录不在 /inference 下
  '/api/hunyuan/':     'https://api.hunyuan.cloud.tencent.com/',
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
  '/api/minimax/':     'https://api.minimax.chat/',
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

const ALLOWED_HOSTS = [
  'apihub.agnes-ai.com',
  'router.huggingface.co',
  'api-inference.huggingface.co',
  'api.groq.com',
  'models.github.ai',
  'models.inference.ai.azure.com',
  'api.hunyuan.cloud.tencent.com',
  'api.together.xyz',
  'api.fireworks.ai',
  'integrate.api.nvidia.com',
  'api.cerebras.ai',
  'api.mistral.ai',
  'api.cohere.ai',
  'api.deepinfra.com',
  'api.openrouter.ai',
  'openrouter.ai',
  'api.openai.com',
  'api.anthropic.com',
  'api.x.ai',
  'generativelanguage.googleapis.com',
  'dashscope.aliyuncs.com',
  'api.moonshot.cn',
  'api.stepfun.com',
  'api.minimax.chat',
  'api.deepseek.com',
  'open.bigmodel.cn',
  'api.siliconflow.cn',
  'api-inference.modelscope.cn',
  'ark.cn-beijing.volces.com',
  'qianfan.baidubce.com',
  'aip.baidubce.com',
  'api.ppinfra.com',
  'cloud.infini-ai.com',
  'api.302.ai',
  'spark-api-open.xf-yun.com',
];

// 仅允许模型列表与推理请求，禁止携带站点 cookie 或跟随重定向。
export async function onRequest({request}) {
  const u=new URL(request.url);
  const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
  const fail=(error,status=400)=>json({error},status);
  if(request.headers.get('origin') && request.headers.get('origin')!==u.origin)return fail('仅接受同域请求',403);
  if(u.pathname==='/api/health'||u.pathname==='/api/')return json({service:'form-ocr-v2',hosts:ALLOWED_HOSTS});
  const route=Object.keys(ROUTES).find(k=>u.pathname.startsWith(k));
  let t;
  try{t=new URL(route?ROUTES[route]+u.pathname.slice(route.length)+u.search:request.headers.get('X-Target-URL'))}
  catch{return fail('目标地址错误')}
  if(t.protocol!=='https:'||t.port||t.username||t.password||!ALLOWED_HOSTS.includes(t.hostname))return fail('不支持该目标',403);
  const get=request.method==='GET';
  if(!(get?/\/models\/?$/.test(t.pathname):request.method==='POST'&&/\/(chat\/completions|interactions|responses|messages|models\/[\w.-]+:generateContent)\/?$/.test(t.pathname)))return fail('不支持的路径或方法',405);
  const headers=new Headers();
  for(const [k,v] of request.headers){
    if(/^(authorization|content-type|accept|x-api-key|x-goog-api-key|api-revision|anthropic-version|anthropic-beta|http-referer|x-title|openai-organization|openai-project|x-github-api-version|x-request-id)$/i.test(k))headers.set(k,v);
  }
  try{
    const r=await fetch(t.href,{method:request.method,headers,body:get?undefined:request.body,redirect:'manual',cache:'no-store'});
    if(r.status>=300&&r.status<400)return fail('上游重定向，请核对 API 地址',502);
    const out=new Headers({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Type':r.headers.get('content-type')?.includes('text/event-stream')?'text/event-stream':'application/json'});
    for(const k of ['retry-after','x-request-id'])if(r.headers.has(k))out.set(k,r.headers.get(k));
    return new Response(r.body,{status:r.status,headers:out});
  }catch{return fail('代理无法连接上游服务',502)}
}
