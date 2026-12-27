// Which official models each Desktop mode offers. Official Claude models belong to Covey mode only; models the user
// connects with their own key work in both. The service applies the same rule (auth-worker tora-claude-mode.mjs).
import { currentOfficialModel } from './builtin-models.js';
import { sessionModelSource } from './session-mode.js';
import { normalizeTitleLanguage } from './title-rules.js';
import { officialModelAllowedIn } from './workspace-model-rule.js';

const TEXT = {
  zh: '官方 Claude 模型只能在 Covey 模式使用，请换一个模型',
  'zh-TW': '官方 Claude 模型只能在 Covey 模式使用，請換一個模型',
  en: 'Official Claude models work only in Covey mode. Choose another model.',
};

/** Whether a conversation may run on this model choice. */
export const modelAllowedInSession = config => config?.workspace_mode === 'covey' || sessionModelSource(config) !== 'official' ||
  officialModelAllowedIn('corvo', currentOfficialModel(config?.chat_model_config?.model));

/** Why a conversation cannot run on its model, in the language it was started in; '' when it can. */
export function sessionModelRefusal(config) {
  if (modelAllowedInSession(config)) return '';
  const language = normalizeTitleLanguage(config?.title_language) || 'zh';
  return TEXT[language === 'zh-HK' ? 'zh-TW' : language] ?? (language === 'lzh' ? TEXT['zh-TW'] : TEXT.en);
}
