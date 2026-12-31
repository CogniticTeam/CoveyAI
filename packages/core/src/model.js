import {isRetiredDoubao} from './retired-doubao.js';
import { replyTaskFetch } from './reply-task-fetch.js';
import { isOfficialClaudeModel, isOfficialDeepSeekModel } from './builtin-models.js';
import { anthropicCompletion, anthropicThinkingParameters } from './anthropic.js';
import { CODEX_PROVIDER, CODEX_BASE_URL } from './codex-protocol.js';
import { createHash, randomUUID } from 'node:crypto';
import { brokenReplyError, streamFault, contentFilterError, contextLengthError, emptyResponseError, markRefusal, outputLimitError, unsupportedToolsError, modelFetch, modelConnectionError, readModelResponse } from './model-transport.js';
import { normalizeProtocol } from './api-protocols.js';
import { hoistToolImages } from './tool-images.js';
import { limitPictures } from './harness/official-limits.js';
import { sanitizeLoneSurrogates, normalizeUsage } from './model-utils.js';
import { configuredIdentity, withModelIdentity } from './model-identity.js';

// Covey 模型接入层：OpenAI Chat/Responses、Claude Messages、Gemini GenerateContent
// 零依赖实现：fetch + 手写 SSE 解析，支持流式与工具调用聚合
//
// 能力探测：部分 OpenAI 兼容接口并不实现 function calling（一些小模型网关、
// 老版本 vLLM 等）。只有服务商明确拒绝工具能力时才降级为文本 ReAct。
// 按实际协议、端点与模型分别缓存能力。
const toolSupport = new Map();

function protocolForConfig(cfg) {
  return cfg?.protocol ? normalizeProtocol(cfg.protocol)
    : cfg?.provider === 'anthropic' || /^https:\/\/api\.anthropic\.com\/v1\/?$/i.test(cfg?.baseURL) ? 'anthropic_messages' : 'openai_chat';
}

const capabilityKey = (cfg) => `${protocolForConfig(cfg)}|${String(cfg?.baseURL || '').replace(/\/+$/, '')}|${cfg?.model || ''}`;

export function getToolSupport(cfg) {
  return toolSupport.get(capabilityKey(cfg)) ?? true;
}

export function markToolUnsupported(cfg) {
  toolSupport.set(capabilityKey(cfg), false);
}

export function markToolSupported(cfg) {
  toolSupport.set(capabilityKey(cfg), true);
}

/** 仅测试用：清空能力缓存 */
export function resetToolSupportCache() {
  toolSupport.clear();
}

export const SYSTEM_PROMPT = `You are Covey's coding and task-execution agent. Follow the user's task and project instructions. Use relevant skills when they help. For complex tasks, work in verifiable steps. Ask one concise question when missing information prevents a safe decision.
When asked to implement or fix code in a workspace, apply the change there. Read the named files and relevant tests to learn the actual data shapes and match complete edit regions. Use Glob or Grep for unknown locations. Preserve unrelated changes.
Run requested checks in order. For a failing test, trace one concrete input to the first incorrect value, make the smallest justified change, and rerun it. Check the supported input types, failure cases and boundaries in the request. Report any unchecked behavior.
For a routine verified edit, finish with the change and check result in two short lines unless the user requests more detail. Report any remaining limits in the user's language.`;


/**
 * 常见支持视觉输入的模型名（用于决定要不要把图片作为 image_url 发出）。
 * 注意：
 *  - Anthropic 新命名（claude-sonnet-4-5 / claude-opus-4-1）不含 "claude-3"/"claude-4"
 *    子串，必须按档位词（opus/sonnet/haiku）匹配；
 *  - o1-mini / o3-mini 是纯文本，要用负向前瞻排除；
 *  - 名字含 vision / multimodal 的直接兜底，其余按家族精确匹配，
 *    避免误放纯文本变体（如 doubao-pro、grok-3、kimi-k2、qwq、glm-4.6）。
 */
