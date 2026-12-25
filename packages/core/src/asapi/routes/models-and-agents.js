import { normalizeProtocol, resolveModelProtocol } from '../../api-protocols.js';
import { isOfficialModelGateway } from '../../builtin-models.js';
import { loadConfig, saveConfig, syncEffectiveModel } from '../../config.js';
import { isCustomModel, json, readBody, apiError } from './shared.js';
import { listAgents, getAgent } from '../store.js';
import { NEXT } from './next.js';

/** 模型列表与只读 Agent */
export async function routeModelsAndAgents({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 多模型列表（设置窗口"模型"板块） ----------
  let mm;
  // 列表：apiKey 不回明文
  if (p === '/admin/models-config' && method === 'GET') {
    const cfg = loadConfig();
    const items = (Array.isArray(cfg.modelList) ? cfg.modelList : []).filter(isCustomModel).map((m) => ({
      id: m.id, provider: m.provider, label: m.label, model: m.model,
      baseURL: m.baseURL, enabled: !!m.enabled, apiKeySet: !!m.apiKey,
      protocol: normalizeProtocol(m.protocol),
      vision: typeof m.vision === 'boolean' ? m.vision : null
    }));
    return json(res, 200, { models: items });
  }
  // 全量替换本地镜像：登录后前端把云端 /models 拉到的完整列表写进来，
  // 覆盖本地 config.modelList（core 运行时读它合成凭证）。PUT 语义 =
  // 完全以请求体为准，不是增量合并。
  if (p === '/admin/models-config' && method === 'PUT') {
    try {
      const body = await readBody(req);
      const models = Array.isArray(body.models) ? body.models : [];
      // Keep each model's protocol across mirror rewrites: match the previous local entry by id,
      // or by provider + endpoint + model for rows the cloud recreated.
      const previousList = Array.isArray(loadConfig().modelList) ? loadConfig().modelList : [];
      const modelKey = (m) => `${String(m?.provider ?? 'custom')}|${String(m?.baseURL ?? '').trim().replace(/\/+$/, '')}|${String(m?.model ?? '').trim().toLowerCase()}`;
      const previousFor = (m) => previousList.find((x) => x.id && x.id === m.id) ?? previousList.find((x) => modelKey(x) === modelKey(m));
      const list = models
		.filter(isCustomModel)
        .map((m) => ({
          id: typeof m.id === 'string' && m.id ? m.id : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          provider: String(m.provider ?? 'custom'),
          label: String(m.label ?? m.provider ?? ''),
          model: String(m.model ?? '').trim(),
          baseURL: String(m.baseURL ?? '').trim().replace(/\/+$/, ''),
          protocol: resolveModelProtocol(m, previousFor(m)),
          apiKey: String(m.apiKey ?? ''),
          enabled: m.enabled !== false,
          ...(m.vision === null || typeof m.vision === 'boolean' ? { vision: m.vision } : {}),
        }))
        .filter((m) => m.model && /^https?:\/\//.test(m.baseURL));
      saveConfig({ modelList: list });
      const next = syncEffectiveModel();
      return json(res, 200, { status: 'ok', count: list.length, effective: { baseURL: next.baseURL, model: next.model, apiKeySet: !!next.apiKey } });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  // 添加（支持批量：body.models: string[] 一次加多个，复用同一 baseURL/apiKey/provider；
  //       apiKey 留空时从同 provider+baseURL 已有条目复用——同一供应商多个模型只需填一次 key）
  if (p === '/admin/models-config' && method === 'POST') {
    try {
      const body = await readBody(req);
      const baseRaw = String(body.baseURL ?? '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//.test(baseRaw)) return apiError(res, 422, 'baseURL 必须是 http(s) 地址');
      if (isOfficialModelGateway(baseRaw)) return apiError(res, 422, '官方模型服务已下线，请配置自定义模型地址');
      const cfg = loadConfig();
      const list = Array.isArray(cfg.modelList) ? [...cfg.modelList] : [];
      const provider = String(body.provider ?? 'custom');
      const protocol = normalizeProtocol(body.protocol);
      const label = String(body.label ?? body.provider ?? '自定义');
      const apiKeyRaw = String(body.apiKey ?? '').trim();
      // 同供应商+baseURL 已有条目：apiKey 留空时复用其 key（同一 Key 加多模型的核心）
      const sibling = list.find((x) => x.provider === provider && x.baseURL === baseRaw);
      const apiKey = apiKeyRaw || sibling?.apiKey || '';
      const vision = typeof body.vision === 'boolean' ? body.vision : (sibling && typeof sibling.vision === 'boolean' ? sibling.vision : null);
      const models = Array.isArray(body.models) && body.models.length
        ? body.models.map((s) => String(s).trim()).filter(Boolean)
        : [String(body.model ?? '').trim()].filter(Boolean);
      if (models.length === 0) return apiError(res, 422, 'model 不能为空');
      let added = 0, updated = 0;
      for (const model of models) {
        const dup = list.findIndex((x) => x.provider === provider && normalizeProtocol(x.protocol) === protocol && x.model.toLowerCase() === model.toLowerCase());
        if (dup >= 0) {
          if (apiKey) list[dup] = { ...list[dup], apiKey, baseURL: baseRaw };
          list[dup].vision = vision;
          list[dup].enabled = true;
          updated++;
        } else {
          list.push({
            id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            provider, label, model, baseURL: baseRaw, protocol, apiKey, enabled: true, vision,
          });
          added++;
        }
      }
      saveConfig({ modelList: list });
      const next = syncEffectiveModel();
      return json(res, 200, { status: 'ok', added, updated, effective: { baseURL: next.baseURL, model: next.model, apiKeySet: !!next.apiKey } });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  // 编辑：PATCH /admin/models-config/:id（apiKey 空/缺省 = 保留原值）
  if ((mm = p.match(/^\/admin\/models-config\/([\w-]+)\/toggle$/)) && method === 'POST') {
    try {
      const body = await readBody(req);
      const cfg = loadConfig();
      const list = Array.isArray(cfg.modelList) ? [...cfg.modelList] : [];
      const idx = list.findIndex((x) => x.id === mm[1]);
      if (idx < 0) return apiError(res, 404, '模型不存在');
      list[idx].enabled = body.enabled !== false;
      saveConfig({ modelList: list });
      const next = syncEffectiveModel();
      return json(res, 200, { status: 'ok', effective: { baseURL: next.baseURL, model: next.model, apiKeySet: !!next.apiKey } });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if ((mm = p.match(/^\/admin\/models-config\/([\w-]+)$/))) {
    try {
      const cfg = loadConfig();
      const list = Array.isArray(cfg.modelList) ? [...cfg.modelList] : [];
      const idx = list.findIndex((x) => x.id === mm[1]);
      if (idx < 0) return apiError(res, 404, '模型不存在');
      if (method === 'PATCH') {
        const body = await readBody(req);
        if (typeof body.baseURL === 'string' && isOfficialModelGateway(body.baseURL)) {
          return apiError(res, 422, '官方模型服务已下线，请配置自定义模型地址');
        }
        if (typeof body.model === 'string' && body.model.trim()) list[idx].model = body.model.trim();
        if (typeof body.baseURL === 'string' && /^https?:\/\//.test(body.baseURL.trim())) {
          list[idx].baseURL = body.baseURL.trim().replace(/\/+$/, '');
        }
        if (typeof body.apiKey === 'string' && body.apiKey.trim()) list[idx].apiKey = body.apiKey.trim();
        if (typeof body.label === 'string' && body.label.trim()) list[idx].label = body.label.trim();
        if (body.protocol !== undefined) list[idx].protocol = normalizeProtocol(body.protocol);
        if (typeof body.enabled === 'boolean') list[idx].enabled = body.enabled;
        // vision：true/false 强制开关；null 恢复「按模型名自动判断」
        if (body.vision === null || typeof body.vision === 'boolean') list[idx].vision = body.vision;
        saveConfig({ modelList: list });
      } else if (method === 'DELETE') {
        list.splice(idx, 1);
        saveConfig({ modelList: list });
      }
      const next = syncEffectiveModel();
      return json(res, 200, { status: 'ok', effective: { baseURL: next.baseURL, model: next.model, apiKeySet: !!next.apiKey } });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }

  if (p === '/agent/' && method === 'GET') {
    const agents = listAgents();
    return json(res, 200, { agents, total: agents.length });
  }
  let m;
  // Agent 角色功能已整套移除：只保留内置 Covey 的只读查询。
  if ((m = p.match(/^\/agent\/([\w-]+)$/))) {
    if (method === 'GET') {
      const agent = getAgent(m[1]);
      return agent ? json(res, 200, agent) : apiError(res, 404, 'agent 不存在');
    }
  }

  return NEXT;
}
