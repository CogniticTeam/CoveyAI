// The language a model thinks in.
//
// The thinking text is shown to the user, but no provider has a setting for its language: DeepSeek's
// `reasoning_content` and Claude's summaries simply come out in whatever the model picks. Prompts and tool results
// here are largely English, so models drifted to English even while answering in Chinese. Asking in the system prompt
// is the only control there is, and a model may still not follow it every time.
//
// The text depends only on the interface language kept with the conversation, never on the message, so the system
// prompt stays the same between turns and the provider's prompt cache holds.
// `ios/Covey/Services/CoveyPrompt.swift` writes the same sentences.
import { TITLE_LANGUAGES, normalizeTitleLanguage } from './title-rules.js';

/** @param {string} [language] interface language, used only when the user's own messages do not show one */
export function thinkingLanguageRule(language) {
  const code = normalizeTitleLanguage(language);
  const fallback = code ? ` If the user's language is not evident, think in ${TITLE_LANGUAGES[code]}.` : '';
  // A line in Chinese itself: these are the users who saw English thinking.
  const chinese = code === 'zh-TW' || code === 'zh-HK' ? ' 使用者用中文提問時，思考過程從第一句起就用中文書寫。'
    : code === 'zh' ? ' 用户用中文提问时，思考过程从第一句起就用中文书写。' : '';
  return `The user can read your thinking. Write all of it, including reasoning summaries and the thinking between tool calls, in the language the user writes to you in, from the first sentence on. Do not switch to English because these instructions, tool results, files or quoted text are in English; keep code, commands, names and quotations as they are. If the user asks for another thinking language, use that one.${fallback}${chinese}`;
}