const VISION_MODEL_RE = /(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-[56]|o1(?!-mini)|o3(?!-mini)|o4|claude-(?:[3-9]|opus|sonnet|haiku)|gemini|gemma-3|qwen[\d.]*[-_]?vl|qvq|deepseek-vl|kimi-(?:latest|vl|vision)|vision|multimodal|llava|minicpm-v|internvl|pixtral|grok-4|grok.*vision|step-1[vo]|step-3\.7-flash|glm-4v|glm-\d\.\dv|ernie.*vl|molmo|cogvlm)/i;

export function detectVision(cfg) {
  if (cfg?.vision === true) return true;
  if (cfg?.vision === false) return false;
  // DeepSeek V4.1 Flash 的正式 API 名称；显式关闭视觉的配置仍优先。
  if (/(?:^|\/)deepseek-flash$/i.test(String(cfg?.model || ''))) return true;
  return VISION_MODEL_RE.test(String(cfg?.model || ''));
}

function thinkingRoute(cfg) {
  const officialOpenAI = /^https:\/\/api\.openai\.com\/v1\/?$/i.test(cfg.baseURL);
  const nativeDeepSeek = (cfg.provider === 'tochat-official' && isOfficialDeepSeekModel(cfg.model)) || /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(cfg.baseURL);
  const openAICompatible = officialOpenAI || (cfg.provider === 'tochat-official' && cfg.model === 'gpt-6.1-sol');
  const officialGoogle = (cfg.provider === 'tochat-official' && cfg.model === 'gemini-3.8-flash') || /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/?$/i.test(cfg.baseURL);
  return { nativeDeepSeek, openAICompatible, officialGoogle, openAIReasoningModel: openAICompatible && /^(?:o[1-9](?:[.-]|$)|gpt-[5-9](?:[.-]|$))/i.test(cfg.model) };
}

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const DEEPSEEK_EFFORTS = ['low', 'high', 'max'];
// Official Claude models always think; the level sets how much. Anthropic's default is medium, high on Fable.
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const claudeDefaultEffort = model => /fable/i.test(model) ? 'high' : 'medium';
const officialClaude = client => client.provider === 'tochat-official' && isOfficialClaudeModel(client.model);
/**
 * 把任意思考强度换成模型支持的最接近档位（同距离取更高一档），不认识的值回到默认档。
 * 例如 DeepSeek 只有 low/high/max：medium→high，xhigh→max，minimal→low。
 */
export function nearestEffort(levels, desired, fallback = levels.includes('high') ? 'high' : levels[0]) {
  if (levels.includes(desired)) return desired;
  const at = EFFORT_ORDER.indexOf(desired);
  if (at < 0) return fallback;
  let best = fallback, distance = Infinity;
  for (const level of levels) {
    const d = Math.abs(EFFORT_ORDER.indexOf(level) - at);
    if (EFFORT_ORDER.includes(level) && (d < distance || (d === distance && EFFORT_ORDER.indexOf(level) > EFFORT_ORDER.indexOf(best)))) { best = level; distance = d; }
  }
  return best;
}
/**
 * DeepSeek 原生思考参数。关闭思考时只发 thinking.disabled，不带 reasoning_effort：
 * DeepSeek 与 Covey 官方网关都只认 low/high/max，发 'none' 会被拒（“此模型不支持该思考强度”）。
 */
export function deepSeekThinkingExtra(client) {
  return client.thinking
    ? { thinking: { type: 'enabled' }, reasoning_effort: nearestEffort(DEEPSEEK_EFFORTS, client.thinkingEffort ?? 'high') }
    : { thinking: { type: 'disabled' } };
}

