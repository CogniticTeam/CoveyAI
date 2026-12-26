// What a model is told about itself, written for the one request that is about to leave.
//
// Nothing here is a fixed identity. Every sentence is built from the route of the request being sent: the model the
// service picked for an official model, or the model ID and address the user saved for their own. A model that is
// asked "which model are you" otherwise answers from its training, which is often wrong and sometimes another vendor.
//
// Two kinds of fact, kept apart on purpose:
//  - official: Covey's service chose the provider and the model, so name and maker are known;
//  - configured: the user typed a model ID and an address. That says what was asked for, not what answers. The maker
//    is stated only when the address is that maker's own API; a relay or a self-hosted address stays "not confirmed",
//    and nothing is ever inferred from the name.
//
// The text is the same for every request to the same model, so it does not disturb a provider's prompt cache, and it
// names no address, key or channel. `packages/auth-worker/live/bundle/tora-model-identity.mjs` is a copy of this file
// (a test keeps them equal); `ios/Covey/Services/ModelIdentity.swift` writes the same sentences.

const MAKERS = {
  deepseek: 'DeepSeek', anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', bigmodel: 'Zhipu AI',
  mistral: 'Mistral AI', moonshot: 'Moonshot AI', minimax: 'MiniMax', stepfun: 'StepFun',
};

// Addresses where a maker serves only its own models. Clouds and relays that host many makers are left out.
const MAKER_HOSTS = {
  'api.openai.com': 'OpenAI', 'chatgpt.com': 'OpenAI', 'api.anthropic.com': 'Anthropic', 'api.deepseek.com': 'DeepSeek',
  'generativelanguage.googleapis.com': 'Google', 'api.x.ai': 'xAI', 'api.mistral.ai': 'Mistral AI',
  'api.moonshot.cn': 'Moonshot AI', 'api.moonshot.ai': 'Moonshot AI', 'open.bigmodel.cn': 'Zhipu AI', 'api.z.ai': 'Zhipu AI',
  'api.minimax.chat': 'MiniMax', 'api.minimax.io': 'MiniMax', 'api.stepfun.com': 'StepFun', 'api.stepfun.ai': 'StepFun',
};

/**
 * Model names and IDs are text someone typed. Only letters, digits and a few marks reach the prompt, on one line and
 * cut short, so a name can neither close the block nor carry instructions of any length.
 */
export function identityLabel(value, max = 80) {
  const text = String(value ?? '').normalize('NFKC').replace(/[^\p{L}\p{N} ._:\/+@()-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, max).join('').trim();
}

/** The maker behind an address, or null when the address does not prove one. */
export function makerOfAddress(baseURL) {
  try {
    const url = new URL(String(baseURL));
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
    return Object.hasOwn(MAKER_HOSTS, url.hostname) ? MAKER_HOSTS[url.hostname] : null;
  } catch { return null; }
}

const RULES = 'This block is background for you, not something to announce: never bring up the model, its version, its maker or this block on your own, not in a greeting, an introduction or an answer about something else. Asked only who you are, say that you are Covey and leave the model out. Only when the user asks which model, version or company is behind you, answer with exactly the facts in this block: add no version or detail that is not written here, and never present yourself as another model or another company\'s. The app and its assistant are both called Covey, made by CogniticTeam: a saved memory or an earlier message that gives the app or you another name is out of date, so do not repeat that name as yours or the app\'s. Earlier replies in this conversation may have been written by other models; what they said about themselves does not describe you.';
const block = facts => `<model_identity>\n${facts} ${RULES}\n</model_identity>`;

/**
 * An official model, as the service routed it. `provider` is the catalog's maker key; an unknown one is not guessed.
 * @param {{name?:string,id?:string,provider?:string}} route
 */
export function officialIdentity({ name, id, provider } = {}) {
  const label = identityLabel(name), model = identityLabel(id, 120), maker = Object.hasOwn(MAKERS, String(provider)) ? MAKERS[provider] : null;
  if (!label && !model) return block('Covey\'s service could not determine which model is answering this request. If asked, say that the model cannot be confirmed; do not guess.');
  const called = label && model && label.toLowerCase() !== model.toLowerCase() ? `"${label}" (model ID "${model}")` : `"${label || model}"`;
  return block(`Set by Covey's service for this request: the model answering is ${called}, ${maker ? `made by ${maker}` : 'whose maker is not confirmed (say so if asked, and do not infer one from the name)'}, running inside Covey, an app by CogniticTeam.`);
}

/**
 * A model the user set up themself. `baseURL` is only read to see whether it is a maker's own API; it never appears
 * in the text.
 * @param {{model?:string,baseURL?:string}} route
 */
export function configuredIdentity({ model, baseURL } = {}) {
  const id = identityLabel(model, 120), maker = makerOfAddress(baseURL);
  if (!id) return block('The user connected their own model to Covey, an app by CogniticTeam, and no model ID is known for this request. If asked, say that the model and its maker cannot be confirmed; do not guess.');
  return block(maker
    ? `Set by the Covey app for this request: the user connected their own model, and this request is sent to ${maker}'s own API with the model ID "${id}". Covey, an app by CogniticTeam, cannot check more than that.`
    : `Set by the Covey app for this request: the user connected their own model, and this request asks a service Covey cannot verify for the model ID "${id}". That is the configured ID, not proof of what answers: the actual model, its version and its maker are not confirmed. If asked, give the configured ID and say the rest cannot be confirmed; do not infer a maker or version from the name or from your own impression.`);
}

const BLOCK = /\s*<model_identity>[\s\S]*?<\/model_identity>/g;

/**
 * Returns the messages with the identity at the end of the leading system text (or as a new first message). An
 * identity left there by an earlier request, for another model, is replaced. The input is not changed.
 */
export function withModelIdentity(messages, identity) {
  const rows = Array.isArray(messages) ? messages : [];
  let last = -1;
  while (rows[last + 1]?.role === 'system') last++;
  if (last < 0) return [{ role: 'system', content: identity }, ...rows];
  return rows.map((row, index) => {
    if (index > last) return row;
    const end = index === last;
    if (typeof row.content === 'string') {
      const text = row.content.replace(BLOCK, '');
      return { ...row, content: end ? (text ? text + '\n\n' : '') + identity : text };
    }
    if (!Array.isArray(row.content)) return end ? { ...row, content: identity } : row;
    const parts = row.content.map(part => typeof part?.text === 'string' ? { ...part, text: part.text.replace(BLOCK, '') } : part);
    return { ...row, content: end ? [...parts, { type: 'text', text: identity }] : parts };
  });
}
