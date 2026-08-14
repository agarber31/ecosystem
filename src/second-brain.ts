/**
 * Second Brain — Ingestion + Retrieval
 * Step 1: Second Brain pipeline
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * Implements:
 * - chunkDocument(): pure function, splits text into ~300-500 token chunks with overlap
 * - embedText(): calls OpenAI text-embedding-3-small (1536 dims)
 * - ingestDocument(): chunk → embed → store in D1 + Vectorize (idempotent via content hash)
 * - retrieveContext(): embed query → Vectorize top-k → return chunks with metadata
 *
 * All functions accept injectable embedFn for testing (QA mock: hash → PRNG → 1536-dim).
 *
 * Test plan alignment:
 * - INGEST-01 through INGEST-06: chunkDocument + ingestDocument
 * - RET-01 through RET-06: retrieveContext
 * - INT-01 through INT-04: integration with real embeddings
 * - REG-01 through REG-03: golden query set regression
 */

import {
  Chunk, ChunkMetadata, ChunkOptions, EmbedFn,
  IngestDocumentFn, RetrievalOptions, RetrievalResult,
  RetrieveContextFn, Env,
} from './types';

// ============================================================
// Constants
// ============================================================

const DEFAULT_MAX_TOKENS = 500;
const DEFAULT_MIN_TOKENS = 100;
const DEFAULT_OVERLAP_TOKENS = 50;
const DEFAULT_TOP_K = 5;
const DEFAULT_THRESHOLD = 0.0;

// Rough estimate: 1 token ≈ 4 characters for English text.
// This is an approximation; real tokenization needs a tokenizer,
// but for chunking purposes this is sufficient. We err on the side
// of slightly smaller chunks to stay within limits.
const CHARS_PER_TOKEN = 4;

// ============================================================
// Token estimation (approximate)
// ============================================================

/** Estimate token count from text length. Not exact, but sufficient for chunking. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// ============================================================
// Chunking — Pure function (no I/O)
// ============================================================

/**
 * Chunk a document into ~300-500 token pieces with overlap.
 * Sentence-boundary-aware: splits on sentence endings first, then falls back
 * to paragraph boundaries, then to hard character limits.
 *
 * Pure function — no D1/Vectorize calls. Tested directly.
 * QA tests: INGEST-01 (size bounds), INGEST-02 (boundary respect), INGEST-03 (metadata)
 *
 * @param text - raw text content to chunk
 * @param opts - chunking options (all optional, have sensible defaults)
 * @returns array of Chunk objects (without IDs/metadata — caller fills those)
 */
export function chunkDocument(text: string, opts?: ChunkOptions): Chunk[] {
  if (!text || text.trim().length === 0) {
    return [];
  }

  const maxTokens = opts?.maxTokens ?? DEFAULT_MAX_TOKENS;
  const minTokens = opts?.minTokens ?? DEFAULT_MIN_TOKENS;
  const overlapTokens = opts?.overlapTokens ?? DEFAULT_OVERLAP_TOKENS;

  const maxChars = maxTokens * CHARS_PER_TOKEN;
  const minChars = minTokens * CHARS_PER_TOKEN;
  const overlapChars = overlapTokens * CHARS_PER_TOKEN;

  // Split into sentences first ( preserves structure per INGEST-02)
  const sentences = splitSentences(text);

  const chunks: string[] = [];
  let currentChunk = '';

  for (const sentence of sentences) {
    // If a single sentence is longer than maxChars, split it by paragraphs
    if (sentence.length > maxChars) {
      // Flush current chunk if it meets minimum size
      if (currentChunk.length >= minChars) {
        chunks.push(currentChunk.trim());
        // Start next chunk with overlap from the end of the current one
        currentChunk = takeTail(currentChunk, overlapChars);
      }
      // Split the long sentence by paragraphs
      const paragraphs = sentence.split(/\n\n+/);
      for (const para of paragraphs) {
        if (para.length > maxChars) {
          // Hard split very long paragraphs
          for (let i = 0; i < para.length; i += maxChars) {
            const piece = para.slice(i, i + maxChars);
            if (currentChunk.length + piece.length > maxChars && currentChunk.length >= minChars) {
              chunks.push(currentChunk.trim());
              currentChunk = takeTail(currentChunk, overlapChars);
            }
            currentChunk += (currentChunk && !currentChunk.endsWith(' ') ? ' ' : '') + piece;
          }
        } else {
          if (currentChunk.length + para.length > maxChars && currentChunk.length >= minChars) {
            chunks.push(currentChunk.trim());
            currentChunk = takeTail(currentChunk, overlapChars);
          }
          currentChunk += (currentChunk && !currentChunk.endsWith('\n') ? '\n' : '') + para;
        }
      }
    } else {
      // Normal sentence: add to current chunk if it fits
      if (currentChunk.length + sentence.length > maxChars && currentChunk.length >= minChars) {
        chunks.push(currentChunk.trim());
        currentChunk = takeTail(currentChunk, overlapChars);
      }
      currentChunk += (currentChunk && !currentChunk.endsWith(' ') ? ' ' : '') + sentence;
    }
  }

  // Flush remaining chunk
  if (currentChunk.trim().length > 0) {
    chunks.push(currentChunk.trim());
  }

  // Build Chunk objects
  return chunks.map((chunkText, index) => ({
    id: '',  // filled by ingestDocument (UUID)
    documentId: '',  // filled by ingestDocument
    chunkIndex: index,
    chunkText,
    tokenCount: estimateTokens(chunkText),
    metadata: {} as ChunkMetadata,  // filled by ingestDocument
    createdAt: '',  // filled by ingestDocument
  }));
}

