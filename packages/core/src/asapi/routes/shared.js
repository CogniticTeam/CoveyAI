// Helpers shared by server.js and the feature handlers in this folder (responses, request bodies,
// static files, model cards). Kept here so handlers do not import server.js.
import { API_PROTOCOLS } from '../../api-protocols.js';
import { isOfficialModelGateway, BUILTIN_CREDENTIAL_ID, BUILTIN_PROVIDER_TYPE } from '../../builtin-models.js';
import { detectVision, thinkingParameterProperties } from '../../model.js';
import { buildSymbolIndex } from '../../tools/lsp.js';
import { providerFor } from '../hubs.js';
import { statSync } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname, extname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath as toPath } from 'node:url';
import { dirname as dirOf, join as joinPath } from 'node:path';
// Same directory server.js lives in, so paths built from it are unchanged.
const __dirname = joinPath(dirOf(toPath(import.meta.url)), '..');

/**
 * 找可执行文件（避免为「探测一下有没有装」去 spawn 子进程）。
 *
 * 除了 PATH，还要看几个「装了但不在 PATH 上」的高频位置 —— 尤其是
 * 托管 node 的 workspace/.bin（本环境用 npm install 装东西的落点）。
 * 少了这一步，探测结果会是「没装」，而用户明明刚装好。
 */
const EXTRA_BIN_DIRS = () => [
  join(homedir(), '.local', 'bin'),
  join(homedir(), 'Library', 'pnpm'),
  join(homedir(), '.bun', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  // 托管运行时的工作区（TORA_NODE_WORKSPACE 可覆盖）
  process.env.TORA_NODE_WORKSPACE
    ? join(process.env.TORA_NODE_WORKSPACE, 'node_modules', '.bin')
    : join(homedir(), '.workbuddy', 'binaries', 'node', 'workspace', 'node_modules', '.bin')
];

function whichSync(cmd) {
  const dirs = [
    ...(process.env.PATH || '').split(':').filter(Boolean),
    ...EXTRA_BIN_DIRS()
  ];
  for (const dir of dirs) {
    const p = join(dir, cmd);
    try {
      const st = statSync(p);
      if (st.isFile() && (st.mode & 0o111)) return p;
    } catch { /* 继续找 */ }
  }
  return null;
}

/**
 * 在 language server 自己的 node_modules 里找 typescript 的 tsserver.js。
 * 之所以要"从 server 往上找"：装了 server 的机器通常同一层也装了 typescript，
 * 而被打开的项目里没有 —— 这个路径正好补上那个缺口。
 */
function findTsserverNear(serverBin) {
  if (!serverBin) return null;
  const candidates = [
    join(dirname(dirname(serverBin)), 'typescript', 'lib', 'tsserver.js'), // .bin/xx → node_modules/typescript/...
    join(dirname(serverBin), 'typescript', 'lib', 'tsserver.js')
  ];
  for (const c of candidates) {
    try { if (statSync(c).isFile()) return c; } catch { /* 继续找 */ }
  }
  return null;
}

/** 符号索引的规模（不重建，只读缓存文件大小） */
function loadSymbolIndexStats(cwd) {
  try {
    const idx = buildSymbolIndex(cwd, { force: false });
    return { files: idx.files, count: idx.symbols.length, reason: idx.reason || null };
  } catch (e) { return { error: e?.message || String(e) }; }
}

const DIST_DIR = join(__dirname, '..', '..', '..', 'desktop', 'frontend', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.map': 'application/json', '.txt': 'text/plain; charset=utf-8'
};

const CREDENTIAL_SCHEMAS = {
  schemas: [
    {
      title: 'OpenAI 兼容接口（自接入模型）',
      type: 'object',
      properties: {
        type: { type: 'string', const: 'openai_compatible', title: 'Type' },
        name: { type: 'string', title: '名称', description: '如 DeepSeek / 智谱 / 本地 Ollama' },
        base_url: { type: 'string', title: 'Base URL', description: '如 https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1' },
        protocol: { type: 'string', title: 'API 协议', enum: API_PROTOCOLS.map((protocol) => protocol.id), default: 'openai_chat' },
        api_key: { type: 'string', title: 'API Key', writeOnly: true, description: '本地模型可留空' }
      },
      required: ['type', 'name', 'base_url']
    }
  ]
};

function json(res, code, data) {
  // CORS：本机 dev server（Vite 等任意端口）直连调试用。Origin 校验已由
  // isLoopbackOrigin 把关，这里回显合法 loopback 来源即可。
  const origin = res.req?.headers?.origin;
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  if (origin && isLoopbackOrigin({ headers: { origin } })) {
    headers['access-control-allow-origin'] = origin;
    headers.vary = 'Origin';
  }
  res.writeHead(code, headers);
  res.end(JSON.stringify(data));
}

function apiError(res, code, detail) {
  return json(res, code, { detail });
}

async function readBody(req) {
  let buf = '';
  for await (const c of req) buf += c;
  if (!buf) return {};
  try { return JSON.parse(buf); } catch { throw new Error('请求体不是合法 JSON'); }
}

// ---------- 多模型列表辅助 ----------
// 把 ~/.tora/config.json 的 modelList 合成为 "cocode-models" 凭证，
// 这个历史 ID 已写进本机会话并同步到其他设备，旧版客户端只认它，不能改名。
// 让添加的模型出现在前端 LlmSelect 里。bridge.js 选中 "cocode-models" 时按 model 名查 cfg.modelList。
const TORA_CRED_ID = 'cocode-models';

function isCustomModel(m) {
  return !m?.isOfficial && !isOfficialModelGateway(m?.baseURL);
}

function enabledModels(cfg) {
  return (Array.isArray(cfg.modelList) ? cfg.modelList : []).filter((m) => isCustomModel(m) && m.enabled && m.model);
}

function builtinCredential() {
  return {
    id: BUILTIN_CREDENTIAL_ID, user_id: 'local', editable: false, created_at: 0, updated_at: 0,
    data: { type: BUILTIN_PROVIDER_TYPE, name: 'Covey', provider: 'deepseek', source: 'official' },
  };
}

function coveyAccountOrigin(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    const official = /^api(?:-global|-cn)?\.cogniticteam\.com(?:\.cn)?$/.test(url.hostname);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if ((official && url.protocol === 'https:' && !url.port) ||
        (loopback && ['http:', 'https:'].includes(url.protocol))) return url.origin;
  } catch {}
  return null;
}