export function thinkingParameterProperties(cfg) {
  if (cfg.provider === CODEX_PROVIDER) return {};
  if (cfg.protocol === 'openai_responses') {
    return /^(?:o[1-9](?:[.-]|$)|gpt-[5-9](?:[.-]|$))/i.test(cfg.model)
      ? { thinking: { type: 'boolean', default: true }, thinkingEffort: { type: 'string', enum: ['low', 'medium', 'high'], default: 'high' } }
      : {};
  }
  if (cfg.protocol === 'gemini_generate') {
    return /^gemini-2\.5-/i.test(cfg.model) ? { thinking: { type: 'boolean', default: true } } : {};
  }
  if (cfg.provider === 'anthropic' || cfg.protocol === 'anthropic_messages' || /^https:\/\/api\.anthropic\.com\/v1\/?$/i.test(cfg.baseURL)) return anthropicThinkingParameters(cfg.model);
  if (officialClaude(cfg)) return { thinkingEffort: { type: 'string', enum: CLAUDE_EFFORTS, default: claudeDefaultEffort(cfg.model) } };
  const route = thinkingRoute(cfg);
  if (route.nativeDeepSeek && /^deepseek-(?:flash|v4-pro)$/i.test(cfg.model)) return {
    thinking: { type: 'boolean', default: true },
    thinkingEffort: { type: 'string', enum: ['low', 'high', 'max'], default: 'high' },
  };
  // Tool-using sessions on these Chat Completions models require reasoning disabled.
  if (route.openAICompatible && cfg.provider !== 'tochat-official' && /^gpt-6-(?:sol|luna)(?:-|$)/i.test(cfg.model)) return {
    thinkingEffort: { type: 'string', enum: ['none'], default: 'none' },
  };
  if ((route.openAIReasoningModel && !/^o1-(?:mini|preview)(?:-|$)/i.test(cfg.model) && !/(?:^|-)pro(?:-|$)/i.test(cfg.model)) || (route.officialGoogle && /^gemini-(?:[3-9](?:[.-]|$)|2\.5-)/i.test(cfg.model))) return {
    thinkingEffort: { type: 'string', enum: ['low', 'medium', 'high'], default: 'high' },
  };
  return {};
}

export const COVEY_PLAIN_CHAT_NOTE = '本月 Covey 额度已用完，这一轮只能普通聊天，不能使用任何工具。请直接回答；如果用户要求执行操作，说明额度会在下月 1 日重置，也可以升级套餐或切换到自定义模型继续工作。';

/** 不带工具的普通聊天请求：去掉工具定义、工具调用与工具结果。 */
export function coveyPlainChatBody(body) {
  const messages = [];
  for (const message of body.messages) {
    if (message.role === 'tool') continue;
    if (message.role === 'assistant' && message.tool_calls) {
      const { tool_calls: _calls, ...rest } = message;
      const text = Array.isArray(rest.content) ? rest.content.some(part => part?.type === 'text' && part.text) : !!rest.content;
      if (text) messages.push(rest);
      continue;
    }
    messages.push(message);
  }
  const first = messages[0];
  if (first?.role === 'system' && typeof first.content === 'string') messages[0] = { ...first, content: `${first.content}\n\n${COVEY_PLAIN_CHAT_NOTE}` };
  else messages.unshift({ role: 'system', content: COVEY_PLAIN_CHAT_NOTE });
  const { tools: _tools, tool_choice: _choice, ...rest } = body;
  return { ...rest, tools: undefined, tool_choice: undefined, messages };
}

