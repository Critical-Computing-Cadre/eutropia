// What `cdk synth` and `cdk deploy` run. It asks AWS nothing.
import path from "node:path";
import { App } from "aws-cdk-lib";
import { CheckStack } from "../lib/check-stack.ts";

const app = new App();
new CheckStack(app, "eutropia-alb-check", {
  // Truman 3's staging account. Nothing here holds real data, and all of it is deleted afterwards.
  env: { account: "966038456825", region: "us-east-1" },
  imageDirectory: path.resolve(import.meta.dirname, "../../.."),
  description: "A short-lived check that WebSockets hold through CloudFront and the load balancer.",
});
