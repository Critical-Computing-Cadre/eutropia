/** What the stack's outputs say: where things are, for running commands on staging. */
export interface Outputs {
  Url: string;
  ClusterName: string;
  CommandTaskFamily: string;
  TaskLogGroup: string;
  TaskSubnets: string;
  TaskFirewallId: string;
}

/** The AWS CLI's arguments to run one researcher's command as a one-off container. */
export function runTaskArgs(outputs: Outputs, command: string[]): string[] {
  return [
    "ecs",
    "run-task",
    "--cluster",
    outputs.ClusterName,
    "--task-definition",
    outputs.CommandTaskFamily,
    "--launch-type",
    "FARGATE",
    "--started-by",
    "pnpm-staging",
    "--network-configuration",
    `awsvpcConfiguration={subnets=[${outputs.TaskSubnets}],securityGroups=[${outputs.TaskFirewallId}],assignPublicIp=ENABLED}`,
    "--overrides",
    JSON.stringify({ containerOverrides: [{ name: "command", command }] }),
  ];
}

/** `study launch` prints the link people use, so it's given staging's address. */
export function withBase(command: string[], outputs: Outputs): string[] {
  if (command[0] !== "study" || command[1] !== "launch" || command.includes("--base")) {
    return command;
  }
  return [...command, "--base", outputs.Url];
}

/** The log stream a command task writes to: its prefix, its container, and the task's id. */
export function streamFor(taskArn: string): string {
  return `command/command/${taskArn.slice(taskArn.lastIndexOf("/") + 1)}`;
}

/**
 * `study simulate` writes its report to /tmp: the container's own folder belongs to another user.
 * The report is in the log as well, so it isn't lost when the container stops.
 */
export function withOut(command: string[]): string[] {
  if (command[0] !== "study" || command[1] !== "simulate" || command.includes("--out")) {
    return command;
  }
  return [...command, "--out", "/tmp"];
}
