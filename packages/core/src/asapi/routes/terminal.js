import { normalizeProtocol } from '../../api-protocols.js';
import { loadConfig } from '../../config.js';
import { realpathAllowMissing } from '../../security.js';
import { readBody, json, apiError } from './shared.js';
import { createTerminal, writeTerminal, interruptTerminal, getTerminal, replayTerminal, subscribeTerminal, killTerminal } from '../terminal.js';
import { NEXT } from './next.js';

/** 内置终端 */
export async function routeTerminal({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 内置终端（持久 shell；SSE 下行 + POST 上行，零依赖无 PTY） ----------
  let tm;
  if (p === '/terminal/create' && method === 'POST') {
    try {
      const body = await readBody(req);
      const cwd = typeof body.cwd === 'string' && body.cwd ? realpathAllowMissing(body.cwd) : undefined;
      return json(res, 200, createTerminal({ cwd, shell: typeof body.shell === 'string' ? body.shell : undefined }));
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if ((tm = p.match(/^\/terminal\/([\w-]+)\/write$/)) && method === 'POST') {
    const body = await readBody(req);
    if (typeof body.data !== 'string') return apiError(res, 422, 'data 必须是字符串');
    if (!writeTerminal(tm[1], body.data)) return apiError(res, 404, '终端不存在或已退出');
    return json(res, 200, { status: 'ok' });
  }
  if ((tm = p.match(/^\/terminal\/([\w-]+)\/interrupt$/)) && method === 'POST') {
    if (process.platform === 'win32') return apiError(res, 501, '当前系统暂不支持终端中断');
    if (!interruptTerminal(tm[1])) return apiError(res, 404, '终端不存在或已退出');
    return json(res, 200, { status: 'ok' });
  }
  if ((tm = p.match(/^\/terminal\/([\w-]+)\/stream$/)) && method === 'GET') {
    if (!getTerminal(tm[1])) return apiError(res, 404, '终端不存在');
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.write(': connected\n\n');
    const replay = replayTerminal(tm[1]);
    if (replay.history) res.write(`data: ${JSON.stringify({ type: 'replay', data: replay.history })}\n\n`);
    if (replay.exited) {
      res.write(`data: ${JSON.stringify({ type: 'exit', code: replay.code })}\n\n`);
      res.end();
      return;
    }
    const send = (event) => {
      try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* closed */ }
    };
    const unsub = subscribeTerminal(tm[1], send);
    const hb = setInterval(() => {
      try { res.write(': ka\n\n'); } catch { /* closed */ }
    }, 15000);
    req.on('close', () => { clearInterval(hb); unsub(); });
    return;
  }
  if ((tm = p.match(/^\/terminal\/([\w-]+)\/kill$/)) && method === 'POST') {
    if (!killTerminal(tm[1])) return apiError(res, 404, '终端不存在或已退出');
    return json(res, 200, { status: 'ok' });
  }
  // 代理拉模型列表：密钥由 POST body 传入，避免落到 URL/访问日志；保留旧 GET 兼容调用方。
  if (p === '/admin/models' && (method === 'POST' || method === 'GET')) {
    let input = q;
    if (method === 'POST') {
      try { input = await readBody(req); }
      catch { return apiError(res, 400, '请求体必须是 JSON'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return apiError(res, 400, '请求体必须是对象');
      }
    }
    const target = String(input.baseURL || loadConfig().baseURL || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(target)) return apiError(res, 400, 'baseURL 必须是 http(s) 地址');
    const provider = String(input.provider || '');
    const protocol = input.protocol ? normalizeProtocol(input.protocol)
      : provider === 'anthropic' ? 'anthropic_messages' : 'openai_chat';
    const headers = { accept: 'application/json' };
    if (input.apiKey) {
      if (protocol === 'anthropic_messages') headers['x-api-key'] = String(input.apiKey);
      else if (protocol === 'gemini_generate') headers['x-goog-api-key'] = String(input.apiKey);
      else headers.authorization = `Bearer ${input.apiKey}`;
    }
    if (protocol === 'anthropic_messages') headers['anthropic-version'] = '2023-06-01';
    if (provider === 'google') headers['x-goog-api-client'] = 'tora-desktop/1.0.0';
    try {
      // Claude 模型列表默认仅返回 20 项；请求上限页即可覆盖当前可用模型。
      // Cloudflare Workers AI 的 OpenAI 兼容前缀下没有 /models，改用账户级模型搜索（只取文本生成）。
      const cloudflare = provider === 'cloudflare' && /\/client\/v4\/accounts\/[^/{}]+\/ai\/v1$/i.test(target);
      const listURL = cloudflare ? target.replace(/\/v1$/, '/models/search?task=Text%20Generation&per_page=500')
        : target + (protocol === 'anthropic_messages' ? '/models?limit=1000' : '/models');
      const upstream = await fetch(listURL, {
        headers, signal: AbortSignal.timeout(12000)
      });
      // The settings page explains the failure (invalid key, no list, rate limit) from the status.
      if (!upstream.ok) return json(res, 502, { detail: `上游模型列表返回 ${upstream.status}`, upstreamStatus: upstream.status });
      const body = await upstream.json();
      let list = Array.isArray(body) ? body : body.data ?? body.models ?? body.result ?? [];
      // Together 返回裸数组并带 type；只保留对话模型（无 type 字段时不过滤）。
      if (provider === 'together') list = list.filter((m) => !m?.type || /^(?:chat|language)$/i.test(m.type));
      let ids = list.map((m) => (typeof m === 'string' ? m : cloudflare ? m?.name : m?.id ?? m?.name))
        .filter((s) => typeof s === 'string');
      if (protocol === 'gemini_generate') ids = ids.map((id) => id.replace(/^models\//, ''));
      // OpenAI 的 /models 同时返回 embedding、音视频等模型；这里只展示适合
      // Covey Chat Completions 接入的候选项。仍可在表单中手动输入其他模型 ID。
      if (input.provider === 'openai') {
        ids = ids.filter((id) => /^(?:gpt-(?:[3-9]|oss)|o[1-9](?:[.-]|$)|chatgpt-|ft:gpt-[3-9])/i.test(id)
          && !/(?:^|[-_.])(?:audio|image|realtime|transcribe|tts|search|embedding|moderation|pro|codex)(?:[-_.]|$)/i.test(id));
      } else if (provider === 'google') {
        ids = ids.filter((id) => /^gemini-/i.test(id)
          && !/(?:^|[-_.])(?:audio|image|live|tts|transcribe|embedding|robotics|computer-use|research|omni)(?:[-_.]|$)/i.test(id));
      } else if (provider === 'stepfun' || provider === 'stepfun-global') {
        ids = ids.filter((id) => /^step-/i.test(id)
          && !/(?:^|[-_.])(?:audio|asr|tts|music|image|realtime)(?:[-_.]|$)/i.test(id));
      }
      return json(res, 200, { models: ids });
    } catch (e) { return apiError(res, 502, `拉取模型列表失败: ${e?.message || e}`); }
  }

  return NEXT;
}
