// `pnpm staging …`: build, deploy, run researchers' commands, read logs, take it down.
// Every AWS call is made with the signed-in profile (`aws sso login --profile truman`), from this
// machine. See docs/staging.md.
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { type Outputs, runTaskArgs, streamFor, withBase, withOut } from "../lib/command.ts";

const PROFILE = process.env.AWS_PROFILE ?? "truman";
const REGION = "us-east-1";
const STACK = "eutropia-staging";
const root = path.resolve(import.meta.dirname, "../../..");
const infra = path.resolve(import.meta.dirname, "..");

function aws(args: string[]): string {
  return execFileSync(
    "aws",
    [...args, "--profile", PROFILE, "--region", REGION, "--output", "json"],
    {
      encoding: "utf8",
    },
  );
}

/** Runs something with its output shown as it happens. Stops here if it fails. */
function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const done = spawnSync(command, args, { stdio: "inherit", ...options });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

function outputs(): Outputs {
  const found = JSON.parse(aws(["cloudformation", "describe-stacks", "--stack-name", STACK])) as {
    Stacks: { Outputs: { OutputKey: string; OutputValue: string }[] }[];
  };
  return Object.fromEntries(
    (found.Stacks[0]?.Outputs ?? []).map((output) => [output.OutputKey, output.OutputValue]),
  ) as unknown as Outputs;
}

/** Both apps, built for staging: the participant app talks to the address it was served from. */
function build() {
  run("pnpm", ["--filter", "@eutropia/participant", "export:web"], {
    cwd: root,
    env: { ...process.env, EXPO_PUBLIC_SERVER_URL: "same-origin" },
  });
  run("pnpm", ["--filter", "@eutropia/admin", "build"], { cwd: root });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a researcher's command in a one-off container, waits, and prints what it said. */
async function command(given: string[]) {
  const where = outputs();
  const started = JSON.parse(aws(runTaskArgs(where, withOut(withBase(given, where))))) as {
    tasks: { taskArn: string }[];
    failures: unknown[];
  };
  const task = started.tasks[0]?.taskArn;
  if (!task) throw new Error(`The command didn't start: ${JSON.stringify(started.failures)}`);
  console.error(`Running \`${given.join(" ")}\` on staging…`);
  let exitCode: number | undefined;
  for (;;) {
    await sleep(5000);
    const found = JSON.parse(
      aws(["ecs", "describe-tasks", "--cluster", where.ClusterName, "--tasks", task]),
    ) as {
      tasks: { lastStatus: string; containers: { exitCode?: number }[]; stoppedReason?: string }[];
    };
    const now = found.tasks[0];
    if (now?.lastStatus === "STOPPED") {
      exitCode = now.containers[0]?.exitCode;
      if (exitCode === undefined) console.error(`It stopped without running: ${now.stoppedReason}`);
      break;
    }
  }
  const log = JSON.parse(
    aws([
      "logs",
      "get-log-events",
      "--log-group-name",
      where.TaskLogGroup,
      "--log-stream-name",
      streamFor(task),
      "--start-from-head",
    ]),
  ) as { events: { message: string }[] };
  for (const event of log.events) console.log(event.message);
  process.exit(exitCode ?? 1);
}

const [what = "help", ...rest] = process.argv.slice(2);
switch (what) {
  case "build":
    build();
    break;
  case "deploy":
    build();
    run("pnpm", ["exec", "cdk", "deploy", "--no-lookups", "--profile", PROFILE], { cwd: infra });
    break;
  case "url":
    console.log(outputs().Url);
    break;
  case "logs":
    run("aws", [
      "logs",
      "tail",
      "/eutropia-staging/api",
      "--since",
      rest[0] ?? "30m",
      "--profile",
      PROFILE,
      "--region",
      REGION,
    ]);
    break;
  case "destroy":
    run("pnpm", ["exec", "cdk", "destroy", "--profile", PROFILE], { cwd: infra });
    break;
  case "study":
  case "admin":
    await command([what, ...rest]);
    break;
  default:
    console.log(`pnpm staging build                  build both apps for staging
pnpm staging deploy                 build, then deploy the stack (asks before it widens access)
pnpm staging url                    staging's address
pnpm staging admin|study <...>      run a researcher's command there, e.g. study import studies/examples/smart-replies
pnpm staging logs [30m]             the API's log
pnpm staging destroy                delete the stack and everything in it`);
}
