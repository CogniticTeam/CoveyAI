// 桌面端注入 Electron 网络栈，以继承系统代理；CLI 默认使用 Node fetch。
// 不自动重试生成请求：连接中断时上游可能已经接收并计费。
let modelFetcher = null;

export function setModelFetcher(fetcher) {
  if (fetcher != null && typeof fetcher !== 'function') throw new TypeError('模型请求器必须是函数');
  modelFetcher = fetcher ?? null;
}

export function modelFetch(url, init) {
  return (modelFetcher ?? globalThis.fetch)(url, init);
}

// Who wants to know that a request is still alive, by the request's own signal (see harness/quiet-clock.js).
const listeners = new WeakMap();

/** `listen(news)` is called for everything that arrives: news is false for a mere sign of life. Returns how to stop. */
export function onModelActivity(signal, listen) {
  listeners.set(signal, listen);
  return () => { listeners.delete(signal); };
}

export function noteModelActivity(signal, news = false) {
  if (signal) listeners.get(signal)?.(news);
}

// A request may be sent again only when the provider clearly did not run it:
// rate limiting, declared overload, or a connection that was never opened.
// A reset, a timeout or a broken stream may already be billed, so those are final.
const NOT_SENT = /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ERR_(?:NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION_REFUSED|ADDRESS_UNREACHABLE))$/;
// The request went out and the connection was lost before an answer began.
const LOST_ON_THE_WAY = /^(?:ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET|ERR_(?:NETWORK_CHANGED|NETWORK_IO_SUSPENDED|CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR))$/;
const LASTING_LIMIT = /quota|billing|balance|credit|allowance|payment|usage.?limit|limit.?(?:reached|exceeded).*(?:day|week|month)|(?:daily|weekly|monthly).*limit|model_pool_|"code"\s*:\s*"?1308(?!\d)|额度|余额|欠费|充值|套餐|订阅|每日|每月|今日/i;