export function createClient(cfg) {
  if (isRetiredDoubao(cfg.model, cfg.provider, cfg.baseURL)) throw Error('该模型已下线，请选择其他模型');
  const codex = cfg.provider === CODEX_PROVIDER;
  const protocol = protocolForConfig(cfg);
  if (!codex && !cfg.apiKey && !/localhost|127\.0\.0\.1/.test(cfg.baseURL)) {
    throw new Error('未配置 apiKey：请运行 `covey config` 或设置 TORA_API_KEY（本地模型如 Ollama 可免鉴权）');
  }
  return {
    baseURL: codex ? CODEX_BASE_URL : cfg.baseURL.replace(/\/+$/, ''),
    apiKey: codex ? '' : cfg.apiKey,
    ...(codex ? { codexConnectionId: cfg.codexConnectionId, codexEfforts: cfg.codexEfforts } : {}),
    model: cfg.model,
    provider: cfg.provider,
    protocol,
    tochatMode: cfg.tochatMode,
    appMode: cfg.appMode,
    coveyMode: cfg.coveyMode === true,
    unattended: cfg.unattended === true,
    tochatMessageId: cfg.tochatMessageId,
    ...(cfg.backgroundReplies === false ? { backgroundReplies: false } : {}),
    temperature: cfg.temperature,
    maxTurns: cfg.maxTurns ?? 40,
    // 能力位：tool_calls 由探测结果决定；vision 由模型名/配置推断
    // GPT-6 Astra 的 Chat Completions 不支持 function calling；Responses 协议可正常使用。
    supportsTools: cfg.forceReact || (protocol === 'openai_chat' && /^https:\/\/api\.openai\.com\/v1\/?$/i.test(cfg.baseURL) && /^gpt-6-astra(?:-|$)/i.test(cfg.model))
      ? false : getToolSupport({ ...cfg, protocol }),
    vision: detectVision(cfg),
    // prompt cache：稳定前缀 + 由厂商自动缓存（DeepSeek/智谱）时无需额外字段；
    // 需要显式声明的端点可用 promptCacheKey 传稳定键。
    promptCacheKey: cfg.promptCacheKey ?? null,
    // 深度思考：默认**开启**（用户显式关掉才关，parameters.thinking === false）。
    // 请求参数按端点自适应换挡（见 chatCompletion），解析对 reasoning_content /
    // reasoning 两种增量字段都生效。thinkingEffort 仅对 reasoning_effort 档生效。
    thinking: cfg.thinking !== false,
    thinkingEffort: typeof cfg.thinkingEffort === 'string' ? cfg.thinkingEffort : officialClaude(cfg) ? claudeDefaultEffort(cfg.model) : 'high',
    // structured output：v1 全部走 prompt 强制 + 解析重试，不依赖原生 JSON Schema
    supportsJsonSchema: false,
    // 任务模式（WorkBuddy 式差异化计费）：ask=轻问答 / craft=Agent 任务。
    // 经 X-Covey-Mode 头上送网关计费，缺省 craft（Agent 编码为主场景）。
    mode: String(cfg.mode || '').toLowerCase() === 'ask' ? 'ask' : 'craft',
    // Output cap for short metadata calls (smart input); Agent runs leave it unset.
    ...(Number.isSafeInteger(cfg.maxTokens) && cfg.maxTokens > 0 ? { maxTokens: cfg.maxTokens } : {})
  };
}



/**
 * 调用 chat/completions。返回 { message, usage }。
 * @param {ReturnType<typeof createClient>} client
 * @param {{messages:Array, tools?:Array, signal?:AbortSignal, onDelta?:(text:string)=>void}} opts
 */
/**
 * OpenAI finds the cached start of a conversation again by this key. A one-way hash of the conversation's random id:
 * the same for every request of it, and nothing about the person or the project can be read from it.
 * Only for OpenAI itself and the ChatGPT plan; other services may refuse a field they do not know.
 * Sub-agents begin with other instructions, so they have a key of their own.
 */
export function promptCacheKeyFor({ provider, baseURL }, sessionId, part = '') {
  if (!sessionId || (provider !== CODEX_PROVIDER && !/^https:\/\/api\.openai\.com\/v1\/?$/i.test(baseURL ?? ''))) return null;
  return createHash('sha256').update(`covey-prompt-cache:${sessionId}:${part}`).digest('hex').slice(0, 32);
}

/** 深度思考参数的端点档位缓存：`${baseURL}|${model}` → 'enable_thinking' | 'reasoning_effort' | 'none' */
const thinkingParamCache = new Map();
/** Endpoints that have said how a reply ended (finish_reason) at least once. */
const marksEnd = new Set();

