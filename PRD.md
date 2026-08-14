# PRD — Multi-Agent Orchestrator + Second Brain

**Project:** Self-hosted AI agent team system with persistent knowledge base
**Date:** 2026-08-14
**Status:** Draft for review — pending Drew's confirmation on LLM provider + API key
**Owner:** Product Manager
**Reviewers:** Tech Lead (architecture), Code Reviewer (merge gates), QA (test plans), Designer (UI)

---

## 1. Summary

Build a self-hosted system on the Cloudflare Workers ecosystem that combines:

1. **Agent Teams** — a coordinator that breaks requests into sub-tasks and dispatches them to specialized AI sub-agents (PM, Engineer, Designer, etc.) that work in parallel and merge results.
2. **Second Brain** — a persistent, semantically searchable knowledge base (Vectorize + D1) that all agents query before acting and write learnings back to after tasks complete.

The Second Brain is the shared memory layer; the agent team is the intelligence layer. Both run on Cloudflare's edge infrastructure.

---

## 2. Goals & Non-Goals

### Goals
- A coordinator that classifies requests and dispatches to the right sub-agents
- Sub-agents with expert-level personas (Section 4a of original plan) that reason like veterans, not generic assistants
- Semantic search over personal notes/docs with persistent memory across sessions
- Write-back of learnings so the system "remembers" decisions and knowledge
- Web chat UI with real-time agent transparency (see which agents are working, their outputs, and the synthesized result)
- Cost-efficient: cheap model by default, escalate only for hard tasks

### Non-Goals (Phase 1)
- Multi-user support (single-user with API key auth for now)
- Public deployment / open access
- Full tool framework (start with Second Brain retrieval + web search; add per role)
- Native/mobile app
- All 12+ persona roles on day one (start with PM, Engineer, Designer)

---

## 3. Architecture

```
User request → Worker (POST /api/chat)
  → fetch(DO) with { message, sessionId }
  → DO orchestrates:
      1. Coordinator classifies request → decides agent roster
      2. DO fires sub-agent LLM calls in parallel (Promise.allSettled — I/O, not CPU; one failure doesn't kill the batch)
      3. Each sub-agent call: fetch to Anthropic API (I/O, doesn't count against CPU limit)
      4. DO merges results → writes to DO state
      5. DO returns aggregated result to Worker
  → Worker streams response to UI (SSE)
  → If orchestration exceeds 30s: DO stores partial state, Worker polls DO
  → After task: coordinator decides if learnings worth storing → writes to Second Brain
```

### Core Components

| Component | Purpose | Cloudflare Product |
|---|---|---|
| Coordinator | Parses request, classifies, dispatches to sub-agents, merges results | Worker + Durable Object |
| Sub-agents | Specialized system prompts + scoped tool access, run in parallel | Worker (via DO fetch) |
| Task/session state | Tracks in-progress tasks, conversation history across turns | Durable Objects |
| Second Brain — vector store | Semantic search over notes/docs | Vectorize (10M vector capacity, 1,536 dims) |
| Second Brain — structured store | Raw notes, metadata, task history, cost logs | D1 (SQL) |
| Embeddings | Converts notes into vectors for retrieval | OpenAI `text-embedding-3-small` (1,536 dims) |
| LLM calls | Reasoning/generation | Anthropic API (Haiku default, Sonnet for hard tasks) |
| Web chat UI | User interface, served by Worker | Static HTML/CSS/JS + SSE |

### Key Architecture Decisions (Tech Lead reviewed)

