import { randomUUID } from "node:crypto";
import { createDb, media, participants, seats } from "@eutropia/db";
import { anthropicProvider, openAiProvider, type Providers } from "@eutropia/models";
import type { ProlificClient } from "@eutropia/recruit";
import { serve, upgradeWebSocket, type WebSocketServerLike } from "@hono/node-server";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import postgres from "postgres";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { adminRoutes } from "./admin/routes.ts";
import { AGENT_TIMING, type AgentTiming, askForReplies, replyAsAgent } from "./agents/partner.ts";
import { oweBonuses } from "./bonuses/ledger.ts";
import { clearTokenRefusal, payBonuses } from "./bonuses/pay.ts";
import { prolificFromEnv } from "./bonuses/prolific-env.ts";
import { endAbsences, freshGrace } from "./dropouts.ts";
import { enter, enterStudy } from "./enter.ts";
import { endDue } from "./flow/activity.ts";
import { Hub, LIVE_NEWS, liveNewsSchema, seatNewsSchema } from "./hub.ts";
import { finishJob, takeJobs } from "./jobs.ts";
import { sweepLobbies } from "./lobby.ts";
import { checkSpelling } from "./mediators/spell.ts";
import { askForSuggestions, makeSuggestions } from "./mediators/suggestions.ts";
import { releaseDue, SEAT_NEWS } from "./messages/release.ts";
import { describeError } from "./report.ts";
import { playLines } from "./scripts.ts";
import { createSockets } from "./socket.ts";
import { closeWindows } from "./windows.ts";
import { withdrawSweep } from "./withdraw.ts";

export interface ServerOptions {
  port: number;
  databaseUrl: string;
  /** How often this copy looks for held deliveries another copy left behind. */
  sweepMs?: number;
  /** How long a connection may say nothing before it's treated as gone. For tests. */
  silentAfterMs?: number;
  /** How often this copy says its connections are alive, and clears out dead ones. For tests. */
  refreshMs?: number;
  /** Whether a researcher's cookie is only sent over https. On unless this is development. */
  secureCookies?: boolean;
  /** How many tries one address gets at signing in to one account in a minute. */
  loginAttemptsPerMinute?: number;
  /** Where a completion code is handed to Prolific. Its real address, unless a test says. */
  prolificCompleteUrl?: string;
  /** The model providers. By default, Anthropic's with the environment's key, if it has one. */
  models?: Providers;
  /**
   * Who pays bonuses through Prolific. By default, the one the environment asks for (see
   * `prolificFromEnv`), or null (no payments). Tests give a stand-in.
   */
  prolific?: ProlificClient | null;
  /** Whether every request comes through CloudFront. On staging. */
  behindCloudFront?: boolean;
  /** How an AI paces itself. Shorter in tests. */
  agentTiming?: AgentTiming;
  /** Told how long each release pass took, spell-checks settled late included. For the load tool. */
  onRelease?: (ms: number) => void;
  /**
   * For `study simulate`: the simulated launch whose model work this copy does, and none other's,
   * since it answers with a stand-in (ADR 35).
   */
  onlyLaunch?: string;
}

/** How often this copy checks that no connection has fallen behind its seat. */
const CATCH_UP_MS = 2000;
/** How often this copy says its connections are still alive. */
const REFRESH_MS = 10_000;

/** Either a seat's own link, for testing, or a study's code with the session the browser kept. */
const enterSchema = z.union([
  z.strictObject({ link: z.string().min(1).max(500) }),
  z.strictObject({
    study: z.string().min(1).max(100),
    session: z.string().min(1).max(500).optional(),
    /** What Prolific put in the link. Whether the id is one is decided when it's used. */
    prolific: z
      .strictObject({
        pid: z.string().max(500),
        study: z.string().max(200).optional(),
        session: z.string().max(200).optional(),
      })
      .optional(),
    /** What a panel put in the link (ADR 40). */
    link: z.strictObject({ id: z.string().max(500) }).optional(),
  }),
]);

