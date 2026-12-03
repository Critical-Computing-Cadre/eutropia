import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, expect, test } from "vitest";
import { ANTHROPIC_KEY_SECRET, PROLIFIC_TOKEN_SECRET, StagingStack } from "./staging-stack.ts";

let template: Template;
let json: {
  Resources: Record<
    string,
    {
      Type: string;
      DeletionPolicy?: string;
      UpdateReplacePolicy?: string;
      Properties?: Record<string, unknown>;
    }
  >;
};

/** A built app: an index.html and one file. */
function builtApp(name: string): string {
  const dist = mkdtempSync(path.join(tmpdir(), `${name}-`));
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(path.join(dist, "index.html"), "<!doctype html>");
  writeFileSync(path.join(dist, "assets", "a.js"), "");
  return dist;
}

beforeAll(() => {
  const app = new App();
  const stack = new StagingStack(app, "eutropia-staging", {
    env: { account: "111111111111", region: "us-east-1" },
    imageDirectory: path.resolve(import.meta.dirname, "../../.."),
    participantDist: builtApp("participant"),
    adminDist: builtApp("admin"),
  });
  template = Template.fromStack(stack);
  json = template.toJSON() as typeof json;
});

const ofType = (type: string) =>
  Object.entries(json.Resources).filter(([, resource]) => resource.Type === type);

test("there's no NAT gateway, and one API container", () => {
  template.resourceCountIs("AWS::EC2::NatGateway", 0);
  template.hasResourceProperties("AWS::ECS::Service", { DesiredCount: 1, LaunchType: "FARGATE" });
});

test("the database isn't public, and only the containers' firewall reaches it", () => {
  template.hasResourceProperties("AWS::RDS::DBInstance", {
    PubliclyAccessible: false,
    Engine: "postgres",
    // The micro, with 1 GB, swapped and fell minutes behind at 200 pairs.
    DBInstanceClass: "db.t4g.small",
    AllocatedStorage: "20",
    StorageEncrypted: true,
  });
  const toDatabase = ofType("AWS::EC2::SecurityGroupIngress").filter(
    ([, rule]) => (rule.Properties?.FromPort as unknown) !== 80,
  );
  expect(toDatabase.length).toBeGreaterThan(0);
  for (const [, rule] of toDatabase) {
    expect(rule.Properties?.SourceSecurityGroupId, "only from a firewall").toBeDefined();
    expect(rule.Properties?.CidrIp).toBeUndefined();
  }
  for (const [, group] of ofType("AWS::EC2::SecurityGroup")) {
    const open = ((group.Properties?.SecurityGroupIngress as { CidrIp?: string }[]) ?? []).filter(
      (rule) => rule.CidrIp === "0.0.0.0/0",
    );
    expect(open).toEqual([]);
  }
});

test("the API reads the Anthropic key from the secret Dominic made, and from nowhere else", () => {
  const [found] = ofType("AWS::ECS::TaskDefinition").filter(([, task]) =>
    JSON.stringify(task.Properties).includes("apps/api/src/main.ts"),
  );
  if (!found) throw new Error("expected the API's task");
  const definitions = found[1].Properties?.ContainerDefinitions as {
    Environment: { Name: string; Value: unknown }[];
    Secrets: { Name: string; ValueFrom: unknown }[];
  }[];
  const container = definitions[0];
  expect(container?.Environment.map((variable) => variable.Name)).not.toContain(
    "ANTHROPIC_API_KEY",
  );
  const key = container?.Secrets.find((secret) => secret.Name === "ANTHROPIC_API_KEY");
  expect(JSON.stringify(key?.ValueFrom)).toContain(`secret:${ANTHROPIC_KEY_SECRET}`);
  expect(container?.Environment).toContainEqual({ Name: "BEHIND_CLOUDFRONT", Value: "true" });
  // The key's secret is named, not made, by the stack: deleting the stack leaves it to Dominic.
  for (const [, secret] of ofType("AWS::SecretsManager::Secret")) {
    expect(JSON.stringify(secret.Properties)).not.toContain(ANTHROPIC_KEY_SECRET);
  }
});

