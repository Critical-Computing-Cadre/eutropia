import { runStudyCommand } from "./study.ts";

const [group, ...rest] = process.argv.slice(2);

if (group === "study") {
  process.exitCode = await runStudyCommand(rest);
} else {
  console.error("Usage: pnpm study <validate|import|dev-world> ...");
  process.exitCode = 1;
}