export async function chatCompletion(client, { messages, tools, signal, onDelta, onThinking }) {
	// What the model is told about itself is written here, for the request that is about to leave, from the client that
	// sends it: a retry, a switched model or a subagent on another model each get their own. Official models are told by
	// the gateway, which is the one that picks the provider. Short metadata calls (no system text, or a capped output)
	// are not conversations and stay as they are.
	if (client.provider !== 'tochat-official' && messages[0]?.role === 'system' && !client.maxTokens) {
		messages = withModelIdentity(messages, configuredIdentity({ model: client.model, baseURL: client.baseURL }));
	}
	if (client.provider === CODEX_PROVIDER) {
		const { codexCompletion } = await import('./codex.js');
		return codexCompletion(client, { messages, tools, signal, onDelta, onThinking });
	}
	if (client.protocol === 'openai_responses') {
		const { openAIResponsesCompletion } = await import('./openai-responses.js');
		return openAIResponsesCompletion(client, { messages, tools, signal, onDelta, onThinking });
	}
	if (client.protocol === 'gemini_generate') {
		const { geminiCompletion } = await import('./gemini.js');
		return geminiCompletion(client, { messages, tools, signal, onDelta, onThinking });
	}
	if (client.provider === 'anthropic' || client.protocol === 'anthropic_messages' || /^https:\/\/api\.anthropic\.com\/v1\/?$/i.test(client.baseURL)) {
		return anthropicCompletion(client, { messages, tools, signal, onDelta, onThinking });
	}
	// 只发送 API 标准字段（内部元数据如 tool_name 不上送）。
	// content 支持两种形态：纯字符串，或多模态 parts 数组（[{type:'text'}, {type:'image_url'}]）。
	// 文本部分 / tool_calls.arguments / name 都过一遍 sanitizeLoneSurrogates，
	// 修掉 LLM 流式拼接偶尔留下的半截 emoji，否则上游严格解析器会报 400。
	// 截图从 tool 消息挪到随后的用户消息（见 tool-images.js），历史本身不变。
	const hoisted = hoistToolImages(messages);
	const wire = (client.provider === 'tochat-official' ? limitPictures(hoisted) : hoisted).map((m) => {
		let content = Array.isArray(m.content)
			? m.content.map((part) => (part?.type === 'text' ? { ...part, text: sanitizeLoneSurrogates(part.text ?? '') } : part))
			: sanitizeLoneSurrogates(m.content);
		// 保险丝：确认不支持视觉的模型（vision === false），剥掉历史里的
		// image_url part，否则上游报 400 崩掉整轮。剥完后若数组空掉，
		// 补一条占位文本避免「空 content」。
		if (client.vision === false && Array.isArray(content)) {
			const kept = content.filter((part) => part?.type !== 'image_url');
			if (kept.length < content.length) {
				const hadText = kept.some((part) => part?.type === 'text');
				content = hadText ? kept : [...kept, { type: 'text', text: '[图片附件已省略：当前模型不支持视觉输入]' }];
			}
		}
		const out = { role: m.role, content };
		if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
		if (m.tool_calls) {
			out.tool_calls = m.tool_calls.map((tc) => ({
				...tc,
				function: {
					...tc.function,
					arguments: sanitizeLoneSurrogates(tc.function?.arguments ?? ''),
				},
			}));
		}
		if(client.provider==='tochat-official'&&(/^(?:gpt-6(?:[.-]|$))/i.test(client.model)||isOfficialClaudeModel(client.model))&&Array.isArray(m.tora_response_items))out.tora_response_items=m.tora_response_items;
		if (m.name) out.name = sanitizeLoneSurrogates(m.name);
		if(typeof m.reasoning_content==='string') out.reasoning_content=sanitizeLoneSurrogates(m.reasoning_content);
		return out;
	});
  const baseBody = {
    model: client.model,
    messages: wire
  };
  // 深度思考参数各家约定不一：Qwen/DashScope/vLLM 认 enable_thinking，
  // OpenAI o 系认 reasoning_effort，DeepSeek R1 这类根本不需要参数。
  // 策略：按已缓存的可用档位尝试，被 400/422 拒就换下一档（结果缓存，
  // 同一端点后续请求直接用对的那一档）。
  const thinkingKey = `${client.baseURL}|${client.model}`;
  const { nativeDeepSeek, openAICompatible, officialGoogle, openAIReasoningModel } = thinkingRoute(client);
  const thinkingVariants = [
    { key: 'enable_thinking', extra: { enable_thinking: true } },
    { key: 'reasoning_effort', extra: { reasoning_effort: client.thinkingEffort === 'max' && client.model!=='gpt-6.1-sol' ? 'high' : (client.thinkingEffort ?? 'high') } },
    { key: 'none', extra: {} }
  ];
  // Google 的兼容接口使用 reasoning_effort；这些端点不接受 enable_thinking。
  if (openAICompatible || officialGoogle) {
    thinkingVariants.splice(0, officialGoogle || openAIReasoningModel ? 1 : 2);
  }
  // GPT-6 Sol/Luna 在 Chat Completions 中仅允许 reasoning_effort=none 时调用工具。
  // 保持工具能力比在此端点强制思考更重要；无工具请求仍使用用户选定的思考档位。
  const openAIChatToolsNeedNone = client.provider!=='tochat-official' && openAICompatible && /^gpt-6-(?:sol|luna)(?:-|$)/i.test(client.model) && !!tools?.length;
  const knownVariant = thinkingParamCache.get(thinkingKey);
  if (knownVariant && !openAIChatToolsNeedNone) thinkingVariants.sort((a, b) => (a.key === knownVariant ? -1 : 1));
  const thinkingVariantsForClient = nativeDeepSeek
    ? [{key:'none',extra:deepSeekThinkingExtra(client)}]
    : officialClaude(client) ? [{key:'reasoning_effort',extra:{reasoning_effort:client.thinking===false?'low':nearestEffort(CLAUDE_EFFORTS,client.thinkingEffort)}}]
    : client.provider==='tochat-official' ? [{key:'reasoning_effort',extra:{reasoning_effort:client.thinkingEffort??'high'}}]
    : client.thinking && !openAIChatToolsNeedNone ? thinkingVariants : [{ key: 'none', extra: openAIChatToolsNeedNone ? { reasoning_effort: 'none' } : {} }];
  // 已知不支持 tool_calls 的端点：不再带 tools，省一次必然失败的往返
  const toolsEnabled = !!tools?.length && client.supportsTools !== false;
  if (toolsEnabled) {
    baseBody.tools = tools;
    baseBody.tool_choice = 'auto';
  }
  // Covey's own DeepSeek runs with the provider's content check on, for the input and the whole reply, as on iOS.
  // Without the field DeepSeek does not run it. A refusal arrives as `content_filter`, see contentFilterError.
  if (client.provider === 'tochat-official' && isOfficialDeepSeekModel(client.model)) baseBody.safety_check = { level: 'high' };
  if (client.temperature != null && !openAIReasoningModel) baseBody.temperature = client.temperature;
  if (client.maxTokens) baseBody.max_tokens = client.maxTokens;
  if (client.promptCacheKey) baseBody.prompt_cache_key = client.promptCacheKey;

  // Ignoring stream:true must not cause a replay of a potentially billable request.
  outer: for (;;) {
    const body = { ...baseBody, stream: true, stream_options: { include_usage: true } };

    let res;
    // 思考参数逐档尝试：被 400/422 拒（未知参数等）就换下一档，最后一档仍失败
    // 才按普通错误上报。非 thinking 请求只有一档，行为与从前完全一致。
    for (const variant of thinkingVariantsForClient) {
      const reqBody = { ...body, ...variant.extra };
      let detail = '';
      try {
        const request = {
          method: 'POST',
          signal,
          headers: {
            'content-type': 'application/json',
            ...(client.apiKey ? { authorization: `Bearer ${client.apiKey}` } : {}),
            ...(officialGoogle ? { 'x-goog-api-client': 'tora-desktop/1.0.0' } : {}),
            ...(client.provider==='tochat-official'?{'x-tora-feature':client.appMode==='tocode'?'tocode':'work','x-tochat-mode':client.tochatMode||'chat','x-tochat-message-id':client.tochatMessageId||randomUUID(),'x-tochat-request-id':randomUUID(),...(client.coveyMode?{'x-covey-mode':'covey'}:{})}:{}),
            // 任务模式声明（ask|craft），网关按模式倍率差异化计费；非官方端点会忽略此头
            'x-tora-mode': client.mode || 'craft'
          },
          body: JSON.stringify(reqBody)
        };
        // An official model's reply is written to the end by the service and read on after a lost connection or sleep.
        res = client.provider === 'tochat-official' && client.backgroundReplies !== false
          ? await replyTaskFetch(modelFetch, client.baseURL, request)
          : await modelFetch(client.baseURL + '/chat/completions', request);
      } catch (e) {
        if (signal?.aborted) throw Object.assign(new Error('已中止'), { code: 'ABORTED' });
        throw modelConnectionError('模型服务', client.baseURL, e);
      }

      if (res.ok) {
        // 这一档能用，缓存起来 —— 同一端点后续请求直接用对的那档
        if (client.thinking && !openAIChatToolsNeedNone) thinkingParamCache.set(thinkingKey, variant.key);
        break;
      }
      try { detail = (await res.text()).slice(0, 1000); } catch { /* ignore */ }
      if (res.status === 400 && /"code"\s*:\s*"content_filter"|Content Exists Risk/.test(detail)) throw contentFilterError({ input: true });
      const lengthError = contextLengthError(res.status, detail);
      if (lengthError) throw lengthError;
      const toolError = toolsEnabled && unsupportedToolsError(res.status, detail);
      if (toolError) throw toolError;
      detail = detail.slice(0, 400);
      // 思考参数被拒：换下一档（'none' 是最后一档，走到它就不会再 continue 了）
      if (client.thinking && variant.key !== 'none' && (res.status === 400 || res.status === 422)) {
        const next = thinkingVariants[thinkingVariants.indexOf(variant) + 1];
        thinkingParamCache.set(thinkingKey, next?.key ?? 'none');
        continue;
      }
      const hint = {
        401: 'API Key 无效或未授权',
        403: '无权限访问该模型',
        404: '接口路径或模型不存在（检查 baseURL 是否以 /v1 结尾）',
        429: '请求过于频繁或额度不足'
      }[res.status] ?? (res.status >= 520 ? '服务器暂时没有响应，请稍后继续' : undefined);
      // 上游返回 JSON 时只展示其 message（如 OpenAI 兼容接口的 error.message），
      // 不倾倒原始响应体；解析不出才回退原文。业务 code 挂到 err 供前端区分引导。
      let shown = detail;
      let bizCode = '';
      try {
        const j = JSON.parse(detail);
        const msg = j?.message || j?.error?.message || (typeof j?.detail === 'string' ? j.detail : j?.detail?.message);
        bizCode = String(j?.code || j?.error?.code || '');
        if (msg) {
          shown = String(msg);
        }
      } catch { /* 非 JSON 响应体，保持原文 */ }
      // Covey 模式本月额度用完：工作（带工具）停止，官方模型普通聊天仍免费，改为不带工具重发一次。
      if (bizCode === 'covey_allowance_exhausted' && client.coveyMode && baseBody.tools) {
        // 定时运行没有人在场改口：直接说明额度用完，不拿一段做不了事的聊天当结果。
        if (client.unattended) throw Object.assign(new Error(shown), { code: bizCode });
        Object.assign(baseBody, coveyPlainChatBody(baseBody));
        continue outer;
      }
      if (/^model_pool_/.test(bizCode)) throw Object.assign(new Error(shown), { code: bizCode }); // the service already says what to do
      const err = new Error(hint ? `模型服务错误 ${res.status}：${hint}（${shown}）` : shown);
      if (bizCode && bizCode !== 'TOOL_UNSUPPORTED') err.code = bizCode;
      throw markRefusal(err, res, detail);
    }

    const message = { role: 'assistant', content: '' };
    const toolCalls = new Map();
    let usage = null, truncated = false, ended = false, streamed = false;
    for await (const { format, data: ev } of readModelResponse(res, signal)) {
      if (ev.error) throw streamFault('模型服务返回了错误响应', ev.error);
      const choice = ev.choices?.[0];
      // The gateway ended the reply because the allowance ran out. Final: what is written stays, nothing is run or sent again.
      if (ev.covey_stop?.detail) throw Object.assign(new Error(String(ev.covey_stop.detail)), { code: String(ev.covey_stop.code) });
      if (choice?.finish_reason) ended = true;
      if (choice?.finish_reason === 'length') truncated = true;
      if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal || choice?.delta?.refusal) {
        throw contentFilterError({ usage: ev.usage ? normalizeUsage(ev.usage) : usage });
      }
      if (choice?.finish_reason === 'error') {
        throw new Error('模型响应被过滤或未完整生成');
      }
      if (ev.usage) usage = normalizeUsage(ev.usage);
      if (format === 'json') {
        const msg = ev.choices?.[0]?.message ?? {};
        message.content = typeof msg.content === 'string' ? sanitizeLoneSurrogates(msg.content) : '';
        const reasoning = msg.reasoning_content ?? msg.reasoning;
        if (typeof reasoning === 'string') message.reasoning_content = reasoning;
        if (typeof reasoning === 'string' && reasoning) onThinking?.(reasoning);
        if (message.content) onDelta?.(message.content);
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
          message.tool_calls = msg.tool_calls.map((tc, i) => ({
            id: tc.id ?? `call_${i}`, type: 'function',
            function: { name: tc.function?.name ?? '', arguments: sanitizeLoneSurrogates(tc.function?.arguments ?? '') }
          }));
        }
        break;
      }
      streamed = true;
      if (Array.isArray(ev.tora_response_items)) message.tora_response_items = ev.tora_response_items;
      const delta = ev.choices?.[0]?.delta;
      if (!delta) continue;
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) {
        message.reasoning_content = (message.reasoning_content || '') + reasoning;
        onThinking?.(reasoning);
      }
      if (delta.content) { message.content += delta.content; onDelta?.(delta.content); }
      for (const tc of delta.tool_calls || []) {
        const i = tc.index ?? 0;
        if (!toolCalls.has(i)) toolCalls.set(i, { id: tc.id ?? '', type: 'function', function: { name: '', arguments: '' } });
        const current = toolCalls.get(i);
        if (tc.id) current.id = tc.id;
        if (tc.function?.name) current.function.name += tc.function.name;
        if (tc.function?.arguments) current.function.arguments += tc.function.arguments;
      }
    }
    // A stream may simply close when the connection is cut. Services that never mark the end are taken at their word.
    if (streamed) {
      if (ended) marksEnd.add(thinkingKey);
      else if (marksEnd.has(thinkingKey)) throw brokenReplyError('与模型服务的连接中断，回答没有写完', { usage });
    }
    if (truncated) throw Object.assign(outputLimitError('模型响应达到输出上限，未完整生成'), { usage });
    if (toolCalls.size) message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
    if (!message.content && !message.tool_calls?.length) throw emptyResponseError('模型返回空响应（可能被内容过滤或模型异常）');
    return { message, usage };
  }
}

export { sanitizeLoneSurrogates, normalizeUsage };
