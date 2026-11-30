import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/** What the stand-in says next. */
export interface Scripted {
  text: string;
  input?: number;
  output?: number;
  /** Why it stopped. `refusal` makes it decline. */
  stop?: string;
  /** Answer as if this model had taken over. */
  answeredBy?: string;
  delayMs?: number;
  /** Answer with this HTTP status, as a failure. */
  status?: number;
}

export interface StandIn {
  url: string;
  /** Every request it was sent, in order. */
  requests: { path: string; headers: Record<string, string>; body: Record<string, unknown> }[];
  /** Queues an answer. With none queued, it answers with `fallback`. */
  next(answer: Scripted): void;
  /** What it answers when nothing is queued. A function sees each request. */
  fallback: Scripted | ((body: Record<string, unknown>) => Scripted);
  close(): Promise<void>;
}

function read(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    request.on("data", (chunk) => {
      text += String(chunk);
    });
    request.on("end", () => resolve(text));
  });
}

/**
 * A stand-in for a model server. It speaks Anthropic's Messages API and the OpenAI-style chat
 * completions API, closely enough that the real Anthropic SDK can be pointed at it. Its answers
 * are scripted: it understands nothing. Every test uses it, so no test spends money.
 */
export async function standInServer(): Promise<StandIn> {
  const queue: Scripted[] = [];
  const standIn: StandIn = {
    url: "",
    requests: [],
    next(answer) {
      queue.push(answer);
    },
    fallback: { text: "" },
    close: async () => {},
  };

  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://stand-in").pathname;
    const body = JSON.parse((await read(request)) || "{}") as Record<string, unknown>;
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [key, String(value)]),
    );
    standIn.requests.push({ path, headers, body });
    const answer =
      queue.shift() ??
      (typeof standIn.fallback === "function" ? standIn.fallback(body) : standIn.fallback);
    if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    if (response.destroyed) return;
    const send = (status: number, json: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (answer.status) {
      send(answer.status, {
        type: "error",
        error: { type: "api_error", message: "A scripted failure." },
      });
      return;
    }
    const model = answer.answeredBy ?? String(body.model ?? "unknown");
    if (path === "/v1/messages") {
      send(200, {
        id: `msg_${standIn.requests.length}`,
        type: "message",
        role: "assistant",
        model,
        content: answer.stop === "refusal" ? [] : [{ type: "text", text: answer.text }],
        stop_reason: answer.stop ?? "end_turn",
        stop_sequence: null,
        stop_details: null,
        usage: {
          input_tokens: answer.input ?? 10,
          output_tokens: answer.output ?? 10,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      });
      return;
    }
    if (path === "/v1/chat/completions") {
      send(200, {
        model,
        choices: [
          {
            message: { role: "assistant", content: answer.text },
            finish_reason: answer.stop === "refusal" ? "content_filter" : "stop",
          },
        ],
        usage: { prompt_tokens: answer.input ?? 10, completion_tokens: answer.output ?? 10 },
      });
      return;
    }
    send(404, { error: "not here" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  standIn.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  standIn.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return standIn;
}
