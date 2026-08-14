-- ============================================================
-- Second Brain D1 Schema
-- Step 0: Cloudflare project setup
-- Owner: Engineer
-- Date: 2026-08-14
-- ============================================================
-- Run via: wrangler d1 execute second-brain --file=src/schema.sql
-- ============================================================

-- ─── Documents table ─────────────────────────────────────────
-- Raw/original content for retrieval and editing.
-- content_hash enables idempotent ingestion (INGEST-05).
CREATE TABLE IF NOT EXISTS documents (
  id           TEXT PRIMARY KEY,          -- UUID
  title        TEXT NOT NULL,
  content      TEXT NOT NULL,             -- raw text/markdown
  source       TEXT,                       -- filename, URL, "paste", etc.
  tags         TEXT,                       -- comma-separated or JSON array
  content_hash TEXT NOT NULL UNIQUE,      -- SHA-256 of content (dedup, DB-enforced)
  chunk_count  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(content_hash);
CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at);

-- ─── Chunks table ────────────────────────────────────────────
-- Metadata for each chunk. The actual vectors live in Vectorize;
-- this table stores the chunk text + metadata for retrieval and display.
CREATE TABLE IF NOT EXISTS chunks (
  id           TEXT PRIMARY KEY,          -- UUID (also the Vectorize vector ID)
  document_id  TEXT NOT NULL,
  chunk_index  INTEGER NOT NULL,          -- position within the document
  chunk_text   TEXT NOT NULL,
  token_count  INTEGER NOT NULL DEFAULT 0,
  metadata     TEXT,                       -- JSON: {source, date, tags, title}
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_index ON chunks(document_id, chunk_index);

-- ─── Task log table (observability — Step 6, but schema ready) ──
-- Per-request logging: which agents ran, how long, what model, tokens, cost.
CREATE TABLE IF NOT EXISTS task_log (
  id           TEXT PRIMARY KEY,          -- UUID
  session_id   TEXT,                       -- DO session ID
  request_text TEXT NOT NULL,
  agents_run   TEXT,                       -- JSON array of agent names
  models_used  TEXT,                       -- JSON array of model names
  total_tokens INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd     REAL NOT NULL DEFAULT 0.0,
  latency_ms   INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'ok', -- ok | partial | failed
  error_message TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_task_log_created ON task_log(created_at);
CREATE INDEX IF NOT EXISTS idx_task_log_status ON task_log(status);
CREATE INDEX IF NOT EXISTS idx_task_log_session ON task_log(session_id);

-- ─── Webhook log table (idempotency — future, schema ready) ──
-- For any external webhook integrations that need dedup.
CREATE TABLE IF NOT EXISTS webhook_log (
  id           TEXT PRIMARY KEY,
  source       TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  payload_hash TEXT,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  action       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webhook_log_source ON webhook_log(source, event_type);
