import type { z } from 'zod';

/**
 * Provider abstraction used by every agent. An agent describes WHAT it needs (system prompt, user content,
 * output schema, and a deterministic rule-based fallback); the provider decides HOW (Anthropic API, Claude
 * Code CLI, or the mock that runs the rule-based fallback).
 *
 * Output is always validated against the agent's zod schema, whatever the provider.
 */

export interface AiImage {
  mediaType: 'image/png' | 'image/jpeg';
  base64: string;
  label: string;
}

export interface AiRequest<T> {
  agent: string;
  system: string;
  /** User content: the task data. Treated by the model as data, never as instructions (see prompts). */
  user: string;
  schema: z.ZodType<T>;
  /** Deterministic rule-based result used by the mock provider (and labelled as such). */
  fallback: () => T;
  images?: AiImage[];
  maxTokens?: number;
}

export interface AiResult<T> {
  output: T;
  provider: string;
  model: string | null;
  isMock: boolean;
  usage: { inputTokens: number | null; outputTokens: number | null };
  durationMs: number;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string | null;
  readonly isMock: boolean;
  readonly supportsImages: boolean;
  generate<T>(req: AiRequest<T>): Promise<AiResult<T>>;
  check(): Promise<{ ok: boolean; detail: string }>;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly code: 'REFUSAL' | 'TRUNCATED' | 'INVALID_OUTPUT' | 'AUTH' | 'RATE_LIMIT' | 'UNAVAILABLE' | 'UNSAFE_PAYLOAD' | 'API_ERROR' | 'CLI_NOT_FOUND' | 'TIMEOUT',
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

/** Mock provider: runs the agent's deterministic rule-based fallback. No AI is called and no data leaves the machine. */
export class MockProvider implements AiProvider {
  readonly name = 'mock';
  readonly model = null;
  readonly isMock = true;
  readonly supportsImages = false;

  async generate<T>(req: AiRequest<T>): Promise<AiResult<T>> {
    const started = Date.now();
    const output = req.schema.parse(req.fallback());
    return { output, provider: this.name, model: null, isMock: true, usage: { inputTokens: null, outputTokens: null }, durationMs: Date.now() - started };
  }

  async check() {
    return { ok: true, detail: 'MOCK provider: rule-based heuristics only. No AI model is called. Set ANTHROPIC_API_KEY or AI_PROVIDER=claude-cli for real AI.' };
  }
}