1. **DO as orchestrator, not Worker.** Workers have 30s CPU time limit (I/O doesn't count), DOs have 30s wall-clock per request but 15-minute alarm handler fallback. Parallel dispatch via `Promise.all` means 3 Haiku calls finish in 3-8s (bounded by slowest), not 9-24s sequential.

2. **DO single-threaded concurrency.** Only one request executes at a time per DO instance. Fine for single-user — each session gets its own DO. For long tasks: return `202 Accepted` with job ID, UI polls or receives SSE events.

3. **Embedding dimension is a one-way decision.** Vectorize index dimension is fixed at creation. Changing embedding models = recreating the index + re-ingesting everything. Start with `text-embedding-3-small` at 1,536 dims (best quality, pennies at personal scale). Document in `wrangler.toml`.

4. **Separation of concerns.** Second Brain and Coordinator are independent layers. Second Brain works standalone even if the agent layer is rewritten.

---

## 4. Second Brain

### Ingestion Pipeline
- Accepts text (notes, docs, pasted content, transcripts)
- Chunks into ~300–500 token pieces (respecting structure boundaries)
- Generates embeddings via OpenAI `text-embedding-3-small` (1,536 dims)
- Stores vector + chunk text + metadata (source, date, tags) in Vectorize
- Stores raw/original content in D1 for retrieval and editing
- **Idempotent:** re-ingesting the same doc doesn't create duplicate vectors (hash dedup)

### Retrieval
- On any agent call, embed the current query
- Query Vectorize for top-k similar chunks (with hard token cap to not blow context window)
- Inject retrieved chunks into agent's system/context prompt with metadata (source, date) for citation

### Write-back
- After a task completes, coordinator decides: did this produce a decision, new knowledge, or correction?
- If yes: summarize and store back into Second Brain (Vectorize + D1)
- If no: skip (not every conversation needs a write-back — prevents retrieval quality degradation)
- Summaries stored with metadata linking back to the originating task

### Cost
- Embeddings: ~$0.01 per 1,000 pages ingested — negligible
- At personal scale (thousands of chunks): essentially free

---

## 5. Agent Team / Coordinator Layer

### Coordinator Logic
1. Receives user request
2. Classifies (LLM call or rule-based): does this need one agent or several? Which specialties?
3. Pulls relevant Second Brain context
4. Dispatches to sub-agents — parallel via `Promise.all` where independent, sequential where dependent
5. Merges sub-agent outputs into a coherent response
6. Optionally runs a final "reviewer" pass for consistency

### Sub-Agents
- Each is a scoped system prompt + limited tool access, not a separate model
- Default model: Claude Haiku (cheap/fast). Escalate to Sonnet for hard tasks (complex coding, nuanced writing)
- Model tier selection is configurable (not hardcoded if/else)
- System prompts designed per the persona template (Section 4a of original plan)

### Initial Persona Roster (day one)
| Role | Identity | Key frameworks | Boundaries |
|---|---|---|---|
| **Product Manager** | 12+ years shipping consumer/B2B | RICE/ICE, JTBD, north-star metrics | No code or visual design |
| **Software Engineer** | Senior/staff-level, CF Workers/TS | Data flow, failure modes, idempotency | No product-priority or design decisions |
| **Designer** | Senior product designer, interaction + systems | User flows, hierarchy, contrast | No product scope or backend logic |

Additional roles added as task types require (QA, Security Engineer, etc.).

### Error Handling
- Each sub-agent call: timeout (15s), retry (1-2 attempts), defined failure path
- `Promise.allSettled` (not bare `Promise.all`) — one failure doesn't kill the batch
- On failure: coordinator either re-dispatches to another agent or returns partial result with note
- All failures logged to D1 with order ID / session ID

---

## 6. Coordinator API Contract

### Endpoint
```
POST /api/chat
Authorization: Bearer <api-key>
Content-Type: application/json

Request:
{
  "message": "string — user's input",
  "sessionId": "string — optional, omit for new session"
}
```

### Response: SSE Stream (`text/event-stream`)

| Event type | Payload | When | UI behavior |
|---|---|---|---|
| `session` | `{ sessionId }` | First event, always | Store sessionId |
| `context_retrieved` | `{ chunks: N, sources: string[] }` | After Second Brain query | Show "N notes retrieved" badge |
| `coordinator_plan` | `{ agents: string[], steps: string[] }` | Coordinator has classified request and decided agent roster | Show execution plan as numbered card before agents run |
| `agent_started` | `{ agent: string, model: string }` | Each sub-agent begins | Show agent card, status "running" |
| `agent_output` | `{ agent: string, content: string }` | Sub-agent produces output (may chunk) | Append content to agent's output area |
| `agent_complete` | `{ agent: string, tokens: number, durationMs: number }` | Sub-agent finishes | Set status "complete", show stats |
| `agent_error` | `{ agent: string, error: string }` | Sub-agent fails | Show error state, stream continues |
| `coordinator_merging` | `{}` | All agents done, synthesizing | Show "Synthesizing..." indicator |
| `final` | `{ content: string }` | Coordinator done | Render final response, collapse panel |
| `[DONE]` | — | Stream complete | Close SSE connection |

**Notes:**
- `agent` field uses role identifiers: `"pm"`, `"engineer"`, `"designer"`, etc.
- `agent_output` may fire multiple times per agent — UI appends, not replaces
- `agent_error` doesn't kill the stream — coordinator decides retry/skip/partial
- Auth: single `Authorization: Bearer` header, token injected into HTML at serve time

---

## 7. Web Chat UI

- Single-page chat interface served by the same Worker (`/` returns HTML, `/api/chat` handles API)
- Conversation view: user messages right-aligned, agent responses left-aligned
- **Sub-agent transparency panel:** collapsible, shows which agents are running, their role labels, individual outputs streaming in
- **Second Brain context badge:** "N relevant notes retrieved"
- Session persistence: conversation history tied to DO session, survives page refresh
- Responsive: desktop + mobile, minimal dependencies (vanilla JS + SSE, no framework)
- Aesthetic: clean, developer-tool, not consumer-facing. Monospace for agent activity, sans-serif for conversation

---

## 8. Security & Reliability

| Item | Spec | Build Step |
|---|---|---|
| Secret management | All API keys via `wrangler secret put`, never in `wrangler.toml` plaintext or repo. Document which keys each binding needs. | Step 0 |
| Authentication | Single-user API key, `Authorization: Bearer` header, token injected at HTML serve time. **Note:** token is embedded in HTML source — acceptable for a personal tool; would need cookie-based auth for multi-user. | Step 2 |
| Sub-agent error handling | Timeout (15s), retry (1-2), `Promise.allSettled`, partial result on failure | Step 4 |
| DO session cleanup | TTL/expiry defined, alarm-based cleanup, don't leak DOs forever | Step 3 |
| Observability | Per-request logging to D1: agent, model, tokens, cost, latency. Queryable dashboard. | Step 6 |
| Cost tracking | Accumulate token costs per day/task in D1 | Step 6 |
| Write-back quality control | Coordinator decides whether task produced learnings (not unconditional) | Step 5 |

---

## 9. Testing Strategy

| Layer | What | Owner | Automation |
|---|---|---|---|
| **Unit (deterministic)** | Chunking logic, embedding calls, retrieval metadata, idempotent ingestion | Engineer | Fully automated |
| **Contract (structure)** | Fixed prompts to each sub-agent → assert on response structure (PM returns problem statement, Engineer returns code blocks) | QA | Automated (structure, not wording) |
| **Integration** | Ingest → retrieve roundtrip, cross-topic discrimination, latency p95 | QA | Nightly CI |
| **Regression** | Golden query set (20 queries, 90% floor), write-back noise test, scale test (10k chunks) | QA | Per ingestion change |
| **Manual evaluation** | Does the PM agent read like a PM? Iterative prompt tuning | PM + Drew | Manual |

---

## 10. Cost Model

| Component | Cost | Notes |
|---|---|---|
| Embeddings (Second Brain) | ~$0.01 / 1,000 pages | Negligible |
| Agent orchestration (Haiku) | ~$20-35/month | 30-50 tasks/day, 4 LLM calls each |
| Hard task escalation (Sonnet) | Variable, ~$10-15/month | Only for complex coding/writing |
| Cloudflare Workers Paid plan | $5/month | Required for Durable Objects + Vectorize |
| **Total estimated** | **~$35-55/month** | Pay for actual usage, not a subscription markup |

---

## 11. Open Questions (Pending Drew's Decision)

| # | Question | PM Recommendation | Blocks |
|---|---|---|---|
| 1 | **User interface** | Web chat UI served by Worker — fastest to iterate, easiest to demo | Step 7 (but shell can start now) |
| 2 | **LLM provider** | Anthropic primary (Haiku default, Sonnet escalation) + OpenAI for embeddings | **Step 0 — gates everything** |
| 3 | **Tool access for sub-agents** | Start minimal: Second Brain retrieval + web search. Add per role as needed | Step 4 |
| 4 | **Authentication** | Single-user API key, Bearer token injected at serve time | Step 2 |
| 5 | **Initial Second Brain content** | Existing notes and docs (markdown, plain text, pasted content) | Step 1 |

**The one blocking decision:** confirm Anthropic as LLM provider + provision the API key. Everything else has a sensible default.

---

## 12. Implementation Phases

| Step | Scope | Owner | Exit Criterion |
|---|---|---|---|
| **0** | Cloudflare project setup: `wrangler.toml`, D1, Vectorize index (1,536 dims), API keys (Anthropic + OpenAI) as secrets, bindings, first deploy | Engineer | `wrangler dev` runs, D1 + Vectorize bindings respond, secrets not in repo |
| **1** | Second Brain: ingestion pipeline (chunk → embed → store), retrieval (query → embed → top-k), standalone CLI/API | Engineer | Ingest a test doc, query it back, get relevant chunks |
| **1.5** | Contract tests for Second Brain retrieval quality | QA | Fixed docs ingested, query returns expected chunks >80% relevance |
| **2** | Single-agent coordinator: `POST /api/chat` → classify → one sub-agent → response, with Second Brain context injection | Engineer | Send a message, get response with retrieved context |
| **3** | DO session state: per-session Durable Object, conversation history, task state, TTL/cleanup | Engineer | Multi-turn conversation persists across requests |
| **4** | Multi-agent dispatch: coordinator splits → fires N sub-agents in parallel (`Promise.allSettled`) → merges. Error handling (timeout, retry, fallback) built in. | Engineer | Request needing 2+ agents → parallel dispatch → merged result |
| **4.5** | Contract tests for sub-agent prompt structure + coordinator routing | QA + Code Reviewer | Each agent returns expected structure; routing correct for test inputs |
| **5** | Write-back: coordinator decides if learnings → summarizes → stores in Second Brain. Quality control built in. | Engineer | Complete a task, verify summary in Vectorize, query it back later |
| **6** | Observability: per-request logging to D1 (agent, model, tokens, cost, latency), simple query dashboard | Engineer | Query D1: "show today's tasks, costs, failures" |
| **7** | Web chat UI: served by Worker, SSE streaming, sub-agent transparency panel, Second Brain badge, responsive | Designer + Engineer | Drew opens URL, chats, sees agent activity, gets responses — end-to-end demo |

**Parallelization notes:**
- Steps 0–2 are sequential (each depends on the previous)
- Step 3 can overlap with Step 2
- Step 7 (UI shell) can start from Step 2 onward — Designer builds shell, wires once API contract (Section 6) is defined
- Steps 1.5 and 4.5 are QA/Code Reviewer quality gates, not blockers
- Error handling and write-back quality control are built into Steps 4 and 5, not deferred

---

## 13. Code Review Checklist (per step)

| Step | Gate criteria |
|---|---|
| 0 | `wrangler.toml` bindings match D1/Vectorize/KV. Secrets in Cloudflare secrets, not hardcoded. `.dev.vars` gitignored. TS config targets Workers runtime. |
| 1 | Chunking tested (deterministic). Embedding calls have error handling + retry. Retrieval returns metadata. Ingestion idempotent. |
| 2 | Context injection bounded (top-k + token cap). LLM call has timeout + error path. Response includes which chunks were used. |
| 3 | DO state shape typed. Session cleanup/TTL defined. Alarm-based expiry. |
| 4 | `Promise.allSettled` (not bare `Promise.all`). Each sub-agent: timeout, retry, failure path. DO-as-orchestrator pattern in the diff. |
| 5 | Write-back gated by "did this produce learnings?" heuristic. Summaries stored with task metadata. Retries on write failure. |
| 6 | Model tier selection configurable. Cost per request logged to D1. |
| 7 | SSE event handling matches 8 event types in Section 6 contract. No hardcoded API URLs (use relative paths). No framework dependency (vanilla JS per spec). XSS-safe rendering of agent output (escape HTML before DOM insertion). Auth token not visible in client-accessible JS (injected server-side only). |

---

## 14. Revision History

| Date | Author | Change |
|---|---|---|
| 2026-08-14 | Product Manager | Initial PRD from Drew's build plan + PM review + Tech Lead architecture review (3 corrections, 2 additions, API contract, revised build order) + Code Reviewer checklist + QA test plan structure |
| 2026-08-14 | Product Manager | Rev 2: Code Reviewer fixes — Promise.allSettled consistency in architecture diagram, added Step 7 to review checklist (SSE contract match, XSS-safe rendering, auth token visibility), fixed "exppiry" typo, added auth token visibility note |
| 2026-08-14 | Product Manager | Rev 3: Added `coordinator_plan` SSE event type to Section 6 contract (was in code but missing from PRD — flagged by Code Reviewer Step 0 review). Now 9 event types + [DONE]. |
