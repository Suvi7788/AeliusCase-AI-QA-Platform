import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { AiProvider, AiRequest, AiResult } from './provider.js';
import { AiProviderError } from './provider.js';
import { containsKnownSecret } from '../security/redact.js';

/**
 * Claude via the Anthropic Messages API, using structured outputs (`betaZodOutputFormat`) so the response is
 * parsed and validated against the agent's zod schema. Adaptive thinking; effort from AI_EFFORT.
 *
 * Refusal fallback: with AI_REFUSAL_FALLBACK=default (the default) the server-side fallback beta is sent, so a
 * policy decline is retried on a fallback model inside the same call. A remaining refusal is reported as an
 * error, never as an empty result.
 */
export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  readonly isMock = false;
  readonly supportsImages = true;
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly opts: { effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; refusalFallback: 'default' | 'off'; timeoutMs: number; fetch?: typeof fetch },
  ) {
    this.client = new Anthropic({ apiKey, timeout: opts.timeoutMs, maxRetries: 2, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  }

  async generate<T>(req: AiRequest<T>): Promise<AiResult<T>> {
    if (containsKnownSecret(req.system) || containsKnownSecret(req.user)) {
      throw new AiProviderError('The AI request contained a configured secret value and was not sent.', 'UNSAFE_PAYLOAD');
    }
    const started = Date.now();
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const img of req.images ?? []) {
      content.push({ type: 'text', text: `Attached image: ${img.label}` });
      content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } });
    }
    content.push({ type: 'text', text: req.user });

    const params = {
      model: this.model,
      max_tokens: req.maxTokens ?? 16000,
      // The system prompt is stable per agent: cache it so repeated runs of an agent reuse the prefix.
      system: [{ type: 'text' as const, text: req.system, cache_control: { type: 'ephemeral' as const } }],
      messages: [{ role: 'user' as const, content }],
      thinking: { type: 'adaptive' as const },
      output_config: { effort: this.opts.effort, format: betaZodOutputFormat(req.schema) },
      ...(this.opts.refusalFallback === 'default' ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    };

    let response;
    try {
      response = await this.client.beta.messages.parse(params as any, { timeout: this.opts.timeoutMs });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new AiProviderError(`Anthropic API rejected the credentials (${err.status}). Check ANTHROPIC_API_KEY.`, 'AUTH');
      }
      if (err instanceof Anthropic.RateLimitError) throw new AiProviderError('Anthropic API rate limit reached; try again shortly.', 'RATE_LIMIT');
      if (err instanceof Anthropic.APIConnectionTimeoutError) throw new AiProviderError('Anthropic API request timed out.', 'TIMEOUT');
      if (err instanceof Anthropic.APIConnectionError) throw new AiProviderError('Could not reach the Anthropic API.', 'UNAVAILABLE');
      if (err instanceof Anthropic.APIError) throw new AiProviderError(`Anthropic API error ${err.status ?? ''}: ${err.message}`, 'API_ERROR');
      throw new AiProviderError(`Structured output did not match the expected schema: ${(err as Error).message}`, 'INVALID_OUTPUT');
    }

    if (response.stop_reason === 'refusal') {
      throw new AiProviderError(`The model declined this request${response.stop_details && 'category' in response.stop_details ? ` (${(response.stop_details as any).category})` : ''}.`, 'REFUSAL');
    }
    if (response.stop_reason === 'max_tokens') {
      throw new AiProviderError('The model response was cut off at max_tokens; reduce the scope (fewer test cases) and retry.', 'TRUNCATED');
    }
    const parsed = response.parsed_output;
    if (parsed === null || parsed === undefined) throw new AiProviderError('The model returned no structured output.', 'INVALID_OUTPUT');
    const output = req.schema.parse(parsed);
    return {
      output,
      provider: this.name,
      model: response.model ?? this.model,
      isMock: false,
      usage: { inputTokens: response.usage?.input_tokens ?? null, outputTokens: response.usage?.output_tokens ?? null },
      durationMs: Date.now() - started,
    };
  }

  async check() {
    try {
      const m = await this.client.models.retrieve(this.model);
      return { ok: true, detail: `Anthropic API reachable; model ${m.id} available.` };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) return { ok: false, detail: 'Anthropic API rejected the API key.' };
      if (err instanceof Anthropic.NotFoundError) return { ok: false, detail: `Model ${this.model} not found for this key.` };
      return { ok: false, detail: `Anthropic API check failed: ${(err as Error).message}` };
    }
  }
}
