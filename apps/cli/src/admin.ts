import {
  addResearcherToTeam,
  makeOperator,
  resetPassword,
  setUpTeam,
  type TeamRole,
} from "@eutropia/accounts";
import { withDatabase } from "./database.ts";

const USAGE = `Usage:
  pnpm admin setup <team name> <team slug> <email> <name>     make a team and its first owner
  pnpm admin add <team slug> <email> <name> <owner|editor|viewer>
                                                              add someone to a team
  pnpm admin reset-password <email>                           give someone a new password
  pnpm admin operator <email>                                 let someone look after the installation`;

const ROLES: readonly string[] = ["owner", "editor", "viewer"];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A password is shown once, here, because only its hash is kept. */
function showPassword(email: string, password: string | null): void {
  if (password) {
    console.log(`Password for ${email}, shown this once: ${password}`);
  } else {
    console.log(`${email} already has an account, and keeps its password.`);
  }
}

/** Runs one `admin` command. Returns the exit code: 0 if it worked, 1 if anything was wrong. */
export async function runAdminCommand(args: string[]): Promise<number> {
  const [command, ...rest] = args;

  if (command === "setup") {
    const [teamName, slug, email, name] = rest;
    if (!teamName || !slug || !email || !name || rest.length > 4) return usage();
    if (!SLUG.test(slug)) {
      console.error(
        "A team's slug is lowercase letters, digits and hyphens, like social-design-lab.",
      );
      return 1;
    }
    return withDatabase(async (db) => {
      try {
        const made = await setUpTeam(db, { teamName, slug, email, name });
        console.log(`Made the team ${teamName} (${slug}), with ${email} as its owner.`);
        showPassword(email, made.password);
        return 0;
      } catch (error) {
        // The one thing that can be wrong with good arguments is a slug that's taken.
        if (error instanceof Error && /teams_slug_unique/.test(String(error.cause ?? error))) {
          console.error(`There's already a team with the slug ${slug}.`);
          return 1;
        }
        throw error;
      }
    });
  }

  if (command === "add") {
    const [teamSlug, email, name, role] = rest;
    if (!teamSlug || !email || !name || !role || rest.length > 4) return usage();
    if (!ROLES.includes(role)) {
      console.error(`A role is one of: ${ROLES.join(", ")}.`);
      return 1;
    }
    return withDatabase(async (db) => {
      const added = await addResearcherToTeam(db, {
        teamSlug,
        email,
        name,
        role: role as TeamRole,
      });
      if (added.status === "no-team") {
        console.error(`There's no team with the slug ${teamSlug}.`);
        return 1;
      }
      console.log(`${email} is now ${role === "viewer" ? "a" : "an"} ${role} of ${teamSlug}.`);
      showPassword(email, added.password);
      return 0;
    });
  }

  if (command === "reset-password" || command === "operator") {
    const [email] = rest;
    if (!email || rest.length > 1) return usage();
    return withDatabase(async (db) => {
      if (command === "operator") {
        if (!(await makeOperator(db, email))) return noAccount(email);
        console.log(`${email} can now look after the installation.`);
        return 0;
      }
      const password = await resetPassword(db, email);
      if (!password) return noAccount(email);
      console.log(`${email} is signed out everywhere.`);
      showPassword(email, password);
      return 0;
    });
  }

  return usage();
}

function usage(): number {
  console.error(USAGE);
  return 1;
}

function noAccount(email: string): number {
  console.error(`There's no account for ${email}.`);
  return 1;
}