/** Split text into sentences, preserving the sentence-ending punctuation. */
function splitSentences(text: string): string[] {
  // Match sentence endings: . ! ? followed by whitespace or end of string
  // Also split on double newlines (paragraph breaks) to respect structure.
  const parts = text.split(/(?<=[.!?])\s+|(?<=\n)\n+/);
  return parts.filter(s => s.trim().length > 0);
}

/** Take the last N characters of a string (for overlap). */
function takeTail(text: string, chars: number): string {
  if (text.length <= chars) return text;
  return text.slice(-chars).trimStart();
}

// ============================================================
// Embedding — OpenAI text-embedding-3-small (1536 dims)
// ============================================================

/**
 * Default embedding function: calls OpenAI text-embedding-3-small.
 * Returns a 1536-dimensional vector.
 *
 * For testing, inject a mock EmbedFn (hash → PRNG → 1536-dim array).
 */
export const defaultEmbedFn: EmbedFn = async (text: string): Promise<number[]> => {
  // This implementation is used in production.
  // The actual OpenAI API call is in embedText() below.
  return embedText(text);
};

/**
 * Call OpenAI embeddings API.
 * Requires OPENAI_API_KEY in the environment.
 * Throws on API error.
 */
async function embedText(text: string): Promise<number[]> {
  // In the Workers runtime, we need access to the env for the API key.
  // This is handled via a module-level env reference set by init().
  if (!moduleEnv) {
    throw new Error('Second Brain not initialized. Call init(env) first.');
  }

  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${moduleEnv.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'text-embedding-3-small',
      input: text,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`OpenAI embeddings API error (${response.status}): ${error}`);
  }

  const data = await response.json() as { data: Array<{ embedding: number[] }> };
  return data.data[0].embedding;
}

// Module-level env reference (set by init)
let moduleEnv: Env | null = null;

/** Initialize the Second Brain module with environment bindings. */
export function init(env: Env): void {
  moduleEnv = env;
}

// ============================================================
// Ingestion — chunk → embed → store in D1 + Vectorize
// ============================================================

/**
 * Ingest a document into the Second Brain.
 *
 * 1. Compute content hash (SHA-256) for dedup
 * 2. Check D1 for existing document with same hash → idempotent
 * 3. Chunk the document
 * 4. Embed each chunk
 * 5. Store chunks in D1 + vectors in Vectorize
 *
 * QA tests: INGEST-01 through INGEST-06
 *
 * @returns { documentId, chunkCount, deduplicated }
 */
export const ingestDocument: IngestDocumentFn = async (
  title: string,
  content: string,
  opts?
) => {
  if (!moduleEnv) {
    throw new Error('Second Brain not initialized. Call init(env) first.');
  }

  const env = moduleEnv;
  const embedFn = opts?.embedFn ?? defaultEmbedFn;

  // INGEST-04: empty input rejected
  if (!content || content.trim().length === 0) {
    throw new Error('Cannot ingest empty content');
  }

  // Compute content hash for dedup (INGEST-05)
  const contentHash = await sha256(content);

  // Check for existing document with same hash
  const existing = await env.DB.prepare('SELECT id FROM documents WHERE content_hash = ?')
    .bind(contentHash)
    .first();

  if (existing) {
    // Idempotent: same content already ingested, skip
    return {
      documentId: existing.id as string,
      chunkCount: 0,
      deduplicated: true,
    };
  }

  // Generate document ID
  const documentId = crypto.randomUUID();

  // Chunk the document
  const chunks = chunkDocument(content);

  if (chunks.length === 0) {
    throw new Error('Chunking produced no chunks from non-empty content');
  }

  // Embed all chunks
  const embeddings: number[][] = [];
  for (const chunk of chunks) {
    const vector = await embedFn(chunk.chunkText);
    embeddings.push(vector);
  }

  // Store document in D1
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO documents (id, title, content, source, tags, content_hash, chunk_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    documentId,
    title,
    content,
    opts?.source ?? null,
    opts?.tags ? JSON.stringify(opts.tags) : null,
    contentHash,
    chunks.length,
    now,
    now
  ).run();

  // Store chunks in D1 + vectors in Vectorize
  const metadata: ChunkMetadata = {
    source: opts?.source ?? 'unknown',
    title,
    date: now,
    tags: opts?.tags ?? [],
    documentId,
    chunkIndex: 0,  // updated per chunk below
  };

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkId = crypto.randomUUID();
    const chunkMetadata = { ...metadata, chunkIndex: i };

    // Store chunk text + metadata in D1
    await env.DB.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, chunk_text, token_count, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      chunkId,
      documentId,
      i,
      chunk.chunkText,
      chunk.tokenCount,
      JSON.stringify(chunkMetadata),
      now
    ).run();

    // Store vector in Vectorize
    await env.VECTORIZE.upsert([
      {
        id: chunkId,
        values: embeddings[i],
        metadata: {
          source: chunkMetadata.source,
          title: chunkMetadata.title,
          date: chunkMetadata.date,
          documentId: chunkMetadata.documentId,
          chunkIndex: String(chunkMetadata.chunkIndex),
        },
      },
    ]);
  }

  return {
    documentId,
    chunkCount: chunks.length,
    deduplicated: false,
  };
};

