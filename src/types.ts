/**
 * Core Type Definitions — Multi-Agent Orchestrator + Second Brain
 * Step 0: Project setup + interface contracts
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * These types are the contract between implementation (src/) and tests (test/).
 * QA's mocks (test/mocks/embeddings.ts, test/mocks/llm.ts) bind to these types
 * so signatures can't drift. Exported from src/types.ts.
 *
 * Test plan reference: QA test plan v2 (54 cases, comet_message_id=2732159)
 */

// ============================================================
// Second Brain Types
// ============================================================

/** Document stored in D1 (raw content + metadata) */
export interface Document {
  id: string;              // UUID
  title: string;
  content: string;         // raw text/markdown
  source: string | null;   // filename, URL, "paste"
  tags: string[] | null;
  contentHash: string;     // SHA-256(content) for dedup
  chunkCount: number;
  createdAt: string;       // ISO 8601
  updatedAt: string;
}

/** Chunk stored in D1 + Vectorize (text in D1, vector in Vectorize) */
export interface Chunk {
  id: string;              // UUID (also the Vectorize vector ID)
  documentId: string;
  chunkIndex: number;      // position within document
  chunkText: string;
  tokenCount: number;
  metadata: ChunkMetadata;
  createdAt: string;
}

/** Metadata attached to each chunk (stored as JSON in D1, passed to Vectorize) */
export interface ChunkMetadata {
  source: string;
  title: string;
  date: string;
  tags: string[];
  documentId: string;
  chunkIndex: number;
}

/** Result returned from retrieval */
export interface RetrievalResult {
  chunkText: string;
  score: number;           // cosine similarity (0-1)
  metadata: ChunkMetadata;
}

/** Options for the chunking function */
export interface ChunkOptions {
  maxTokens?: number;      // default: 500
  minTokens?: number;      // default: 100
  overlapTokens?: number;  // default: 50
}

/** Options for retrieval */
export interface RetrievalOptions {
  topK?: number;           // default: 5
  threshold?: number;      // min similarity score, default: 0.0 (no threshold)
  filter?: Record<string, string | string[]>;  // Vectorize metadata filter
}

// ============================================================
// Embedding Function (injectable for testing)
// ============================================================

/**
 * Embedding function type. Default implementation calls OpenAI
 * text-embedding-3-small (1536 dimensions). Tests inject a mock
 * that deterministically hashes the string to a fixed vector.
 *
 * QA mock: hash(string) → seed → PRNG → 1536-dim array
 */
export type EmbedFn = (text: string) => Promise<number[]>;

// ============================================================
// LLM Call Function (injectable for testing)
// ============================================================

/** Model tier — controls cost/quality tradeoff */
export type ModelTier = 'cheap' | 'strong';

/** LLM message format (Anthropic-style) */
export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** LLM call options */
export interface LLMCallOptions {
  modelTier?: ModelTier;    // default: 'cheap' (Haiku). 'strong' = Sonnet
  maxTokens?: number;       // default: 2048
  temperature?: number;     // default: 0.7
  timeoutMs?: number;       // default: 15000 (15s — PM Gap #2)
}

/** LLM call result */
export interface LLMCallResult {
  content: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  durationMs: number;
}

/**
 * LLM call function type. Default implementation calls Anthropic API.
 * Tests inject a mock that pattern-matches on systemPrompt content
 * (e.g. contains "Product Manager" → canned PM response).
 *
 * QA mock: pattern-match on systemPrompt → canned response
 */
export type LLMCallFn = (
  messages: LLMMessage[],
  options?: LLMCallOptions
) => Promise<LLMCallResult>;

// ============================================================
// Coordinator / Routing Types
// ============================================================

/** Sub-agent step in a dispatch plan */
export interface DispatchStep {
  agent: string;            // role identifier: 'pm', 'engineer', 'designer', 'research', etc.
  task: string;             // one-line description of what this agent should do
}

