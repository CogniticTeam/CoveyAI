import { normalizeProtocol } from '../../api-protocols.js';
import { isBuiltinCredential, BUILTIN_PROVIDER_TYPE, builtinAuth } from '../../builtin-models.js';
import { codexOwnerReady, codexStatus, codexModelCards, CODEX_CREDENTIAL_ID, CODEX_PROVIDER } from '../../codex-auth.js';
import { loadConfig } from '../../config.js';
import { enabledModels, coveyCredential, builtinCredential, json, CREDENTIAL_SCHEMAS, readBody, apiError } from './shared.js';
import { listCredentials, createCredential, updateCredential, deleteCredential } from '../store.js';
import { NEXT } from './next.js';

/** 凭证 */
export async function routeCredentials({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- Credential ----------
  // 合并手动凭证 + 设置窗口模型列表合成的 cocode-models（仅在有启用模型时出现）
  if (p === '/credential/' && method === 'GET') {
    const cfg = loadConfig();
    await codexOwnerReady();
    const codex = codexStatus().connected && codexModelCards().length ? [{ id: CODEX_CREDENTIAL_ID, user_id: 'local', editable: false, created_at: 0, updated_at: 0, data: { type: CODEX_PROVIDER, name: 'Codex', provider: 'openai', source: 'codex-subscription' } }] : [];
    const credentials = [
      ...listCredentials().filter(item => !isBuiltinCredential(item.id) && item.data?.type !== BUILTIN_PROVIDER_TYPE),
      ...(enabledModels(cfg).length ? [coveyCredential(cfg)] : []),
      ...(builtinAuth({}).authToken ? [builtinCredential()] : []),
      ...codex,
    ];
    return json(res, 200, { credentials, total: credentials.length });
  }
  if (p === '/credential/schemas' && method === 'GET') {
    return json(res, 200, CREDENTIAL_SCHEMAS);
  }
  if (p === '/credential/' && method === 'POST') {
    const body = await readBody(req);
    if (body.data?.type !== 'openai_compatible') return apiError(res, 422, '仅支持 openai_compatible');
    if (!body.data?.base_url) return apiError(res, 422, 'base_url 不能为空');
    const cred = createCredential({ ...body.data, protocol: normalizeProtocol(body.data.protocol) });
    return json(res, 200, { credential_id: cred.id });
  }
  if ((m = p.match(/^\/credential\/([\w-]+)$/))) {
    if (method === 'PATCH') {
      const body = await readBody(req);
      const data = body.data?.protocol !== undefined ? { ...body.data, protocol: normalizeProtocol(body.data.protocol) } : body.data;
      const cred = updateCredential(m[1], data || {});
      return cred ? json(res, 200, cred) : apiError(res, 404, '凭证不存在');
    }
    if (method === 'DELETE') {
      deleteCredential(m[1]);
      return json(res, 200, { status: 'ok' });
    }
  }

  return NEXT;
}
