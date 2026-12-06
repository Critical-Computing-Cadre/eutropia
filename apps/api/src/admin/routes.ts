// Started from Truman 3 (apps/api/src/admin/routes.ts). Copyright (c) 2026 Dominic DiFranzo, MIT
// license.
import { findResearcherByEmail, hashPassword, verifyPassword } from "@eutropia/accounts";
import {
  askToWithdraw,
  type Database,
  hashToken,
  NotWithdrawable,
  participants,
  pausePayments,
  researcherSessions,
  resumePayments,
  teamMemberships,
  teams,
} from "@eutropia/db";
import { type ExportPiece, streamExport } from "@eutropia/study-export";
import { getConnInfo } from "@hono/node-server/conninfo";
import { asc, eq } from "drizzle-orm";
import { Zip, ZipDeflate } from "fflate";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { createRateLimiter } from "../rate-limit.ts";
import {
  launchAccess,
  launchesFor,
  mayExport,
  mayPausePayments,
  monitor,
  UUID,
} from "./monitor.ts";
import { createResearcherSession, RESEARCHER_COOKIE, researcherFromRequest } from "./session.ts";

export interface AdminOptions {
  /** Whether the cookie is only ever sent over https. Off only in development. */
  secureCookies: boolean;
  /** How many tries one address gets at one email in a minute. */
  loginAttemptsPerMinute: number;
  /** Whether every request comes through CloudFront, which says who the visitor is. */
  behindCloudFront?: boolean | undefined;
}

/**
 * Who is asking. Behind CloudFront, every connection is CloudFront's, so it's the address
 * CloudFront saw, from the header it sets itself and overwrites if a visitor sends one. A
 * forwarded-for header is never read: anyone can write one. Without CloudFront, the connection's.
 */
export function visitorAddress(c: Context, behindCloudFront: boolean): string {
  if (behindCloudFront) {
    const viewer = c.req.header("cloudfront-viewer-address");
    // "address:port", where an IPv6 address has colons of its own.
    if (viewer) return viewer.slice(0, viewer.lastIndexOf(":")) || viewer;
  }
  return getConnInfo(c).remote.address ?? "unknown";
}

/** One address gets this many times the limit across all emails, for a lab behind one address. */
const LOGINS_PER_ADDRESS_MULTIPLE = 6;

const loginSchema = z.object({
  email: z.string().min(1).max(320),
  // Long enough for any real password, short enough that hashing a made-up one costs little.
  password: z.string().min(1).max(1000),
});

/**
 * Checked when there's no such account, so a wrong email takes as long to refuse as a wrong
 * password, and the time taken doesn't say which emails have accounts.
 */
const NO_ACCOUNT_HASH = hashPassword("no account has this password");

