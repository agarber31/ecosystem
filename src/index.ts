/**
 * Worker Entry Point — Multi-Agent Orchestrator + Second Brain
 * Step 0: Project setup (thin proxy + asset serving + auth)
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * The Worker is a thin entry point:
 * - GET /            → serve chat UI HTML (with __API_KEY__ injection)
 * - GET /<static>    → fall through to ASSETS binding (unmodified)
 * - POST /api/chat   → forward to OrchestratorDO
 * - GET  /api/brain/* → Second Brain endpoints (ingest, query, list, delete)
 * - GET  /health     → health check
 *
 * All orchestration logic lives in the Durable Object (OrchestratorDO),
 * which is implemented in Step 2+.
 */

import { Env } from './types';
import { init as initSecondBrain, ingestDocument, retrieveContext, listDocuments, deleteDocument } from './second-brain';

export { OrchestratorDO } from './orchestrator-do';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // ─── Auth ───────────────────────────────────────────────
    // All /api/* routes require Bearer token (except /health).
    if (path.startsWith('/api/') && path !== '/api/health') {
      const auth = request.headers.get('Authorization') || '';
      const token = auth.replace(/^Bearer\s+/i, '');
      // Constant-time comparison to prevent timing attacks
      const encoder = new TextEncoder();
      const a = encoder.encode(token);
      const b = encoder.encode(env.API_KEY);
      if (a.length !== b.length || !crypto.subtle.timingSafeEqual(a, b)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // ─── Routes ─────────────────────────────────────────────

    // Health check
    if (path === '/health' || path === '/api/health') {
      return new Response(JSON.stringify({
        status: 'ok',
        bindings: {
          d1: !!env.DB,
          vectorize: !!env.VECTORIZE,
          orchestrator: !!env.ORCHESTRATOR,
          assets: !!env.ASSETS,
        },
        timestamp: new Date().toISOString(),
      }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Chat API → forward to Durable Object
    if (path === '/api/chat' && request.method === 'POST') {
      const body = await request.json() as { message: string; sessionId?: string };
      const sessionId = body.sessionId || crypto.randomUUID();
      const doId = env.ORCHESTRATOR.idFromName(sessionId);
      const doStub = env.ORCHESTRATOR.get(doId);

      // Forward the request to the DO — the DO handles orchestration
      // and returns an SSE stream.
      const doRequest = new Request(request, {
        body: JSON.stringify({ ...body, sessionId }),
      });
      return doStub.fetch(doRequest);
    }

    // Second Brain API — Step 1 (ingestion + retrieval + CRUD)
    if (path === '/api/brain/ingest' && request.method === 'POST') {
      initSecondBrain(env);
      const body = await request.json() as {
        title: string;
        content: string;
        source?: string;
        tags?: string[];
      };

      if (!body.title || !body.content) {
        return new Response(JSON.stringify({ error: 'title and content are required' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      try {
        const result = await ingestDocument(body.title, body.content, {
          source: body.source,
          tags: body.tags,
        });
        return new Response(JSON.stringify(result), {
          status: result.deduplicated ? 200 : 201,
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: (err as Error).message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (path === '/api/brain/query' && request.method === 'POST') {
      initSecondBrain(env);
      const body = await request.json() as {
        query: string;
        topK?: number;
        threshold?: number;
        filter?: Record<string, string | string[]>;
      };

      if (!body.query) {
        return new Response(JSON.stringify({ error: 'query is required' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      try {
        const results = await retrieveContext(body.query, {
          topK: body.topK,
          threshold: body.threshold,
          filter: body.filter,
        });
        return new Response(JSON.stringify({ results }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: (err as Error).message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (path === '/api/brain/documents' && request.method === 'GET') {
      initSecondBrain(env);
      try {
        const docs = await listDocuments(env);
        return new Response(JSON.stringify({ documents: docs }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: (err as Error).message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (path.startsWith('/api/brain/documents/') && request.method === 'DELETE') {
      initSecondBrain(env);
      const documentId = path.split('/').pop()!;
      try {
        await deleteDocument(env, documentId);
        return new Response(JSON.stringify({ ok: true, documentId }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: (err as Error).message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // ─── Static Assets ──────────────────────────────────────
    // GET / or /index.html → inject API key, then serve
    if ((path === '/' || path === '/index.html') && request.method === 'GET') {
      const assetResponse = await env.ASSETS.fetch(new Request(url.origin + '/index.html'));
      if (assetResponse.status === 404) {
        return new Response('Chat UI not found. Add index.html to assets/ directory.', {
          status: 404,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      const html = await assetResponse.text();
      // Inject the API key — the __API_KEY__ placeholder is in the HTML template.
      // The token is available to client-side JS as a global variable.
      // NOTE: For future public-UI scenarios, switch to httpOnly cookie auth
      // instead of API key injection (see Tech Lead's architecture review).
      const injected = html.replace('__API_KEY__', env.API_KEY);
      return new Response(injected, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }

    // All other GET requests → fall through to ASSETS binding unmodified
    // (CSS, JS, images, etc. — no interception needed per Tech Lead's note)
    if (request.method === 'GET') {
      return env.ASSETS.fetch(request);
    }

    // ─── 404 ────────────────────────────────────────────────
    return new Response(JSON.stringify({ error: 'Not found', path }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
