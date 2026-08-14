/**
 * LLM Service — Anthropic API integration
 * Step 2: Single-agent coordinator
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * Provides the default LLM call function using Anthropic's Messages API.
 * Injectable for testing (QA mock: pattern-match on systemPrompt → canned response).
 *
 * Model tier mapping:
 * - 'cheap'  → claude-haiku-3-5 (fast, low-cost, default for most tasks)
 * - 'strong' → claude-sonnet-4-5 (higher quality, for complex coding/reasoning)
 */

import { LLMCallFn, LLMCallOptions, LLMCallResult, LLMMessage, Env, ModelTier } from './types';

// Model IDs (Anthropic API model names)
const MODEL_MAP: Record<ModelTier, string> = {
  cheap: 'claude-haiku-3-5',
  strong: 'claude-sonnet-4-5',
};

// Default options
const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_TIMEOUT_MS = 15000; // PM Gap #2: 15s timeout

// Module-level env reference
let llmEnv: Env | null = null;

/** Initialize the LLM service with environment bindings. */
export function initLLM(env: Env): void {
  llmEnv = env;
}

/**
 * Default LLM call function: calls Anthropic Messages API.
 *
 * Anthropic's API separates system prompt from messages:
 * - System prompt → top-level `system` parameter
 * - User/assistant messages → `messages` array
 *
 * We convert our LLMMessage[] to Anthropic's format:
 * - Extract system messages → join into `system` string
 * - Remaining user/assistant messages → `messages` array
 */
export const defaultLLMCallFn: LLMCallFn = async (
  messages: LLMMessage[],
  options?: LLMCallOptions
): Promise<LLMCallResult> => {
  if (!llmEnv) {
    throw new Error('LLM service not initialized. Call initLLM(env) first.');
  }

  const modelTier = options?.modelTier ?? 'cheap';
  const model = MODEL_MAP[modelTier];
  const maxTokens = options?.maxTokens ?? DEFAULT_MAX_TOKENS;
  const temperature = options?.temperature ?? DEFAULT_TEMPERATURE;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Split system messages from conversation messages
  const systemParts: string[] = [];
  const conversationMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else {
      conversationMessages.push({ role: msg.role, content: msg.content });
    }
  }

  const systemPrompt = systemParts.join('\n\n');

  // Build request body
  const requestBody: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    temperature,
    messages: conversationMessages,
  };

  if (systemPrompt) {
    requestBody.system = systemPrompt;
  }

  // Make the API call with timeout
  const startTime = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': llmEnv.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const durationMs = Date.now() - startTime;

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errorText}`);
    }

    const data = await response.json() as {
      content: Array<{ type: string; text: string }>;
      usage: {
        input_tokens: number;
        output_tokens: number;
      };
      model: string;
    };

    // Extract text from the first text content block
    const content = data.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('');

    return {
      content,
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      model: data.model,
      durationMs,
    };
  } catch (err) {
    clearTimeout(timeoutId);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`LLM call timed out after ${timeoutMs}ms`);
    }
    throw err;
  }
};
