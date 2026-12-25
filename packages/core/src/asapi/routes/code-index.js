import { loadConfig } from '../../config.js';
import { realpathAllowMissing } from '../../security.js';
import { buildSymbolIndex } from '../../tools/lsp.js';
import { indexStats, buildSemanticIndex } from '../../tools/semantic.js';
import { apiError, loadSymbolIndexStats, json, readBody, whichSync, findTsserverNear } from './shared.js';
import { loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';

/** 代码索引 */
export async function routeCodeIndex({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 代码索引（符号 / 语义倒排）----------
  if (p === '/admin/index' && method === 'GET') {
    const cwd = q.cwd || (q.session_id ? (loadSessionRecord(q.session_id)?.config?.cwd || null) : null);
    if (!cwd) return apiError(res, 422, '需要 cwd 或带工作目录的 session_id');
    const sym = loadSymbolIndexStats(cwd);
    return json(res, 200, { cwd, semantic: indexStats(cwd), symbols: sym });
  }
  if (p === '/admin/index' && method === 'POST') {
    try {
      const body = await readBody(req).catch(() => ({}));
      const cwd = body?.cwd || q.cwd || (q.session_id ? (loadSessionRecord(q.session_id)?.config?.cwd || null) : null);
      if (!cwd) return apiError(res, 422, '需要 cwd 或带工作目录的 session_id');
      const root = realpathAllowMissing(cwd);
      const symbols = buildSymbolIndex(root, { force: body?.force !== false });
      const semantic = buildSemanticIndex(root, { force: body?.force !== false });
      return json(res, 200, { status: 'ok', cwd: root, symbols: { files: symbols.files, count: symbols.symbols.length, reused: symbols.reused }, semantic });
    } catch (e) { return apiError(res, 500, e?.message || String(e)); }
  }
  if (p === '/admin/lsp' && method === 'GET') {
    // 探测本机装了哪些 language server —— 设置页据此给出一键配置
    const known = [
      { ext: '.ts', command: 'typescript-language-server', args: ['--stdio'], label: 'TypeScript / JS' },
      { ext: '.py', command: 'pyright-langserver', args: ['--stdio'], label: 'Python (pyright)' },
      { ext: '.go', command: 'gopls', args: [], label: 'Go' },
      { ext: '.rs', command: 'rust-analyzer', args: [], label: 'Rust' },
      { ext: '.sh', command: 'bash-language-server', args: ['start'], label: 'Shell' }
    ];
    const installed = known.filter((k) => !!whichSync(k.command)).map((k) => {
      const bin = whichSync(k.command);
      const entry = { ...k, path: bin };
      // typescript-language-server 要在**被打开的项目里**找到 typescript，
      // 而绝大多数项目并不装 —— 不给 tsserver.path 它会直接退出，然后用户
      // 只会看到"回退到本地索引"。这里顺手在 server 自己的 node_modules 里
      // 找一个可用的 tsserver，一键配置才真的能用。
      const ts = k.ext === '.ts' ? findTsserverNear(bin) : null;
      if (ts) entry.initializationOptions = { tsserver: { path: ts } };
      return entry;
    });
    const cfg = loadConfig();
    return json(res, 200, {
      installed,
      configured: cfg.lspServers || {},
      hint: '把 installed 里的条目写进 config.json 的 lspServers 即可让 Lsp 工具走真 LSP（不配则用本地索引）',
      // 提示写 path 而不是 command：装在托管 workspace / 非 PATH 目录的服务端用
      // command 名会 spawn 失败，而失败是静默回退的 —— 用户会以为"配了没用"。
      pathHint: '建议把 path（绝对路径）写进 lspServers 的 command 字段'
    });
  }

  return NEXT;
}
