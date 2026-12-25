// Small text/usage helpers shared by model.js and the provider adapters (codex, gemini, OpenAI Responses).

/**
 * 把字符串里的 lone surrogate（孤立的高位或低位代理码元）替换为 U+FFFD。
 *
 * 严格的 JSON 解析器（如部分 LLM 上游的 serde_json / Python json 严格模式）
 * 不允许字符串里出现未配对的 surrogate code unit，会报"unexpected end of
 * hex escape"或"lone surrogate"。本函数把这种情况归一化为 FFFD，模型可
 * 安全识别为"此处原本有字符但被破坏"，不会误解语义。
 *
 * 触发场景：LLM 流式输出 emoji 等 BMP 外字符时，delta 边界切到 surrogate
 * pair 中间（`message.content += delta.content` 拼接），留下半截字符，
 * 被持久化进 session，下次发送时撞上上游严格解析器。
 */
export function sanitizeLoneSurrogates(s) {
	if (typeof s !== 'string' || !s.length) return s;
	if (!/[\uD800-\uDFFF]/.test(s)) return s;
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const cp = s.charCodeAt(i);
		if (cp >= 0xD800 && cp <= 0xDBFF) {
			const next = i + 1 < s.length ? s.charCodeAt(i + 1) : -1;
			if (next >= 0xDC00 && next <= 0xDFFF) {
				out += s[i] + s[i + 1];
				i++;
				continue;
			}
			out += '\uFFFD';
		} else if (cp >= 0xDC00 && cp <= 0xDFFF) {
			out += '\uFFFD';
		} else {
			out += s[i];
		}
	}
	return out;
}

/**
 * 归一化 usage：各家对"命中缓存"的字段名不同（DeepSeek 用
 * prompt_cache_hit_tokens，OpenAI 用 prompt_tokens_details.cached_tokens，
 * Anthropic 风格用 cache_read_input_tokens）。统一暴露 cached_tokens，
 * 方便前端/CLI 显示"这次省了多少"。
 */
export function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const cached = u.prompt_cache_hit_tokens
    ?? u.prompt_tokens_details?.cached_tokens
    ?? u.cache_read_input_tokens
    ?? 0;
  return {
    ...u,
    prompt_tokens: u.prompt_tokens ?? 0,
    completion_tokens: u.completion_tokens ?? 0,
    cached_tokens: Number(cached) || 0
  };
}