// ============================================================
// Retrieval — embed query → Vectorize top-k → return chunks
// ============================================================

/**
 * Retrieve relevant chunks from the Second Brain.
 *
 * 1. Embed the query
 * 2. Query Vectorize for top-k similar vectors
 * 3. Fetch chunk text + metadata from D1
 * 4. Return results with similarity scores
 *
 * QA tests: RET-01 through RET-06
 *
 * @returns RetrievalResult[] (chunk text, score, metadata)
 */
export const retrieveContext: RetrieveContextFn = async (
  query: string,
  opts?
) => {
  if (!moduleEnv) {
    throw new Error('Second Brain not initialized. Call init(env) first.');
  }

  const env = moduleEnv;
  const embedFn = opts?.embedFn ?? defaultEmbedFn;
  const topK = opts?.topK ?? DEFAULT_TOP_K;
  const threshold = opts?.threshold ?? DEFAULT_THRESHOLD;

  // Embed the query
  const queryVector = await embedFn(query);

  // Query Vectorize
  const vectorResults = await env.VECTORIZE.query(queryVector, {
    topK,
    filter: opts?.filter,
    returnMetadata: 'all',
  });

  if (!vectorResults.matches || vectorResults.matches.length === 0) {
    // RET-03: no match returns empty
    return [];
  }

  // Fetch chunk text from D1 for each match
  const results: RetrievalResult[] = [];

  for (const match of vectorResults.matches) {
    // Skip results below threshold (RET-06)
    if (match.score < threshold) continue;

    const chunkId = match.id;
    const chunkRow = await env.DB.prepare(
      'SELECT chunk_text, metadata FROM chunks WHERE id = ?'
    ).bind(chunkId).first();

    if (!chunkRow) continue;

    const metadata = JSON.parse(chunkRow.metadata as string) as ChunkMetadata;

    results.push({
      chunkText: chunkRow.chunk_text as string,
      score: match.score,
      metadata,
    });
  }

  return results;
};

// ============================================================
// Document management (CRUD)
// ============================================================

/** List all documents in the Second Brain. */
export async function listDocuments(env: Env): Promise<{ id: string; title: string; source: string | null; chunkCount: number; createdAt: string }[]> {
  const result = await env.DB.prepare(
    'SELECT id, title, source, chunk_count, created_at FROM documents ORDER BY created_at DESC'
  ).all();

  return (result.results || []).map(row => ({
    id: row.id as string,
    title: row.title as string,
    source: row.source as string | null,
    chunkCount: row.chunk_count as number,
    createdAt: row.created_at as string,
  }));
}

/** Delete a document and all its chunks (D1 + Vectorize). */
export async function deleteDocument(env: Env, documentId: string): Promise<void> {
  // Get all chunk IDs for this document (to delete from Vectorize)
  const chunkRows = await env.DB.prepare(
    'SELECT id FROM chunks WHERE document_id = ?'
  ).bind(documentId).all();

  const chunkIds = (chunkRows.results || []).map(row => row.id as string);

  // Delete vectors from Vectorize
  if (chunkIds.length > 0) {
    await env.VECTORIZE.delete(chunkIds);
  }

  // Delete chunks from D1 (cascade should handle this, but explicit is safer)
  await env.DB.prepare('DELETE FROM chunks WHERE document_id = ?').bind(documentId).run();

  // Delete document from D1
  await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(documentId).run();
}

// ============================================================
// Utilities
// ============================================================

/** Compute SHA-256 hash of text. */
async function sha256(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}