function retryAfterMs(headers) {
  const value = headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

// The Covey gateway answers 502 with this text only after it has refunded the request,
// and allows two requests at a time per account.
const GATEWAY_REFUNDED = /官方模型请求失败（HTTP (?:429|5\d\d)）/;
const GATEWAY_BUSY = /并发限制/;

/** Marks an HTTP refusal the caller may retry. Returns the same error. */
export function markRefusal(error, response, detail = '') {
  const { status } = response;
  if ((status === 502 && GATEWAY_REFUNDED.test(detail)) || (status === 429 && GATEWAY_BUSY.test(detail))) {
    error.refused = { status, afterMs: retryAfterMs(response.headers) };
  } else if (status === 521 || status === 523) { // the proxy in front could not reach the server at all
    error.refused = { status, afterMs: retryAfterMs(response.headers) };
  } else if (status === 503 || status === 529 || (status === 429 && !LASTING_LIMIT.test(`${detail} ${error.code ?? ''}`))) {
    if (!LASTING_LIMIT.test(String(error.code ?? ''))) error.refused = { status, afterMs: retryAfterMs(response.headers) };
  }
  return error;
}

/** The provider stopped at its output limit; nothing in this response may be executed. */
export function outputLimitError(message) {
  return Object.assign(new Error(message), { code: 'OUTPUT_TRUNCATED' });
}

/** A tool call whose arguments cannot be parsed. It is not executed; the model may send it again. */
export function invalidToolCallError(message) {
  return Object.assign(new Error(message), { code: 'INVALID_TOOL_CALL' });
}

/**
 * The provider's content check refused the request (`input`) or took back its reply.
 * What was already streamed must not stay on screen, and nothing in it may be executed.
 */
export function contentFilterError({ input = false, usage } = {}) {
  return Object.assign(new Error(input ? '输入未通过内容安全检查，请调整后重试' : '这条回答未通过内容安全检查，请调整问题后重试'),
    { code: 'CONTENT_FILTER', input, ...(usage ? { usage } : {}) });
}

/**
 * The reply broke off on its way: a lost connection or a fault at the provider, not an answer to the request.
 * No tool call in it is complete, so none was run, and what was written can be taken up again.
 */
export function brokenReplyError(message, extra = {}) {
  return Object.assign(new Error(message), { code: 'REPLY_BROKEN', ...extra });
}

const PROVIDER_FAULT = /overloaded|server_?error|api_error|internal|unavailable|time_?d?_?out|capacity|busy|try again|过载|繁忙|稍后/i;
const NOT_A_FAULT = /auth|permission|forbidden|api.?key|invalid|not.?found|safety|policy|content.?filter|moderation|安全|违规|鉴权|密钥|权限/i;
/** An error reported in the middle of a stream. Only a passing fault may be answered with another request. */
export function streamFault(message, detail) {
  const said = typeof detail === 'string' ? detail : JSON.stringify(detail ?? '');
  return PROVIDER_FAULT.test(said) && !NOT_A_FAULT.test(said) && !LASTING_LIMIT.test(said) ? brokenReplyError(message) : new Error(message);
}

export function emptyResponseError(message) {
  return Object.assign(new Error(message), { code: 'EMPTY_RESPONSE' });
}

export function contextLengthError(status, detail) {
  if (![400, 413, 422].includes(status)) return null;
  // Covey's own service: more than the account's plan takes. Its words say what the person can do.
  if (status === 413 && /"code"\s*:\s*"context_limit"/.test(detail)) {
    let body = {};
    try { body = JSON.parse(detail); } catch { /* cut short: the code is enough */ }
    return Object.assign(new Error(String(body.detail || '对话内容超出当前套餐的上下文长度，请新建对话或升级套餐')), { code: 'CONTEXT_LENGTH', planTokens: Number(body.limit) || 0 });
  }
  const pattern = /context_length_exceeded|context_window_exceeded|prompt (?:is )?too long|maximum context length|(?:exceeds?|exceeded) (?:the )?(?:model'?s? )?(?:(?:maximum|available) )?context (?:length|window|size)|context (?:length|window|size) (?:is )?(?:exceeded|too (?:large|long))/i;
  if (!pattern.test(detail)) return null;
  const error = Object.assign(new Error('请求超过模型的上下文长度上限'), { code: 'CONTEXT_LENGTH' });
  let message = detail;
  try { const body = JSON.parse(detail); message = body.error?.message ?? body.message; } catch { /* plain diagnostic */ }
  const sizes = /^request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)(?:,|$)/i.exec(String(message).trim());
  if (sizes) {
    const requestedTokens = Number(sizes[1]), contextWindow = Number(sizes[2]);
    if (Number.isSafeInteger(requestedTokens) && Number.isSafeInteger(contextWindow) && requestedTokens > contextWindow && contextWindow > 0) {
      Object.assign(error, { requestedTokens, contextWindow });
    }
  }
  return error;
}

// Cache capability failures only for a rejection of tool calling itself. Tool
// schemas, missing results and optional features such as parallel calls can
// fail on a model that fully supports ordinary tools.
const toolFeature = '(?:tools|functions|tool use|tool calls?|tool calling|function calling|function declarations?)';
const modelSubject = '(?:(?:(?:the|this|current|selected|requested) )*(?:model|endpoint|deployment|api|provider|server)(?: [\\w./:@-]+)?|[\\w.-]+[/:.-][\\w./:@-]+)';
const capabilityRefusals = [
  new RegExp(`^(?:${modelSubject} )?(?:does not|do not|doesnt|cannot) support (?:the )?${toolFeature}(?: parameter)?$`, 'i'),
  new RegExp(`^(?:the )?${toolFeature}(?: parameter)? (?:is |are )?(?:not supported|unsupported|not available|not enabled)(?: (?:by|for|on|in|with) (?:this |the |current |selected |requested )*(?:models?|endpoint|deployment|api)(?:[ :/][\\w./:-]+)?)?$`, 'i'),
  /^(?:unknown|unrecognized|unsupported|unexpected) (?:request )?(?:field|parameter|argument)(?: supplied)?(?:\s*:\s*|\s+)(?:tools|functions)(?:$| is not supported (?:by|with|for) this model$)/i,
  /^(?:(?:该|此|当前)?(?:模型|接口)|模型[\w./:-]+)?(?:不支持|未启用)(?:原生)?(?:工具调用|函数调用|function calling|tools)$/i,
];

export function unsupportedToolsError(status, raw) {
  if (![400, 404, 422].includes(status)) return null;
  let detail = raw;
  try { detail = JSON.parse(raw); } catch { /* plain provider diagnostic */ }
  const error = detail?.error || detail;
  const message = String(error?.message ?? (typeof error === 'string' ? error : '')).trim();
  const code = String(error?.code || '').toLowerCase();
  const rejectedParameter = ['unsupported_parameter', 'unknown_parameter'].includes(code) && ['tools', 'functions'].includes(error?.param);
  const capabilityCode = ['tools_not_supported', 'tool_calling_not_supported', 'function_calling_not_supported'].includes(code);
  const declaration = message.replace(/['"`‘’“”]/g, '').replace(/\b(tool|function)[_-](use|calls?|calling|declarations?)\b/gi, '$1 $2')
    .split(/[.;!]\s+|,\s*(?=please\b|try\b)|[。；]/i, 1)[0].replace(/[.!！]+$/, '').trim();
  if (!rejectedParameter && !capabilityCode && !capabilityRefusals.some(pattern => pattern.test(declaration))) return null;
  return Object.assign(new Error(`当前模型或接口不支持原生工具调用（HTTP ${status}）`), { code: 'TOOL_UNSUPPORTED' });
}

// Some gateways mislabel SSE as JSON or omit Content-Type; sniff only the prefix, never buffer a stream to EOF.
export async function* readModelResponse(response, signal) {
  const aborted = () => Object.assign(new Error('已中止'), { code: 'ABORTED' });
  const invalid = () => new Error('模型服务返回了无效的流式或 JSON 响应');
  if (signal?.aborted) throw aborted();
  if (!response.body) throw invalid();
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const limit = 2 * 1024 * 1024, prefixes = ['data:', 'event:', ':', 'id:', 'retry:'];
  let format, buffer = '', pendingLine = '', data = [], size = 0, skipLF = false;
  const parse = text => { try { return JSON.parse(text); } catch { throw invalid(); } };
  const consume = line => {
    if (!line) {
      const payload = data.join('\n'); data = []; size = 0;
      return payload;
    }
    if (line === 'data' || line.startsWith('data:')) {
      const value = line.slice(5).replace(/^ /, '');
      size += value.length + 1;
      if (size > limit) throw invalid();
      data.push(value);
    }
    return '';
  };
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw aborted();
      let part;
      try { part = await reader.read(); }
      catch (error) {
        // Covey's own service has said more precisely what happened (reply-task-fetch.js).
        if (signal?.aborted || /^(?:REPLY_|CONTENT_|CONTEXT_)/.test(error?.code ?? '')) throw error;
        throw brokenReplyError('与模型服务的连接中断，回答没有写完', { cause: error });
      }
      const { done, value } = part;
      if (signal?.aborted) throw aborted();
      if (value?.length) noteModelActivity(signal);
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (!format) {
        const prefix = buffer.trimStart();
        if (prefix[0] === '{' || prefix[0] === '[') { format = 'json'; buffer = prefix; }
        else if (prefixes.some(field => prefix.startsWith(field))) { format = 'sse'; buffer = prefix; }
        else if (buffer.length > limit || (prefix && (done || !prefixes.some(field => field.startsWith(prefix))))) throw invalid();
      }
      if (format === 'sse') {
        if (skipLF && buffer) {
          if (buffer[0] === '\n') buffer = buffer.slice(1);
          skipLF = false;
        }
        let end;
        while ((end = buffer.search(/[\r\n]/)) >= 0) {
          const line = pendingLine + buffer.slice(0, end);
          pendingLine = '';
          skipLF = buffer[end] === '\r' && end === buffer.length - 1;
          const length = buffer[end] === '\r' && buffer[end + 1] === '\n' ? 2 : 1;
          buffer = buffer.slice(end + length);
          const payload = consume(line);
          if (!payload) continue;
          if (payload.trim() === '[DONE]') return;
          noteModelActivity(signal, true);
          yield { format, data: parse(payload) };
        }
        // Search only the newly decoded fragment for delimiters on the next read.
        // A large single tool argument can span thousands of transport chunks.
        pendingLine += buffer;
        buffer = '';
        if (pendingLine.length > limit) throw invalid();
      }
      if (buffer.length > limit) throw invalid();
      if (done) break;
    }
    if (format === 'json') { yield { format, data: parse(buffer) }; return; }
    if (!format) throw invalid();
    if (pendingLine) consume(pendingLine);
    const payload = consume('');
    if (payload && payload.trim() !== '[DONE]') {
      let last;
      // The connection was closed in the middle of an event.
      try { last = JSON.parse(payload); } catch { throw brokenReplyError('与模型服务的连接中断，回答没有写完'); }
      yield { format, data: last };
    }
  } catch (error) {
    if (signal?.aborted) throw aborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function modelConnectionError(service, baseURL, cause) {
  // 仅展示稳定错误代码，不回显可能包含凭证的底层错误正文。
  const code = cause?.cause?.code ?? cause?.code ?? /^net::(ERR_[A-Z_]+)/.exec(cause?.message ?? '')?.[1];
  const detail = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? `，${code}` : '';
  const error = new Error(`无法连接${service} ${baseURL}（网络请求失败${detail}）。请稍后重试或检查网络连接。`, { cause });
  if (NOT_SENT.test(code)) error.refused = { status: 0, afterMs: null };
  else if (LOST_ON_THE_WAY.test(code)) error.code = 'REPLY_BROKEN';
  return error;
}
