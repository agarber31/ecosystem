/**
 * Orchestrator Durable Object — Multi-Agent Orchestrator
 * Step 2: Single-agent coordinator
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * The DO is the orchestrator. In Step 2, it handles:
 * - Retrieve Second Brain context for the user's message
 * - Build a system prompt with the Engineer persona + context
 * - Call Anthropic Haiku via the LLM service
 * - Return a plain JSON response (SSE streaming deferred to Step 4)
 *
 * Step 3 will add: session state (conversation history persistence)
 * Step 4 will add: multi-agent dispatch (Promise.allSettled parallel)
 * Step 4 will add: SSE streaming with 9 event types
 */

import { Env, LLMMessage } from './types';
import { init as initSecondBrain, retrieveContext } from './second-brain';
import { initLLM, defaultLLMCallFn } from './llm';
import { buildSystemPrompt } from './personas';

// Default persona for Step 2 (single-agent). Step 4 will add classification.
const DEFAULT_PERSONA = 'engineer';

// How many Second Brain chunks to inject into the prompt
const CONTEXT_TOP_K = 5;

export class OrchestratorDO implements DurableObject {
  private state: DurableObjectState;
  private env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const body = await request.json() as { message: string; sessionId: string };

    if (!body.message) {
      return new Response(JSON.stringify({ error: 'message is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Initialize services with env bindings
    initSecondBrain(this.env);
    initLLM(this.env);

    try {
      // Step 2 pipeline: retrieve context → build prompt → LLM call → return

      // 1. Retrieve relevant context from Second Brain
      const contextChunks = await retrieveContext(body.message, {
        topK: CONTEXT_TOP_K,
      });

      // 2. Build system prompt with persona + context
      const systemPrompt = buildSystemPrompt(
        DEFAULT_PERSONA,
        contextChunks,
        body.message
      );

      // 3. Build LLM messages (system prompt + user message)
      const messages: LLMMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: body.message },
      ];

      // 4. Call LLM (Haiku for Step 2 — cheap tier)
      const llmResult = await defaultLLMCallFn(messages, {
        modelTier: 'cheap',
        maxTokens: 2048,
        temperature: 0.7,
        timeoutMs: 15000,
      });

      // 5. Return plain JSON response (SSE deferred to Step 4)
      return new Response(JSON.stringify({
        sessionId: body.sessionId,
        response: llmResult.content,
        contextUsed: contextChunks.length,
        contextSources: contextChunks.map(c => c.metadata.title),
        tokens: {
          input: llmResult.inputTokens,
          output: llmResult.outputTokens,
        },
        model: llmResult.model,
        latencyMs: llmResult.durationMs,
      }), {
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      const errorMsg = (err as Error).message;

      // Check if it's a timeout or API error
      const isTimeout = errorMsg.includes('timed out');
      const isApiError = errorMsg.includes('API error');

      return new Response(JSON.stringify({
        error: isTimeout ? 'LLM call timed out' : 'Orchestration failed',
        detail: errorMsg,
        sessionId: body.sessionId,
        retryable: isTimeout || isApiError,
      }), {
        status: isTimeout ? 504 : 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }
}
