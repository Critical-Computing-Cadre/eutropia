# The load balancer check

A short-lived stack that answers one question: do WebSockets hold through CloudFront and a private
load balancer, across two copies of the API? It copies how Truman 3 is hosted, at the smallest
size. Decision record 9 has what it found.

**It costs money while it exists** (about $3 a day). Bring it up, run the probe, and take it down.

## What it makes

In Truman 3's staging account (`966038456825`, `us-east-1`), as the stack `eutropia-alb-check`:
CloudFront, a private load balancer, two small API containers on Fargate, and one small Postgres
database. Nothing in it holds real data.

## Bring it up

You need Docker running and a signed-in AWS profile for that account.

```
cd infra/alb-check
pnpm exec cdk deploy --no-lookups --profile <profile>     # about 15 minutes
```

It prints a `Url`, and a `TaskNetwork` value for the commands below. The database starts empty,
so update it, load the example study, and make a world, each as a one-off task:

```
aws ecs run-task --profile <profile> --region us-east-1 \
  --cluster eutropia-alb-check --task-definition eutropia-alb-check-api \
  --launch-type FARGATE --network-configuration "<TaskNetwork>" \
  --overrides '{"containerOverrides":[{"name":"api","command":["node","packages/db/src/migrate-cli.ts"]}]}'
```

Then the same with these commands in place of the last one:

- `["node","apps/cli/src/main.ts","study","import","studies/examples/pair-chat"]`
- `["node","apps/cli/src/main.ts","study","dev-world","pair-chat","--base","x"]`

The last one prints a link for each seat to the log group `/eutropia-alb-check/api`.

## Probe it

```
node src/probe.ts <Url> <link for a> <link for b> 30
```

Seat a stays connected and sends a message every five seconds. Seat b drops its connection every
minute, waits ten seconds, and comes back for what it missed. It prints one line of JSON at the end.

## Take it down

```
pnpm exec cdk destroy --profile <profile>
aws cloudformation describe-stacks --profile <profile> --region us-east-1 --stack-name eutropia-alb-check
```

The second command should say the stack doesn't exist. The container image stays in the account's
shared CDK repository, which costs almost nothing.
