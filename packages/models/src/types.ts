import type { ZodType } from "zod";

/** Which model, with what settings. A study pins these, and every call records them. */
export interface ModelSpec {
  provider: "anthropic" | "openai";
  model: string;
  /** How hard the model thinks. Anthropic only. */
  effort?: "low" | "medium" | "high" | undefined;
  maxTokens: number;
  /**
   * False turns the model's thinking off, for speed. Anthropic accepts that only from some
   * models at some efforts (Claude Haiku 5.5 at `high` or below); the study file checks it.
   */
  thinking?: boolean | undefined;
  /** For an OpenAI-style server: where it is. */
  baseUrl?: string | undefined;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface Turn {
  role: "user" | "assistant";
  text: string;
}

export interface Request {
  spec: ModelSpec;
  system: string;
  messages: Turn[];
  /** When given, the model is asked for JSON in this shape, and `parsed` holds it if it fits. */
  schema?: ZodType | undefined;
  signal: AbortSignal;
}

export interface Reply {
  text: string;
  /** Set only when a schema was asked for and the output fitted it. */
  parsed?: unknown;
  /** The model that answered, which may not be the one asked for if it fell back. */
  model: string;
  usage: Usage;
  /** Why the model stopped: `end_turn`, `max_tokens`, `refusal`, and so on. */
  stop: string;
}

/**
 * The model answered, but not in the shape asked for. Thrown by a provider whose library
 * refuses such output itself; what it cost isn't known then.
 */
export class MalformedOutput extends Error {}

export interface Provider {
  complete(request: Request): Promise<Reply>;
}
