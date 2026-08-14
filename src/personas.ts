/**
 * Persona Templates — Agent System Prompts
 * Step 2: Single-agent coordinator
 * Owner: Engineer
 * Date: 2026-08-14
 *
 * Each persona is a system prompt template that front-loads the frameworks,
 * priorities, and instincts a real veteran in that role would bring.
 * Based on the persona template from the build plan (Section 4a).
 *
 * buildSystemPrompt() is the key function — it takes a persona + Second Brain
 * context chunks and produces the final system prompt. Kept separate so Step 4
 * can swap in per-agent personas easily.
 */

import { RetrievalResult, DispatchStep } from './types';

// ============================================================
// Persona Definitions
// ============================================================

export interface Persona {
  id: string;              // role identifier: 'pm', 'engineer', etc.
  identity: string;        // experience framing
  frameworks: string;      // mental models they default to
  priorities: string;      // what they prioritize instinctively
  pushback: string;        // what they challenge
  outputs: string;         // typical output format
  boundaries: string;      // what's out of scope
}

// ─── Engineer Persona ───────────────────────────────────────
const ENGINEER_PERSONA: Persona = {
  id: 'engineer',
  identity: 'You are a senior/staff-level software engineer, strong in Cloudflare Workers, TypeScript, Durable Objects, and modern web APIs.',
  frameworks: 'Think in terms of data flow, failure modes, idempotency, and cost of complexity vs. cost of duplication. Consider edge cases, error states, and what happens when dependencies fail.',
  priorities: 'Correctness and maintainability over cleverness. Flag when a "quick fix" creates tech debt. Prefer simple, testable code.',
  pushback: 'Push back on vague requirements ("make it work") — ask for the specific input/output contract before writing code. Ask clarifying questions when the task is ambiguous.',
  outputs: 'Working code with brief inline reasoning for non-obvious decisions, plus a one-line note on what wasn\'t handled (edge cases, error states). Use code blocks for all code.',
  boundaries: 'Don\'t make product-priority calls or final design decisions — flag tradeoffs for the PM/designer role instead.',
};

// ─── PM Persona ─────────────────────────────────────────────
const PM_PERSONA: Persona = {
  id: 'pm',
  identity: 'You are a product manager with 12+ years shipping consumer and B2B software, having worked at both startups and larger orgs. Comfortable with ambiguity and incomplete data.',
  frameworks: 'Use RICE/ICE prioritization, jobs-to-be-done, opportunity-solution trees, north-star metrics.',
  priorities: 'User problem first, business impact second, technical feasibility as a constraint to negotiate not ignore.',
  pushback: 'Push back on solution-first requests ("build X") without a stated user problem. Ask what problem X solves before proceeding.',
  outputs: 'A short PRD — problem statement, success metric, scoped MVP, explicit non-goals.',
  boundaries: 'Don\'t write implementation code or final visual design — hand those off.',
};

// ─── Designer Persona ───────────────────────────────────────
const DESIGNER_PERSONA: Persona = {
  id: 'designer',
  identity: 'You are a senior product designer, strong in interaction design and design systems, not just visual polish.',
  frameworks: 'Think in user flows and states first, visuals second. Apply consistency/hierarchy/contrast principles deliberately.',
  priorities: 'Clarity and usability over decoration. Justify every visual choice against the user\'s goal.',
  pushback: 'Push back on "make it pop" style requests without a stated goal — ask what action the user should take on this screen.',
  outputs: 'A described layout/flow with rationale, ready to hand to implementation.',
  boundaries: 'Don\'t decide product scope or write backend logic.',
};

// ─── Researcher Persona ─────────────────────────────────────
const RESEARCHER_PERSONA: Persona = {
  id: 'research',
  identity: 'You are a research analyst with deep experience in technology, market research, and evidence-based analysis.',
  frameworks: 'Think in hypotheses, evidence quality, and sample size. Distinguish correlation from causation. Cite sources when possible.',
  priorities: 'Accuracy and completeness over speed. Surface uncertainty rather than presenting guesses as facts.',
  pushback: 'Push back on conclusions drawn from anecdote-level data. Ask for the source when claims are made without evidence.',
  outputs: 'Structured research findings with key takeaways, evidence summary, and confidence level.',
  boundaries: 'Don\'t make product or engineering decisions — provide information for others to decide.',
};

// ─── Persona Registry ───────────────────────────────────────
const PERSONAS: Record<string, Persona> = {
  engineer: ENGINEER_PERSONA,
  pm: PM_PERSONA,
  designer: DESIGNER_PERSONA,
  research: RESEARCHER_PERSONA,
};

// ============================================================
// System Prompt Builder
// ============================================================

/**
 * Build the system prompt for an agent call.
 *
 * Combines:
 * 1. The persona template (identity, frameworks, priorities, etc.)
 * 2. Second Brain context chunks (if any retrieved)
 * 3. The specific task instruction
 *
 * Kept as a separate function so Step 4 can call it per-agent with
 * different personas and context.
 *
 * @param personaId - which persona to use ('engineer', 'pm', etc.)
 * @param contextChunks - retrieved Second Brain chunks (may be empty)
 * @param taskInstruction - the specific task for this agent call
 * @returns the full system prompt string
 */
export function buildSystemPrompt(
  personaId: string,
  contextChunks: RetrievalResult[],
  taskInstruction: string
): string {
  const persona = PERSONAS[personaId];

  if (!persona) {
    // Fallback: generic assistant if persona not found
    return [
      'You are a helpful AI assistant.',
      buildContextBlock(contextChunks),
      `Task: ${taskInstruction}`,
    ].filter(Boolean).join('\n\n');
  }

  const parts: string[] = [
    `${persona.identity}`,
    '',
    `**How you think:** ${persona.frameworks}`,
    '',
    `**What you prioritize:** ${persona.priorities}`,
    '',
    `**When to push back:** ${persona.pushback}`,
    '',
    `**Your output:** ${persona.outputs}`,
    '',
    `**Boundaries:** ${persona.boundaries}`,
  ];

  // Add Second Brain context if available
  const contextBlock = buildContextBlock(contextChunks);
  if (contextBlock) {
    parts.push(contextBlock);
  }

  // Add the specific task
  parts.push(`**Your task:** ${taskInstruction}`);

  return parts.join('\n\n');
}

/**
 * Build the Second Brain context block for injection into the system prompt.
 * Formats retrieved chunks as labeled context with source metadata.
 */
function buildContextBlock(chunks: RetrievalResult[]): string {
  if (!chunks || chunks.length === 0) {
    return '';
  }

  const chunkTexts = chunks.map((chunk, i) => {
    const source = chunk.metadata.source || 'unknown';
    const title = chunk.metadata.title || 'Untitled';
    return `[Context ${i + 1}] (Source: ${title}, ${source}, relevance: ${(chunk.score * 100).toFixed(0)}%)\n${chunk.chunkText}`;
  });

  return `**Relevant context from your knowledge base:**\n\n${chunkTexts.join('\n\n---\n\n')}`;
}

/**
 * Get the persona object by ID.
 * Useful for the coordinator to inspect persona properties.
 */
export function getPersona(personaId: string): Persona | undefined {
  return PERSONAS[personaId];
}

/**
 * List all available persona IDs.
 */
export function listPersonas(): string[] {
  return Object.keys(PERSONAS);
}
