import { listKnowledgeBases, createKnowledgeBase, PARAMETERS_SCHEMA as KB_PARAMETERS_SCHEMA, SUPPORTED_CONTENT_TYPES as KB_CONTENT_TYPES, updateKnowledgeBase, deleteKnowledgeBase, listDocuments, searchKnowledge, MAX_UPLOAD_BYTES as KB_MAX_UPLOAD, parseMultipartFile, addDocument, documentStatus, documentChunks, downloadToken, deleteDocument, checkDownloadToken, documentFile, KnowledgeError } from '../knowledge.js';
import { json, readBody, apiError } from './shared.js';
import { NEXT } from './next.js';

/** 知识库 */
export async function routeKnowledge({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 知识库（本机关键词检索，见 knowledge.js） ----------
  if (p.startsWith('/knowledge_bases')) {
    try {
      const route = p.replace(/\/+$/, '');
      if (route === '/knowledge_bases' && method === 'GET') return json(res, 200, listKnowledgeBases(q));
      if (route === '/knowledge_bases' && method === 'POST') return json(res, 200, { knowledge_base_id: createKnowledgeBase(await readBody(req)).id });
      if (route === '/knowledge_bases/middleware/parameters_schema') return json(res, 200, { parameter_schema: KB_PARAMETERS_SCHEMA });
      if (route === '/knowledge_bases/embedding_models') return json(res, 200, { providers: [], policy: { kind: 'any', dimension: null } });
      if (route === '/knowledge_bases/chunkers') return json(res, 200, { chunkers: [{ type: 'paragraph', parameter_schema: { type: 'object', properties: {} } }] });
      if (route === '/knowledge_bases/supported_content_types') return json(res, 200, { media_types: KB_CONTENT_TYPES, extensions: ['.pdf', '.xlsx', '.docx', '.txt', '.md', '.markdown', '.csv', '.json', '.html'] });
      let km;
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)$/))) {
        if (method === 'PATCH') return json(res, 200, updateKnowledgeBase(km[1], await readBody(req)));
        if (method === 'DELETE') { deleteKnowledgeBase(km[1]); return json(res, 200, { status: 'ok' }); }
      }
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/search$/)) && method === 'POST') {
        const body = await readBody(req);
        listDocuments(km[1]); // 404 for an unknown base
        const results = searchKnowledge([km[1]], String(body.query || ''), body.top_k);
        return json(res, 200, { results, total: results.length });
      }
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/documents$/))) {
        if (method === 'GET') return json(res, 200, listDocuments(km[1], q));
        if (method === 'POST') {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > KB_MAX_UPLOAD + 1024 * 1024) return apiError(res, 413, '文件超过 50 MB');
            chunks.push(chunk);
          }
          const file = parseMultipartFile(Buffer.concat(chunks), req.headers['content-type']);
          return json(res, 200, addDocument(km[1], file));
        }
      }
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/documents\/status$/)) && method === 'GET') return json(res, 200, documentStatus(km[1], q.ids));
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/documents\/([\w-]+)\/chunks$/)) && method === 'GET') return json(res, 200, documentChunks(km[1], km[2], q));
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/documents\/([\w-]+)\/download_token$/)) && method === 'POST') return json(res, 200, downloadToken(km[1], km[2]));
      if ((km = route.match(/^\/knowledge_bases\/([\w-]+)\/documents\/([\w-]+)$/))) {
        if (method === 'DELETE') { deleteDocument(km[1], km[2]); return json(res, 200, { status: 'ok' }); }
        if (method === 'GET') {
          if (q.token && !checkDownloadToken(q.token, km[1], km[2])) return apiError(res, 403, '下载链接已过期');
          const { doc, data } = documentFile(km[1], km[2]);
          res.writeHead(200, {
            'content-type': doc.content_type || 'application/octet-stream',
            'content-length': data.length,
            'content-disposition': `${q.download === 'true' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
            'x-content-type-options': 'nosniff',
          });
          return res.end(data);
        }
      }
      return apiError(res, 404, 'not found');
    } catch (e) {
      return apiError(res, e instanceof KnowledgeError ? e.status : 500, e?.message || String(e));
    }
  }

  return NEXT;
}
