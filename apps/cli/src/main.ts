import { runAdminCommand } from "./admin.ts";
import { runStudyCommand } from "./study.ts";

const [group, ...rest] = process.argv.slice(2);

if (group === "study") {
  process.exitCode = await runStudyCommand(rest);
} else if (group === "admin") {
  process.exitCode = await runAdminCommand(rest);
} else {
  console.error("Usage: pnpm study <command> ...   or   pnpm admin <command> ...");
  process.exitCode = 1;
}
