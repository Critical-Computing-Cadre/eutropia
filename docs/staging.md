# Staging

A short-lived copy of Eutropia on AWS, for load tests and trying studies with real people before
there's a production. Nothing on it is real data. Deleting it deletes everything, the database
included.

It's Truman 3's hosting, cut down (`infra/staging`):

- **CloudFront** is the one way in, at its own `https://….cloudfront.net` address. It serves the
  participant app at `/` and the monitor at `/monitor/` from a private bucket, and sends `/ws`,
  `/enter`, `/admin/*` and `/health` to the API. It passes the API the visitor's own address
  (`CloudFront-Viewer-Address`), for the sign-in limit.
- **One API container** (1 CPU, 2 GB, arm), behind a load balancer with no public address. Each
  time it starts, it brings the database up to date first (ADR 23).
- **Postgres 18**, `db.t4g.small` (2 GB), 20 GB, reachable only from the containers. Its password is
  made and kept in Secrets Manager by the stack.
- **The Anthropic key** is in Secrets Manager as `eutropia-staging/anthropic-api-key`, put there by
  hand. The stack only reads it. Deleting the stack leaves it.
- **No NAT gateway.** The containers have public addresses, and a firewall that lets in only the
  load balancer.
- In the account Truman 3's staging uses, `966038456825`, `us-east-1`, as its own stack,
  `eutropia-staging`.

About $73 a month, or about $2.40 a day, at AWS's list prices. The database was the smallest
size, `db.t4g.micro`, until the load test: with 1 GB it swapped at 200 pairs and fell minutes
behind.

## Signing in

```sh
aws sso login --profile truman
```

Every `pnpm staging` command uses that profile. Set `AWS_PROFILE` for another.

## The first time: the key

Once, before the first deploy, with the key on the clipboard (macOS):

```sh
aws secretsmanager create-secret --profile truman --region us-east-1 \
  --name eutropia-staging/anthropic-api-key --secret-string "$(pbpaste)"
```

It never goes through the repo, a deploy, or a log.

## Deploying

```sh
pnpm staging deploy
```

This builds both apps for staging, builds the API's image, and deploys. CDK asks before anything
that widens access. A container that fails to start, or a migration that fails, rolls the deploy
back. `pnpm staging url` prints the address.

## Researchers' commands

The database can't be reached from outside, so commands run on staging as one-off containers. They
take the same arguments as on a laptop, and print what the container said when it's done:

```sh
pnpm staging admin setup "Social Design Lab" sdl you@example.org "Your Name"
pnpm staging study import studies/examples/smart-replies
pnpm staging study launch smart-replies
```

Only studies in `studies/examples` are in the image. A first password and a launch's completion
codes are printed here, and kept in the tasks' log for one day.

Before a launch, `pnpm staging study simulate <name>` runs simulated people through every cell of
the study, with a stand-in model, and prints a report on each cell (ADR 35). It runs in its own
launch, which pays nobody and isn't exported unless named, and the study can't be launched for real
while it runs. The report file stays in the container; what it says is in the log.

The monitor is at `<address>/monitor/`.

## Logs

```sh
pnpm staging logs        # the API's last 30 minutes
pnpm staging logs 2h
```

The API's log is kept a week.

## Taking it down

```sh
pnpm staging destroy
```

Then check in the AWS console, in `us-east-1`, that nothing named `eutropia-staging` is left:
CloudFormation, ECS, RDS (and its snapshots), the load balancer, S3, CloudWatch log groups and
Secrets Manager. The key's secret is left on purpose. Delete it too when it's no longer needed:

```sh
aws secretsmanager delete-secret --profile truman --region us-east-1 \
  --secret-id eutropia-staging/anthropic-api-key --force-delete-without-recovery
```