test("researchers' commands read the Anthropic key too, so a study that calls models can launch", () => {
  // `study launch` refuses a study that calls Anthropic's models when there's no key.
  const [found] = ofType("AWS::ECS::TaskDefinition").filter(([, task]) =>
    JSON.stringify(task.Properties).includes("apps/cli/src/main.ts"),
  );
  if (!found) throw new Error("expected the command task");
  const definitions = found[1].Properties?.ContainerDefinitions as {
    Environment: { Name: string; Value: unknown }[];
    Secrets: { Name: string; ValueFrom: unknown }[];
  }[];
  const container = definitions[0];
  expect(container?.Environment.map((variable) => variable.Name)).not.toContain(
    "ANTHROPIC_API_KEY",
  );
  const key = container?.Secrets.find((secret) => secret.Name === "ANTHROPIC_API_KEY");
  expect(JSON.stringify(key?.ValueFrom)).toContain(`secret:${ANTHROPIC_KEY_SECRET}`);
});

test("the API and researchers' commands read the Prolific token from its secret, and from nowhere else", () => {
  // The API pays bonuses with it; `study launch` won't open a study that pays them without it.
  for (const entry of ["apps/api/src/main.ts", "apps/cli/src/main.ts"]) {
    const [found] = ofType("AWS::ECS::TaskDefinition").filter(([, task]) =>
      JSON.stringify(task.Properties).includes(entry),
    );
    if (!found) throw new Error(`expected the task that runs ${entry}`);
    const definitions = found[1].Properties?.ContainerDefinitions as {
      Environment: { Name: string; Value: unknown }[];
      Secrets: { Name: string; ValueFrom: unknown }[];
    }[];
    const container = definitions[0];
    expect(container?.Environment.map((variable) => variable.Name)).not.toContain("PROLIFIC_TOKEN");
    const token = container?.Secrets.find((secret) => secret.Name === "PROLIFIC_TOKEN");
    expect(JSON.stringify(token?.ValueFrom)).toContain(`secret:${PROLIFIC_TOKEN_SECRET}`);
  }
  // Named, not made, by the stack, like the Anthropic key's.
  for (const [, secret] of ofType("AWS::SecretsManager::Secret")) {
    expect(JSON.stringify(secret.Properties)).not.toContain(PROLIFIC_TOKEN_SECRET);
  }
});

test("CloudFront sends the API's paths to the load balancer, with the visitor's address", () => {
  const ALL_VIEWER_AND_CLOUDFRONT = "33f36d7e-f396-46d9-90e0-52428a34d9dc";
  const CACHING_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: Match.objectLike({
      CacheBehaviors: Match.arrayWith(
        ["/ws", "/enter", "/admin/*", "/health"].map((pattern) =>
          Match.objectLike({
            PathPattern: pattern,
            OriginRequestPolicyId: ALL_VIEWER_AND_CLOUDFRONT,
            CachePolicyId: CACHING_DISABLED,
            AllowedMethods: Match.arrayWith(["GET", "POST"]),
            ViewerProtocolPolicy: "redirect-to-https",
          }),
        ),
      ),
      DefaultCacheBehavior: Match.objectLike({
        FunctionAssociations: Match.arrayWith([Match.objectLike({ EventType: "viewer-request" })]),
      }),
    }),
  });
});

test("deleting the stack deletes everything in it, the database included", () => {
  for (const [name, resource] of Object.entries(json.Resources)) {
    expect([undefined, "Delete"], `${name} (${resource.Type})`).toContain(resource.DeletionPolicy);
  }
  template.hasResourceProperties("AWS::RDS::DBInstance", { DeletionProtection: false });
  for (const [, bucket] of ofType("AWS::S3::Bucket")) {
    expect(bucket.Properties?.PublicAccessBlockConfiguration).toMatchObject({
      BlockPublicAcls: true,
    });
  }
});

test("CloudFront takes visitors over IPv4 only, so the sign-in limit counts each by one address", () => {
  // Over IPv6 one visitor has a whole /64 to try from, each address with its own tries.
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: Match.objectLike({ IPV6Enabled: false }),
  });
});
