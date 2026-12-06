import { z } from "zod";
import type { Provider, Reply, Request } from "./types.ts";
import { keyId } from "./whose.ts";

const responseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number(), completion_tokens: z.number() })
    .partial()
    .optional(),
});

/** Parses the output against the schema asked for, or gives nothing if it doesn't fit. */
export function parseWith(schema: Request["schema"], text: string): unknown {
  if (!schema) return undefined;
  try {
    const checked = schema.safeParse(JSON.parse(text));
    return checked.success ? checked.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Any server that speaks the OpenAI-style chat completions API: most cloud models, and local
 * ones. Not Anthropic's: that goes through its own SDK.
 */
export function openAiProvider(options: { apiKey: string; baseUrl?: string }): Provider {
  return {
    whose: (spec) => ({
      keyId: keyId(options.apiKey),
      endpoint: (spec.baseUrl ?? options.baseUrl ?? "").replace(/\/+$/, ""),
    }),
    async complete(request: Request): Promise<Reply> {
      const { spec } = request;
      // The study names its server. A default here is for tests.
      const base = (spec.baseUrl ?? options.baseUrl ?? "").replace(/\/+$/, "");
      if (!base) throw new Error("An OpenAI-style model needs the address of its server.");
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        signal: request.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          model: spec.model,
          max_tokens: spec.maxTokens,
          messages: [
            { role: "system", content: request.system },
            ...request.messages.map((turn) => ({ role: turn.role, content: turn.text })),
          ],
          ...(request.schema
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: {
                    name: "output",
                    strict: true,
                    schema: z.toJSONSchema(request.schema),
                  },
                },
              }
            : {}),
        }),
      });
      if (!response.ok) throw new Error(`The model server answered ${response.status}.`);
      const body = responseSchema.parse(await response.json());
      const [choice] = body.choices;
      const text = choice?.message.content ?? "";
      const parsed = parseWith(request.schema, text);
      return {
        text,
        ...(parsed !== undefined ? { parsed } : {}),
        model: body.model ?? spec.model,
        usage: {
          inputTokens: body.usage?.prompt_tokens ?? 0,
          outputTokens: body.usage?.completion_tokens ?? 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        stop:
          choice?.finish_reason === "content_filter"
            ? "refusal"
            : (choice?.finish_reason ?? "unknown"),
      };
    },
  };
}
