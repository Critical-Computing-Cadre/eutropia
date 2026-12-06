import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { MalformedOutput, type Provider, type Reply, type Request, type Usage } from "./types.ts";
import { keyId } from "./whose.ts";

/**
 * Models whose declined requests Anthropic can re-run on another model, inside the same call.
 * Haiku has no such fallback.
 */
const CAN_FALL_BACK = new Set(["claude-sonnet-5-5", "claude-opus-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function usageOf(usage: Anthropic.Usage | Anthropic.Beta.BetaUsage): Usage {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

function textOf(content: { type: string; text?: string }[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

/**
 * Runs a structured-output request. The SDK throws its own base error, not an API error, when
 * the output doesn't fit the schema: that one case becomes `MalformedOutput`.
 */
async function parsed<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
      throw new MalformedOutput("The output didn't fit the schema.");
    }
    throw error;
  }
}

/** Anthropic's models, through its own SDK. Nothing here retries: the caller has a budget. */
/** Anthropic's own address, when no other is given. */
const ANTHROPIC_API = "https://api.anthropic.com";

export function anthropicProvider(options: { apiKey: string; baseUrl?: string }): Provider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
  });

  const whose = { keyId: keyId(options.apiKey), endpoint: options.baseUrl ?? ANTHROPIC_API };
  return {
    whose: () => whose,
    async complete(request: Request): Promise<Reply> {
      const { spec } = request;
      const messages = request.messages.map((turn) => ({ role: turn.role, content: turn.text }));
      const settings = { signal: request.signal, maxRetries: 0 };
      const effort = spec.effort ? { effort: spec.effort } : {};
      const thinking = spec.thinking === false ? { thinking: { type: "disabled" as const } } : {};

      const { schema } = request;
      if (schema) {
        const response = await parsed(() =>
          client.messages.parse(
            {
              model: spec.model,
              max_tokens: spec.maxTokens,
              system: request.system,
              messages,
              ...thinking,
              output_config: { ...effort, format: zodOutputFormat(schema) },
            },
            settings,
          ),
        );
        return {
          text: textOf(response.content),
          ...(response.parsed_output != null ? { parsed: response.parsed_output } : {}),
          model: response.model,
          usage: usageOf(response.usage),
          stop: response.stop_reason ?? "unknown",
        };
      }

      if (CAN_FALL_BACK.has(spec.model)) {
        const response = await client.beta.messages.create(
          {
            model: spec.model,
            max_tokens: spec.maxTokens,
            system: request.system,
            messages,
            ...(spec.effort ? { output_config: effort } : {}),
            betas: [FALLBACK_BETA],
            fallbacks: "default",
          },
          settings,
        );
        return {
          text: textOf(response.content),
          model: response.model,
          usage: usageOf(response.usage),
          stop: response.stop_reason ?? "unknown",
        };
      }

      const response = await client.messages.create(
        {
          model: spec.model,
          max_tokens: spec.maxTokens,
          system: request.system,
          messages,
          ...thinking,
          ...(spec.effort ? { output_config: effort } : {}),
        },
        settings,
      );
      return {
        text: textOf(response.content),
        model: response.model,
        usage: usageOf(response.usage),
        stop: response.stop_reason ?? "unknown",
      };
    },
  };
}