function coveyCredential(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const models = enabledModels(cfg);
  return {
    id: TORA_CRED_ID, user_id: 'local', editable: false,
    created_at: now, updated_at: now,
    data: {
      type: 'openai_compatible', name: 'Covey 模型', source: 'models-config',
      base_url: models[0]?.baseURL || '', api_key: '', model: '',
      // 前端 LlmSelect 要按模型显示服务商品牌图标。这个合成凭证把一批不同
      // 服务商的模型混在一起，单靠 data.provider 分辨不出来，所以单独给一份
      // "模型名 → provider key" 的映射（未列出的回退成通用图标）。
      model_providers: Object.fromEntries(
        models.map((m) => [m.model, m.provider || 'custom']),
      ),
    }
  };
}

// ---------- Origin / Host 校验（防跨域访问与 DNS rebinding） ----------
// 本地 ASAPI 监听 127.0.0.1，但浏览器内嵌网页或恶意页面仍可能向本机端口发请求。
// 管理端点（/admin/*）可清空数据、改配置，必须严格限制来源。
function isLoopbackOrigin(req) {
  const origin = req.headers['origin'];
  // 无 Origin（同源请求、CLI/curl）放行。`null` 不放行：任何网页的沙箱 iframe 都会发出 Origin: null。
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
}

function isLoopbackHost(req) {
  const host = String(req.headers['host'] || '').split(':')[0];
  return host === '127.0.0.1' || host === 'localhost' || host === '';
}

