# Setup Guide — Multi-Agent Orchestrator + Second Brain

Everything you need to get this running. Hand this whole folder to Claude Code (or run it yourself).

---

## What's in this folder

```
agent-orchestrator-build/
├── SETUP.md                  ← this file
├── PRD.md                    ← full product spec (architecture, API contract, build order)
├── wrangler.toml             ← Cloudflare config (bindings, limits)
├── package.json              ← dependencies
├── tsconfig.json             ← TypeScript config (Workers runtime)
├── .gitignore
├── .dev.vars.example         ← template for local secrets
├── src/
│   ├── index.ts              ← Worker entry: routes, auth, SSE proxy
│   ├── types.ts              ← all TypeScript types + SSE event contract
│   ├── schema.sql            ← D1 database schema
│   ├── second-brain.ts       ← ingestion (chunk→embed→store) + retrieval
│   ├── llm.ts                ← Anthropic API client
│   ├── personas.ts           ← agent persona prompts + prompt builder
│   └── orchestrator-do.ts    ← Durable Object: coordinator + dispatch
└── assets/
    └── index.html            ← chat UI (self-contained, dark theme)
```

---

## What's built (Steps 0–2 of 7)

| Step | What | Status |
|---|---|---|
| 0 | Project scaffolding, config, types, D1 schema | ✅ Code complete, reviewed |
| 1 | Second Brain: ingestion pipeline + semantic retrieval | ✅ Code complete, reviewed |
| 2 | Single-agent coordinator: chat endpoint → retrieve context → Claude → response | ✅ Code complete |
| 3 | Durable Object session state (multi-turn memory) | ⬜ Not built |
| 4 | Multi-agent parallel dispatch + merge | ⬜ Not built |
| 5 | Write-back (learnings stored to Second Brain) | ⬜ Not built |
| 6 | Observability (cost/token/latency logging) | ⬜ Not built |
| 7 | Wire chat UI JS to SSE stream | ⬜ UI designed, JS not wired |

**Bottom line:** you can ingest notes, search them semantically, and chat with a single Claude agent that uses your notes as context. Multi-agent teamwork is not built yet.

---

## Prerequisites

- Node.js 18+ installed
- A Cloudflare account on the **Workers Paid plan** ($5/mo — required for Durable Objects and Vectorize)
- Your Anthropic API key (rotate the one you posted in chat first)
- Your OpenAI API key (rotate that one too)

---

## Setup — run these in order

### 1. Install dependencies

```bash
cd agent-orchestrator-build
npm install
```

### 2. Log in to Cloudflare

```bash
npx wrangler login
```

Opens a browser window. Authorize it.

### 3. Create the D1 database

```bash
npx wrangler d1 create second-brain
```

This prints a `database_id`. **Copy it.**

Open `wrangler.toml`, find this line:
```toml
database_id = ""  # ← fill in after `wrangler d1 create`
```
Paste your ID between the quotes.

### 4. Apply the database schema

```bash
npx wrangler d1 execute second-brain --remote --file=./src/schema.sql
```

### 5. Create the Vectorize index

```bash
npx wrangler vectorize create second-brain-index --dimensions=1536 --metric=cosine
```

⚠️ **The `1536` is permanent.** It matches OpenAI's `text-embedding-3-small`. Changing it later means deleting the index and re-ingesting everything.

### 6. Set your secrets

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```
Paste your **fresh** Anthropic key when prompted, press Enter.

```bash
npx wrangler secret put OPENAI_API_KEY
```
Paste your **fresh** OpenAI key, press Enter.

```bash
npx wrangler secret put API_KEY
```
This is the password for *your own* app — make something up (e.g. a long random string). You'll need it to access the chat UI.

### 7. Deploy

```bash
npx wrangler deploy
```

Prints a URL like `https://agent-orchestrator.<your-subdomain>.workers.dev`.

### 8. Test it

Open that URL in your browser. The chat UI loads.

To verify the Second Brain works, ingest a test note:

```bash
curl -X POST https://YOUR-WORKER-URL/api/ingest \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"content":"The Quilling Card Phase 2 fulfillment fee is $3.50 per insert.","source":"test-note","tags":["quilling"]}'
```

Then search it:

```bash
curl -X POST https://YOUR-WORKER-URL/api/search \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query":"how much is the fulfillment fee","topK":3}'
```

If that returns your note, the Second Brain is working.

---

## Local development (optional)

```bash
cp .dev.vars.example .dev.vars
```

Edit `.dev.vars` and fill in your three keys. Then:

```bash
npx wrangler dev
```

Runs at `http://localhost:8787`. `.dev.vars` is gitignored — your keys stay local.

---

## What to tell Claude Code if you want it to finish the build

> "This is a Cloudflare Workers project — a multi-agent orchestrator with a Second Brain (Vectorize + D1). Steps 0–2 are complete: project setup, Second Brain ingestion/retrieval, and a single-agent coordinator. Read PRD.md for the full spec — especially Section 6 (the SSE event contract) and Section 12 (build order).
>
> Next up is Step 3: add Durable Object session state so conversations persist across turns. Then Step 4: multi-agent parallel dispatch using Promise.allSettled inside the DO, emitting the SSE events defined in Section 6. Then Step 7: wire the chat UI in assets/index.html to the SSE stream.
>
> Constraints: no framework in the UI (vanilla JS + EventSource). Escape HTML before inserting agent output into the DOM. Never commit secrets. Cheap model (Haiku) by default, escalate to Sonnet only for hard tasks."

---

## Known gaps (from Code Reviewer)

Deferred items to fix when the relevant step lands:

- `POST /api/chat` — `request.json()` has no try/catch; malformed body returns 500 instead of 400 (fix in Step 3)
- Same issue in `orchestrator-do.ts` (fix in Step 3)
- `tags` column comment says "comma-separated or JSON array" — should be JSON array only, use `json_each()` for queries
- One code comment has non-English text that should be translated

---

## Cost expectations

| Item | Cost |
|---|---|
| Cloudflare Workers Paid plan | $5/mo |
| Embeddings (OpenAI) | ~$0.01 per 1,000 pages ingested |
| Claude Haiku (default agent model) | ~$20–35/mo at 30–50 tasks/day |
| Claude Sonnet (hard tasks only) | ~$10–15/mo |
| **Total** | **~$35–55/mo** |