/** Starts one copy of the server. Several can run against one database. */
export async function startServer(
  options: ServerOptions,
): Promise<{ port: number; close(): Promise<void> }> {
  const database = createDb(options.databaseUrl);
  const { db } = database;
  // Listening needs a connection of its own, held open.
  const listening = postgres(options.databaseUrl, { max: 1, onnotice: () => {} });
  const hub = new Hub();
  let closed = false;

  // One release at a time on this copy. A request that arrives while one is running means
  // "look once more when you're done", however many such requests there were.
  let releasing = false;
  let again = false;
  async function release(): Promise<void> {
    if (closed) return;
    if (releasing) {
      again = true;
      return;
    }
    releasing = true;
    try {
      do {
        again = false;
        const started = performance.now();
        await releaseDue(db, async (tx, released) => {
          await askForSuggestions(tx, released);
          await askForReplies(tx, released, timing);
        });
        options.onRelease?.(performance.now() - started);
      } while (again && !closed);
    } catch (error) {
      if (!closed) console.error(`Releasing held deliveries failed: ${describeError(error)}`);
    } finally {
      releasing = false;
    }
    // A release may have asked for suggestions. They start now, not at the next beat.
    void runJobs();
  }

  // Any copy can end any activity: the end time is in the database, and the first copy to see
  // it's due does it. Looked for on the same beat as held deliveries.
  let ending = false;
  async function endActivities(): Promise<void> {
    if (closed || ending) return;
    ending = true;
    try {
      await endDue(db);
      try {
        await sweepLobbies(db);
      } catch (error) {
        if (!closed) console.error(`Looking at the lobbies failed: ${describeError(error)}`);
      }
      try {
        await endAbsences(db);
      } catch (error) {
        if (!closed)
          console.error(`Looking for people who went away failed: ${describeError(error)}`);
      }
      try {
        await oweBonuses(db);
      } catch (error) {
        if (!closed) console.error(`Working out bonuses owed failed: ${describeError(error)}`);
      }
      try {
        // After the ledger, since a withdrawal waits for the bonuses its words decide.
        await withdrawSweep(db);
      } catch (error) {
        if (!closed) console.error(`Withdrawing what people wrote failed: ${describeError(error)}`);
      }
      // Not awaited: a slow answer from Prolific mustn't hold up ending activities.
      payOwed();
    } catch (error) {
      if (!closed) console.error(`Ending an activity failed: ${describeError(error)}`);
    } finally {
      ending = false;
    }
  }

  // One run of the payer at a time on this copy. Other copies may run theirs at the same time;
  // the payer is safe for that (see bonuses/pay.ts).
  let paying: Promise<void> | null = null;
  function payOwed(): void {
    if (closed || paying || !prolific) return;
    // Asked between worlds and payments, so closing waits for one call at most.
    paying = payBonuses(db, prolific, () => closed)
      .then(() => {})
      .catch((error: unknown) => {
        if (!closed) console.error(`Paying bonuses failed: ${describeError(error)}`);
      })
      .finally(() => {
        paying = null;
      });
  }

  /** Deliveries due within the same few milliseconds share one timer. */
  const TIMER_STEP_MS = 5;
  const timers = new Map<number, NodeJS.Timeout>();
  function releaseAt(due: Date): void {
    // A moment late, so the database agrees it's due. The regular look catches anything missed.
    const at = Math.ceil((due.getTime() + 2) / TIMER_STEP_MS) * TIMER_STEP_MS;
    if (timers.has(at)) return;
    const timer = setTimeout(
      () => {
        timers.delete(at);
        void release();
      },
      Math.max(0, at - Date.now()),
    );
    timers.set(at, timer);
  }

  const copyId = randomUUID();
  const providers: Providers = options.models ?? defaultProviders();
  const prolific = options.prolific === undefined ? defaultProlific() : options.prolific;
  const timing = options.agentTiming ?? AGENT_TIMING;

  // Work for models: each job is taken by one copy, and runs on its own. A slow one (an AI
  // thinking for half a minute, then typing) never holds up the rest: each beat takes whatever
  // is due, up to a limit of jobs running at once on this copy.
  const MAX_JOBS = 50;
  let running = 0;
  let taking = false;
  async function runJobs(): Promise<void> {
    if (closed || taking || running >= MAX_JOBS) return;
    taking = true;
    let jobs: Awaited<ReturnType<typeof takeJobs>> = [];
    try {
      jobs = await takeJobs(db, copyId, MAX_JOBS - running, options.onlyLaunch ?? null);
    } catch (error) {
      if (!closed) console.error(`Taking model jobs failed: ${describeError(error)}`);
    } finally {
      taking = false;
    }
    for (const job of jobs) {
      running += 1;
      void (async () => {
        try {
          if (job.kind === "suggest") await makeSuggestions(db, providers, job);
          if (job.kind === "spell") {
            // A corrected copy is due soon: be sure a release comes then. The sweep would get
            // to it within a beat anyway.
            await checkSpelling(db, providers, job, (dueAt) => {
              for (const due of dueAt) releaseAt(due);
            });
          }
          if (job.kind === "agent-reply") {
            await replyAsAgent(db, providers, job, timing, (dueAt) => {
              void release();
              for (const due of dueAt) releaseAt(due);
            });
          }
        } catch (error) {
          if (!closed) console.error(`A model job failed: ${describeError(error)}`);
        } finally {
          running -= 1;
          await finishJob(db, job.id).catch(() => {});
        }
      })();
    }
  }

  const sockets = createSockets({
    db,
    hub,
    copyId,
    release,
    releaseAt,
    isClosed: () => closed,
    ...(options.silentAfterMs === undefined ? {} : { silentAfterMs: options.silentAfterMs }),
    completeUrl: options.prolificCompleteUrl,
  });

  // The news says only which seat has something. Whoever holds that seat reads the rest.
  const seatListener = await listening.listen(SEAT_NEWS, (payload) => {
    const news = seatNewsSchema.safeParse(JSON.parse(payload));
    if (!news.success) return;
    for (const connection of hub.ofSeat(news.data.seatId)) sockets.pump(connection);
  });
  const liveListener = await listening.listen(LIVE_NEWS, (payload) => {
    const news = liveNewsSchema.safeParse(JSON.parse(payload));
    if (news.success) sockets.onLiveNews(news.data);
  });

  /**
   * In case an announcement was missed: is any connection behind its seat's newest number, or
   * behind its person's place, or still without a seat its person has been given?
   */
  async function catchUp(): Promise<void> {
    if (closed) return;
    const alone = hub.unseated();
    if (alone.length > 0) {
      try {
        const people = await db
          .select({
            id: participants.id,
            seatId: participants.seatId,
            flowVersion: participants.flowVersion,
          })
          .from(participants)
          .where(
            inArray(
              participants.id,
              alone.map((connection) => connection.participantId),
            ),
          );
        for (const connection of alone) {
          const person = people.find((candidate) => candidate.id === connection.participantId);
          if (person && (person.seatId || connection.sentFlow < person.flowVersion)) {
            sockets.catchUpPerson(connection);
          }
        }
      } catch (error) {
        if (!closed) console.error(`Checking for missed places failed: ${describeError(error)}`);
      }
    }
    const ids = hub.seatIds();
    if (ids.length === 0) return;
    try {
      const newest = await db
        .select({ id: seats.id, lastSeq: seats.lastSeq, flowVersion: seats.flowVersion })
        .from(seats)
        .where(inArray(seats.id, ids));
      for (const seat of newest) {
        for (const connection of hub.ofSeat(seat.id)) {
          if (connection.sentSeq < seat.lastSeq) sockets.pump(connection);
          if (connection.sentFlow < seat.flowVersion) sockets.pushFlow(connection);
        }
      }
    } catch (error) {
      if (!closed) console.error(`Checking for missed items failed: ${describeError(error)}`);
    }
  }

  // A simulation's copy leaves both of these to the real copies: it pays nobody, and resetting
  // everyone's grace would give real people who are away more time (ADR 35).
  if (options.onlyLaunch === undefined) {
    // Before anything looks for people who have been away too long.
    await freshGrace(db);
    // The token is read from the environment as a copy starts, so starting is how a refused
    // token gets replaced. Forget the refusal: if it's still wrong, the next call says so again.
    await clearTokenRefusal(db);
  }

  // Scripted members' lines: any copy posts whichever are due (scripts.ts).
  let playing = false;
  async function play(): Promise<void> {
    if (closed || playing) return;
    playing = true;
    try {
      // Windows first, so a line due as its window closes comes after it.
      await closeWindows(db);
      await playLines(db, copyId, (dueAt) => {
        void release();
        for (const due of dueAt) releaseAt(due);
      });
    } catch (error) {
      if (!closed) console.error(`Posting scripted lines failed: ${describeError(error)}`);
    } finally {
      playing = false;
    }
  }

  const intervals = [
    setInterval(() => {
      void release();
      void endActivities();
      void runJobs();
      void play();
    }, options.sweepMs ?? 200),
    setInterval(() => void catchUp(), CATCH_UP_MS),
    setInterval(() => {
      sockets.refresh().catch((error) => {
        if (!closed) console.error(`Refreshing connections failed: ${describeError(error)}`);
      });
    }, options.refreshMs ?? REFRESH_MS),
  ];

  const app = new Hono();
  // Whatever goes wrong in a request, only the kind of error is logged. A database error's own
  // message holds the values of the query that failed: a participant's id, or what they typed.
  app.onError((error, c) => {
    console.error(`A request failed: ${describeError(error)}`);
    return c.json({ error: "failed" }, 500);
  });
  // The participant app is served from somewhere else, so any origin may call. This doesn't let
  // another site use a researcher's cookie: a browser only sends cookies across origins when the
  // server names that origin and allows credentials, and this allows neither.
  app.use(cors());
  app.get("/health", (c) => c.json({ ok: true }));
  app.route(
    "/admin",
    adminRoutes(db, {
      secureCookies: options.secureCookies ?? process.env.NODE_ENV !== "development",
      loginAttemptsPerMinute: options.loginAttemptsPerMinute ?? 10,
      behindCloudFront: options.behindCloudFront ?? false,
    }),
  );
  app.post("/enter", async (c) => {
    const body = enterSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "bad-request" }, 400);
    // A seat's own link is a string. A study's link can carry a panel's `link: { id }` instead.
    if (!("study" in body.data)) {
      const entered = await enter(db, body.data.link);
      if (!entered) return c.json({ error: "unknown-link" }, 404);
      return c.json(entered);
    }
    const entered = await enterStudy(db, body.data.study, {
      session: body.data.session,
      prolific: body.data.prolific,
      link: body.data.link,
    });
    if (!entered) return c.json({ error: "unknown-study" }, 404);
    // With the source, so the app can say where to open the study from, or go back to. One
    // answer whatever the reason someone's turned away: the reason is in the event log.
    if (typeof entered === "object" && "refused" in entered) {
      const status = entered.refused === "no-id" ? 400 : 403;
      return c.json({ error: entered.refused, source: entered.source }, status);
    }
    // Gone, not missing: the study was here, and has stopped taking people.
    if (entered === "closed") return c.json({ error: "closed" }, 410);
    return c.json(entered);
  });
  // A study's images (ADR 33), by version and key. They're the study's own material, not anyone's
  // data, and the version's id is a random uuid, so a link to one needs no session: an image tag
  // can't send one. A version's images never change, so they're kept as long as a browser likes.
  app.get("/media/:versionId/:key", async (c) => {
    const { versionId, key } = c.req.param();
    if (!/^[0-9a-f-]{36}$/.test(versionId)) return c.json({ error: "not-found" }, 404);
    const [image] = await db
      .select({ type: media.type, data: media.data })
      .from(media)
      .where(and(eq(media.versionId, versionId), eq(media.key, key)));
    if (!image) return c.json({ error: "not-found" }, 404);
    return c.body(Buffer.from(image.data), 200, {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
  });
  app.get(
    "/ws",
    upgradeWebSocket(() => sockets.handlers()),
  );

  const socketServer = new WebSocketServer({ noServer: true });
  const { server, port } = await new Promise<{ server: ReturnType<typeof serve>; port: number }>(
    (resolve) => {
      const started = serve(
        // The cast is for a mismatch between the two libraries' types under our strict settings
        // (`noServer` is optional in ws and required in Hono's). The value is the documented one.
        {
          fetch: app.fetch,
          port: options.port,
          websocket: { server: socketServer as unknown as WebSocketServerLike },
        },
        (info) => resolve({ server: started, port: info.port }),
      );
    },
  );

  return {
    port,
    async close() {
      // Everyone here is told to the others as gone, while the database is still open.
      await sockets.dropAll();
      closed = true;
      for (const interval of intervals) clearInterval(interval);
      // A payment being paid is recorded before the database closes, so it isn't left `paying`.
      await paying;
      for (const timer of timers.values()) clearTimeout(timer);
      for (const client of socketServer.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await seatListener.unlisten();
      await liveListener.unlisten();
      await listening.end({ timeout: 2 });
      await database.close();
    },
  };
}

/** The Prolific client the environment asks for. Logs whether payments are on, never the token. */
function defaultProlific(): ProlificClient | null {
  const { client, says } = prolificFromEnv(process.env);
  console.log(says);
  return client;
}

/** Anthropic's models with the environment's key, if there is one; OpenAI-style servers always. */
function defaultProviders(): Providers {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  return {
    ...(anthropicKey ? { anthropic: anthropicProvider({ apiKey: anthropicKey }) } : {}),
    openai: openAiProvider({ apiKey: process.env.OPENAI_API_KEY ?? "" }),
  };
}