// 判断请求是否为页面导航（要 HTML 文档），而非 fetch/XHR API 调用
function isPageNavigation(req) {
  const dest = req.headers['sec-fetch-dest'];
  if (dest !== undefined) return dest === 'document';
  // 无 Sec-Fetch 头的客户端：看 Accept
  return String(req.headers['accept'] || '').includes('text/html');
}

/**
 * hub 元信息 → 前端视图。补上能力开关，避免前端硬编码"哪个源有任务匹配"。
 */
function hubView(hub) {
  const provider = providerFor(hub.hub_id);
  return {
    ...hub,
    // 能力由"适配器有没有实现这个函数"决定，不靠 hub 元信息手写 —— 少一处
    // 可能写错的地方，加新源时也不必记得同步。
    supports_categories: typeof provider?.listCategories === 'function',
    supports_resolve: typeof provider?.resolveTask === 'function',
  };
}

/** 模型支持视觉时暴露的图片 MIME 清单（前端据此开启/关闭附件按钮） */
const VISION_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** 按模型名 + 显式 vision 位生成 input_types（与 model.js detectVision 同规则） */
function inputTypesFor(modelName, visionFlag) {
  const vision = detectVision({ model: modelName ?? '', vision: visionFlag ?? null });
  return vision ? ['text', ...VISION_INPUT_TYPES] : ['text'];
}

function modelCards(cfg, credential) {
  const names = new Set([cfg.model, ...(cfg.models || [])]);
  names.delete('');
  return [...names].map((name) => ({
    type: 'chat_model', name, label: name, status: 'active', deprecated_at: null,
    input_types: inputTypesFor(name, cfg.vision), output_types: ['text'],
    context_size: 128000, output_size: 16384,
    parameter_schema: {
      type: 'object',
      properties: {
        temperature: { type: 'number', title: 'Temperature', minimum: 0, maximum: 2 },
        ...thinkingParameterProperties({ ...cfg, ...(credential?.data?.base_url ? { baseURL: credential.data.base_url } : {}), model: name }),
      }
    },
    parameters_overrides: {}
  }));
}

async function serveStatic(path, res, uiResources) {
  const resources=uiResources?.()||{},versioned=/^\/ui\/(ui-\d+)\/(.*)$/.exec(path);
  let root=DIST_DIR,file;
  if(path.startsWith('/ui/')){
    if(!versioned||!resources.versions?.has(versioned[1]))return apiError(res,404,'UI version not found');
    root=resources.versions.get(versioned[1]);file=versioned[2];
  }else if(path==='/'||path==='/index.html'||!extname(path)){
    root=resources.activeDirectory||DIST_DIR;file='index.html';
  }else file=path.slice(1); // /assets always serves bundled resources for old windows.
  try{file=decodeURIComponent(file);}catch{return apiError(res,400,'Invalid asset path');}
  if(file.includes('\\')||file.split('/').some(part=>part==='..')||file==='release.json')return apiError(res,403,'forbidden');
  const full=resolve(root,file),within=relative(resolve(root),full);
  if(!within||within.startsWith('..')||isAbsolute(within))return apiError(res,403,'forbidden');
  try{
    const st=await stat(full);if(!st.isFile())return apiError(res,404,'Asset not found');
    const data=await readFile(full),isHtml=(MIME[extname(full)]||'').startsWith('text/html');
    res.writeHead(200,{'content-type':MIME[extname(full)]||'application/octet-stream','cache-control':isHtml?'no-store':versioned?'public, max-age=31536000, immutable':'no-cache','x-content-type-options':'nosniff'});
    return res.end(data);
  }catch{return apiError(res,404,'前端资源不存在或尚未构建');}
}

export { CREDENTIAL_SCHEMAS, DIST_DIR, EXTRA_BIN_DIRS, MIME, TORA_CRED_ID, VISION_INPUT_TYPES, apiError, builtinCredential, coveyAccountOrigin, coveyCredential, enabledModels, findTsserverNear, hubView, inputTypesFor, isCustomModel, isLoopbackHost, isLoopbackOrigin, isPageNavigation, json, loadSymbolIndexStats, modelCards, readBody, serveStatic, whichSync };
