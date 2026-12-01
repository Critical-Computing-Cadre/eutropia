// What `cdk synth` and `cdk deploy` run. It asks AWS nothing. See docs/staging.md.
import path from "node:path";
import { App } from "aws-cdk-lib";
import { StagingStack } from "../lib/staging-stack.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const app = new App();
new StagingStack(app, "eutropia-staging", {
  // Truman 3's staging account. Nothing here holds real data, and all of it is deleted afterwards.
  env: { account: "966038456825", region: "us-east-1" },
  imageDirectory: root,
  participantDist: path.join(root, "apps/participant/dist"),
  adminDist: path.join(root, "apps/admin/dist"),
  description: "Eutropia staging: the apps, one API container and a small Postgres.",
});