/** Sign-in, sign-out, and "who am I" for researchers. */
export function adminRoutes(db: Database, options: AdminOptions): Hono {
  const app = new Hono();
  const windowMs = 60_000;
  const allowAttempt = createRateLimiter({ max: options.loginAttemptsPerMinute, windowMs });
  const allowAddress = createRateLimiter({
    max: options.loginAttemptsPerMinute * LOGINS_PER_ADDRESS_MULTIPLE,
    windowMs,
  });

  // Anything that changes something has to say it's JSON. A form on another site can't: a
  // browser lets a cross-site form send only plain text or form data, and asks first for
  // anything else, which this server's CORS answer refuses. Without this, another site could
  // sign a researcher's browser in to an account of its own choosing.
  app.use(async (c, next) => {
    const type = c.req.header("content-type") ?? "";
    if (c.req.method !== "GET" && !/^application\/json\b/i.test(type)) {
      return c.json({ error: "Send this as application/json." }, 415);
    }
    await next();
  });

  app.post("/login", async (c) => {
    const body = loginSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "bad-request" }, 400);
    const { email, password } = body.data;

    const address = visitorAddress(c, options.behindCloudFront ?? false);
    // The address first. One that's over its limit stops here, so the emails it makes up are
    // never counted, and can't fill the limiter and shut out everyone else.
    if (!allowAddress(address) || !allowAttempt(`${address}:${email.trim().toLowerCase()}`)) {
      return c.json({ error: "Too many attempts. Please wait a minute and try again." }, 429);
    }

    const [researcher] = await findResearcherByEmail(db, email);
    const matches = await verifyPassword(
      password,
      researcher?.passwordHash ?? (await NO_ACCOUNT_HASH),
    );
    if (!researcher || !matches) {
      return c.json({ error: "That email or password isn't right." }, 401);
    }

    const session = await createResearcherSession(db, researcher.id);
    setCookie(c, RESEARCHER_COOKIE, session.token, {
      httpOnly: true,
      sameSite: "Lax",
      secure: options.secureCookies,
      path: "/",
      expires: session.expiresAt,
    });
    return c.json({ ok: true });
  });

  app.post("/logout", async (c) => {
    const token = getCookie(c, RESEARCHER_COOKIE);
    if (token) {
      await db.delete(researcherSessions).where(eq(researcherSessions.tokenHash, hashToken(token)));
    }
    deleteCookie(c, RESEARCHER_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/me", async (c) => {
    const researcher = await researcherFromRequest(c, db);
    if (!researcher) return c.json({ error: "Please sign in." }, 401);
    const memberOf = await db
      .select({ id: teams.id, name: teams.name, slug: teams.slug, role: teamMemberships.role })
      .from(teamMemberships)
      .innerJoin(teams, eq(teams.id, teamMemberships.teamId))
      .where(eq(teamMemberships.researcherId, researcher.id))
      .orderBy(asc(teams.name));
    return c.json({
      name: researcher.name,
      email: researcher.email,
      operator: researcher.operator,
      teams: memberOf,
    });
  });

  app.get("/launches", async (c) => {
    const researcher = await researcherFromRequest(c, db);
    if (!researcher) return c.json({ error: "Please sign in." }, 401);
    return c.json({ launches: await launchesFor(db, researcher.id) });
  });

  app.get("/launches/:id/monitor", async (c) => {
    const researcher = await researcherFromRequest(c, db);
    if (!researcher) return c.json({ error: "Please sign in." }, 401);
    const found = await launchAccess(db, researcher.id, c.req.param("id"));
    if (!found) return c.json({ error: "There's no such launch." }, 404);
    return c.json({ ...(await monitor(db, found.launch, found.study)), role: found.role });
  });

  app.get("/launches/:id/export", async (c) => {
    const researcher = await researcherFromRequest(c, db);
    if (!researcher) return c.json({ error: "Please sign in." }, 401);
    const found = await launchAccess(db, researcher.id, c.req.param("id"));
    if (!found) return c.json({ error: "There's no such launch." }, 404);
    // It holds what people wrote. A viewer watches; only an owner or editor takes it away.
    if (!mayExport(found.role)) {
      return c.json({ error: "Only an owner or editor of the team can download this." }, 403);
    }
    const pieces = streamExport(db, found.launch.studyId, {
      launchId: found.launch.id,
      by: researcher.email,
    });
    const { number } = (await monitor(db, found.launch, found.study)).launch;
    const day = new Date().toISOString().slice(0, 10);
    return c.body(zipStream(pieces), 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${found.study}-launch-${number}-${day}.zip"`,
      "cache-control": "no-store",
    });
  });

  // The switch that stops the platform paying a launch's bonuses, and starts it again (ADR 31).
  // A repeat changes nothing and says so. JSON only, like every change here.
  for (const action of ["pause", "resume"] as const) {
    app.post(`/launches/:id/payments/${action}`, async (c) => {
      const researcher = await researcherFromRequest(c, db);
      if (!researcher) return c.json({ error: "Please sign in." }, 401);
      const found = await launchAccess(db, researcher.id, c.req.param("id"));
      if (!found) return c.json({ error: "There's no such launch." }, 404);
      if (!mayPausePayments(found.role)) {
        return c.json({ error: "Only an owner or editor of the team can do this." }, 403);
      }
      const status =
        action === "pause"
          ? await pausePayments(db, found.launch.id, researcher.email)
          : await resumePayments(db, found.launch.id, researcher.email);
      return c.json({ status });
    });
  }

  // A researcher withdraws someone at their request, after their session (ADR 34). It holds back
  // and then overwrites what they wrote, so it's for owners and editors, as the export is.
  app.post("/participants/:id/withdraw", async (c) => {
    const researcher = await researcherFromRequest(c, db);
    if (!researcher) return c.json({ error: "Please sign in." }, 401);
    const id = c.req.param("id");
    const [person] = UUID.test(id)
      ? await db
          .select({ launchId: participants.launchId })
          .from(participants)
          .where(eq(participants.id, id))
      : [];
    const found = person?.launchId ? await launchAccess(db, researcher.id, person.launchId) : null;
    if (!found) return c.json({ error: "There's nobody by that id in your studies." }, 404);
    if (!mayExport(found.role)) {
      return c.json({ error: "Only an owner or editor of the team can do this." }, 403);
    }
    try {
      const asked = await askToWithdraw(db, { participantId: id, by: researcher.email });
      return c.json({ status: asked ? "asked" : "already-asked" });
    } catch (error) {
      if (error instanceof NotWithdrawable) return c.json({ error: error.message }, 409);
      throw error;
    }
  });

  return app;
}

/**
 * The export's pieces as a zip, made as it's downloaded. The next piece is read only when the
 * download wants more, so a launch of any size is never held whole, here or in the database's
 * replies. If the export fails partway, the download fails rather than ending short.
 */
function zipStream(pieces: AsyncGenerator<ExportPiece>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let zip: Zip;
  let file: { name: string; entry: ZipDeflate } | null = null;
  let done = false;
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, data, final) => {
        if (error) return controller.error(error);
        if (data.length > 0) {
          sent++;
          controller.enqueue(data);
        }
        if (final) {
          done = true;
          controller.close();
        }
      });
    },
    async pull(controller) {
      // Deflate can take a small piece without giving anything back yet, and the stream only
      // asks again once something has come out. So keep going until something has.
      const before = sent;
      try {
        while (sent === before && !done) {
          const next = await pieces.next();
          if (next.done) {
            file?.entry.push(new Uint8Array(0), true);
            zip.end();
            return;
          }
          const { file: name, text } = next.value;
          if (file?.name !== name) {
            file?.entry.push(new Uint8Array(0), true);
            file = { name, entry: new ZipDeflate(name) };
            zip.add(file.entry);
          }
          file.entry.push(encoder.encode(text));
        }
      } catch (error) {
        if (!done) controller.error(error);
      }
    },
    async cancel() {
      // The download was abandoned: stop reading, which closes the database's cursor.
      await pieces.return(undefined);
    },
  });
}
