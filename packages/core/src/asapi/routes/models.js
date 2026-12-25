import { BUILTIN_PROVIDER_TYPE, builtinAuth, getBuiltinModels } from '../../builtin-models.js';
import { CODEX_PROVIDER, codexOwnerReady, refreshCodexCatalog, codexModelCards } from '../../codex-auth.js';
import { loadConfig } from '../../config.js';
import { thinkingParameterProperties } from '../../model.js';
import { json, VISION_INPUT_TYPES, enabledModels, inputTypesFor, modelCards } from './shared.js';
import { getCredential } from '../store.js';
import { NEXT } from './next.js';

/** 模型卡片 */
export async function routeModels({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- Model ----------
  // 优先用设置窗口模型列表的启用项；为空时退回内置默认
  if (p === '/model/' && method === 'GET') {
    const cfg = loadConfig();
    if (q.provider === CODEX_PROVIDER) {
      await codexOwnerReady();
      await refreshCodexCatalog();
      const cards = codexModelCards();
      return json(res, 200, { models: cards, total: cards.length });
    }
    if(q.provider===BUILTIN_PROVIDER_TYPE) {
      const cards = builtinAuth({}).authToken ? getBuiltinModels().filter(model => model.enabled !== false).map(model => ({
        type: 'chat_model', name: model.id, label: model.name, status: 'active', deprecated_at: null,
        input_types: [...new Set(['text', ...(model.inputTypes ?? VISION_INPUT_TYPES)])], output_types: ['text'],
        context_size: model.context, output_size: model.maxOutput ?? 16384,
        parameter_schema: { type: 'object', properties: thinkingParameterProperties({ provider:'tochat-official', model:model.id }) },
        parameters_overrides: {},
      })) : [];
      return json(res,200,{models:cards,total:cards.length});
    }
    const enabled = enabledModels(cfg);
    const credential = q.credential_id ? getCredential(q.credential_id) : null;
    const cards = enabled.length
      ? enabled.map((x) => ({
          type: 'chat_model', name: x.model, label: `${x.label || x.provider} / ${x.model}`,
          status: 'active', deprecated_at: null,
          input_types: inputTypesFor(x.model, x.vision), output_types: ['text'],
          context_size: 128000, output_size: 16384,
          parameter_schema: {
            type: 'object',
            properties: {
              temperature: { type: 'number', title: 'Temperature', minimum: 0, maximum: 2 },
              ...thinkingParameterProperties(credential?.data?.base_url
                ? { ...cfg, baseURL: credential.data.base_url, protocol: credential.data.protocol, model: x.model }
                : { ...cfg, ...x }),
            }
          },
          parameters_overrides: {}
        }))
      : modelCards(cfg, credential);
    return json(res, 200, { models: cards, total: cards.length });
  }
  if (p === '/tts-model/' || p === '/embedding-model/') {
    return json(res, 200, { models: [], total: 0 });
  }

  return NEXT;
}
