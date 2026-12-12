import { expect, test } from "vitest";
import { type Outputs, runTaskArgs, streamFor, withBase, withOut } from "./command.ts";

const outputs: Outputs = {
  Url: "https://d123.cloudfront.net",
  ClusterName: "eutropia-staging",
  CommandTaskFamily: "eutropia-staging-command",
  TaskLogGroup: "/eutropia-staging/tasks",
  TaskSubnets: "subnet-a,subnet-b",
  TaskFirewallId: "sg-1",
};

test("a command runs as the command task, in the public subnets, behind the tasks' firewall", () => {
  const args = runTaskArgs(outputs, ["study", "import", "studies/examples/smart-replies"]);
  expect(args.slice(0, 2)).toEqual(["ecs", "run-task"]);
  expect(args).toContain("eutropia-staging-command");
  const network = args[args.indexOf("--network-configuration") + 1];
  expect(network).toBe(
    "awsvpcConfiguration={subnets=[subnet-a,subnet-b],securityGroups=[sg-1],assignPublicIp=ENABLED}",
  );
  const overrides = JSON.parse(args[args.indexOf("--overrides") + 1] ?? "{}");
  expect(overrides).toEqual({
    containerOverrides: [
      { name: "command", command: ["study", "import", "studies/examples/smart-replies"] },
    ],
  });
});

test("a launch prints the staging link, unless another is given", () => {
  expect(withBase(["study", "launch", "smart-replies"], outputs)).toEqual([
    "study",
    "launch",
    "smart-replies",
    "--base",
    "https://d123.cloudfront.net",
  ]);
  expect(withBase(["study", "launch", "x", "--base", "https://other"], outputs)).toEqual([
    "study",
    "launch",
    "x",
    "--base",
    "https://other",
  ]);
  expect(withBase(["admin", "setup"], outputs)).toEqual(["admin", "setup"]);
});

test("a simulation on staging writes its report to /tmp, the one folder the container can write", () => {
  expect(withOut(["study", "simulate", "map-task"])).toEqual([
    "study",
    "simulate",
    "map-task",
    "--out",
    "/tmp",
  ]);
  expect(withOut(["study", "simulate", "x", "--out", "/elsewhere"])).toEqual([
    "study",
    "simulate",
    "x",
    "--out",
    "/elsewhere",
  ]);
  expect(withOut(["study", "launch", "x"])).toEqual(["study", "launch", "x"]);
});

test("a task's log is the stream named for it", () => {
  expect(streamFor("arn:aws:ecs:us-east-1:1:task/eutropia-staging/abc123")).toBe(
    "command/command/abc123",
  );
});