/** Result of the coordinator's classification step */
export interface DispatchPlan {
  agents: string[];         // ordered list of agent role IDs to dispatch
  parallel: boolean;        // true = fire in parallel, false = sequential
  modelTier: ModelTier;     // 'cheap' (default) or 'strong' for complex tasks
  steps: DispatchStep[];    // detailed steps for the coordinator_plan SSE event
}

/** Sub-agent execution result */
export interface AgentResult {
  agent: string;            // role identifier
  content: string;          // the agent's output
  inputTokens: number;
  outputTokens: number;
  model: string;
  durationMs: number;
  status: 'ok' | 'error';
  error?: string;           // present if status === 'error'
}

/** Result of a single sub-agent call (from Promise.allSettled) */
export interface AgentCallResult {
  agent: string;
  task: string;
  settled: 'fulfilled' | 'rejected';
  result?: AgentResult;     // present if settled === 'fulfilled'
  error?: string;           // present if settled === 'rejected'
}

// ============================================================
// SSE Event Types (API contract — Tech Lead comet_message_id=2732162)
// ============================================================

export type SSEEventType =
  | 'session'
  | 'context_retrieved'
  | 'coordinator_plan'
  | 'agent_started'
  | 'agent_output'
  | 'agent_complete'
  | 'agent_error'
  | 'coordinator_merging'
  | 'final';

/** SSE event payload (discriminated union by type) */
export type SSEEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'context_retrieved'; chunks: number; sources: string[] }
  | { type: 'coordinator_plan'; parallel: boolean; steps: DispatchStep[] }
  | { type: 'agent_started'; agent: string; model: string }
  | { type: 'agent_output'; agent: string; content: string }
  | { type: 'agent_complete'; agent: string; tokens: number; durationMs: number }
  | { type: 'agent_error'; agent: string; error: string }
  | { type: 'coordinator_merging' }
  | { type: 'final'; content: string };

// ============================================================
// Cloudflare Bindings (env object shape)
// ============================================================

export interface Env {
  // D1 database (Second Brain structured store)
  DB: D1Database;
  // Vectorize index (Second Brain vector store)
  VECTORIZE: VectorizeIndex;
  // Durable Object (orchestrator + session state)
  ORCHESTRATOR: DurableObjectNamespace;
  // Static assets binding (chat UI)
  ASSETS: Fetcher;
  // Secrets (set via wrangler secret put)
  ANTHROPIC_API_KEY: string;
  OPENAI_API_KEY: string;
  API_KEY: string;
}

// ============================================================
// Function Signatures (for implementation + testing)
// ============================================================

/**
 * Chunk a document into ~300-500 token pieces with overlap.
 * Pure function — no I/O. Tested directly (INGEST-01 through INGEST-03).
 */
export type ChunkDocumentFn = (
  text: string,
  opts?: ChunkOptions
) => Chunk[];

/**
 * Ingest a document: chunk → embed → store in D1 + Vectorize.
 * Idempotent via content hash (INGEST-05).
 */
export type IngestDocumentFn = (
  title: string,
  content: string,
  opts?: {
    source?: string;
    tags?: string[];
    embedFn?: EmbedFn;     // injectable for testing
  }
) => Promise<{ documentId: string; chunkCount: number; deduplicated: boolean }>;

/**
 * Retrieve relevant chunks from the Second Brain.
 * Embeds the query, queries Vectorize for top-k, returns chunks + metadata.
 */
export type RetrieveContextFn = (
  query: string,
  opts?: RetrievalOptions & {
    embedFn?: EmbedFn;     // injectable for testing
  }
) => Promise<RetrievalResult[]>;

/**
 * Classify a user request and produce a dispatch plan.
 * Default uses an LLM call; tests inject a mock.
 */
export type ClassifyRequestFn = (
  message: string,
  opts?: {
    llmCallFn?: LLMCallFn;  // injectable for testing
  }
) => Promise<DispatchPlan>;
