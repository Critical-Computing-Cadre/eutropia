import { type Database, modelCalls, recordEvent } from "@eutropia/db";
import { eq, sql } from "drizzle-orm";
import { costUsd } from "./prices.ts";
import { MalformedOutput, type ModelSpec, type Provider, type Turn } from "./types.ts";

export type Purpose = "suggest" | "agent" | "spell";
export type CallStatus = "ok" | "late" | "failed" | "refused" | "over-budget";

/** The providers this server can use. One left out can't be called. */
export interface Providers {
  anthropic?: Provider | undefined;
  openai?: Provider | undefined;
}

export interface CallRequest {
  purpose: Purpose;
  studyId: string;
  launchId?: string | null | undefined;
  worldId?: string | null | undefined;
  seatId?: string | null | undefined;
  /** What the study may spend on models, in dollars, across its launches. */
  limitUsd: number;
  spec: ModelSpec;
  system: string;
  messages: Turn[];
  schema?: import("zod").ZodType | undefined;
  /** The longest the caller will wait. After this the call is abandoned, as `late`. */
  budgetMs: number;
}

export type CallResult =
  | { status: "ok"; callId: string; text: string; parsed?: unknown }
  | { status: Exclude<CallStatus, "ok">; callId: string };

/** What a study has spent on models so far, across its launches. */
export async function spentUsd(db: Database, studyId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string | null>`sum(${modelCalls.costUsd})` })
    .from(modelCalls)
    .where(eq(modelCalls.studyId, studyId));
  return Number(row?.total ?? 0);
}

/**
 * Calls a model, inside a budget, if the study can still afford it, and records the call
 * whatever happens. What went in and came out goes to `model_calls`; the event log says only
 * that a call happened. It never throws for anything the model does.
 */
export async function callModel(
  db: Database,
  providers: Providers,
  request: CallRequest,
): Promise<CallResult> {
  const { spec } = request;
  const base = {
    purpose: request.purpose,
    studyId: request.studyId,
    launchId: request.launchId ?? null,
    worldId: request.worldId ?? null,
    seatId: request.seatId ?? null,
    provider: spec.provider,
    modelAsked: spec.model,
    settings: { effort: spec.effort ?? null, maxTokens: spec.maxTokens },
    input: { system: request.system, messages: request.messages },
  };

  // Which key and address the call used, once there's a provider to make it.
  let called: { keyId: string; endpoint: string } | Record<string, never> = {};
  const save = async (
    status: CallStatus,
    ms: number,
    more: Partial<typeof modelCalls.$inferInsert> = {},
  ): Promise<string> => {
    const [row] = await db
      .insert(modelCalls)
      .values({ ...base, ...called, status, ms, ...more })
      .returning({ id: modelCalls.id });
    if (!row) throw new Error("The model call wasn't recorded.");
    await recordEvent(db, {
      type: "model.called",
      payload: { callId: row.id, purpose: request.purpose, status, ms },
      worldId: request.worldId ?? null,
      seatId: request.seatId ?? null,
    });
    return row.id;
  };

  if ((await spentUsd(db, request.studyId)) >= request.limitUsd) {
    return { status: "over-budget", callId: await save("over-budget", 0, { reason: "limit" }) };
  }
  const provider = providers[spec.provider];
  if (!provider) {
    return {
      status: "failed",
      callId: await save("failed", 0, { reason: `no ${spec.provider} provider` }),
    };
  }
  called = provider.whose?.(spec) ?? {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.budgetMs);
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const reply = await provider.complete({
      spec,
      system: request.system,
      messages: request.messages,
      schema: request.schema,
      signal: controller.signal,
    });
    const ms = elapsed();
    const spent = {
      modelAnswered: reply.model,
      inputTokens: reply.usage.inputTokens,
      outputTokens: reply.usage.outputTokens,
      cacheReadTokens: reply.usage.cacheReadTokens,
      cacheWriteTokens: reply.usage.cacheWriteTokens,
      costUsd: costUsd(reply.model, reply.usage)?.toFixed(6) ?? null,
      output: { text: reply.text, stop: reply.stop },
    };
    if (reply.stop === "refusal") {
      return { status: "refused", callId: await save("refused", ms, spent) };
    }
    if (request.schema && reply.parsed === undefined) {
      return {
        status: "failed",
        callId: await save("failed", ms, { ...spent, reason: "malformed" }),
      };
    }
    const callId = await save("ok", ms, spent);
    return {
      status: "ok",
      callId,
      text: reply.text,
      ...(reply.parsed !== undefined ? { parsed: reply.parsed } : {}),
    };
  } catch (error) {
    const ms = elapsed();
    if (controller.signal.aborted) {
      return { status: "late", callId: await save("late", ms, { reason: "budget" }) };
    }
    if (error instanceof MalformedOutput) {
      return { status: "failed", callId: await save("failed", ms, { reason: "malformed" }) };
    }
    // The kind of error only: its message can carry what was sent.
    const reason = error instanceof Error ? error.constructor.name : "error";
    return { status: "failed", callId: await save("failed", ms, { reason }) };
  } finally {
    clearTimeout(timer);
  }
}
