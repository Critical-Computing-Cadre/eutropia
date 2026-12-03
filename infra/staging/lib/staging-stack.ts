import { readFileSync } from "node:fs";
import path from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elb from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secrets from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

/** The secret holding the Anthropic key. Dominic makes it by hand; the stack only reads it. */
export const ANTHROPIC_KEY_SECRET = "eutropia-staging/anthropic-api-key";
/** The secret holding the lab's Prolific token, for paying bonuses. Made by hand, like the key. */
export const PROLIFIC_TOKEN_SECRET = "eutropia-staging/prolific-token";

/** CloudFront's addresses, as a list AWS maintains, for us-east-1. Truman 3's value. */
const CLOUDFRONT_PREFIX_LIST = "pl-3b927c52";
const API_PORT = 3000;
const ZONES = ["us-east-1a", "us-east-1b"];
const DATABASE_NAME = "eutropia";
const LOGIN = "eutropia";
/** The API's paths, sent by CloudFront to the load balancer. Everything else is the apps. */
const API_PATHS = ["/ws", "/enter", "/admin/*", "/health"];

export interface StagingStackProps extends StackProps {
  /** The repository root, where the Dockerfile is. */
  imageDirectory: string;
  /** The participant app, built for the web with EXPO_PUBLIC_SERVER_URL=same-origin. */
  participantDist: string;
  /** The admin app, built. */
  adminDist: string;
}

/**
 * Staging: Truman 3's hosting, cut down. CloudFront is the one way in. It serves the apps from a
 * bucket and sends the API's paths to a private load balancer, in front of one API container.
 * One small Postgres, reachable only from the containers. One-off containers run researchers'
 * commands. No NAT gateway, no domain.
 *
 * Nothing here is real data. Deleting the stack deletes all of it, the database included.
 */
export class StagingStack extends Stack {
  /** Named here, so CDK never has to ask AWS which zones the account has. */
  override get availabilityZones(): string[] {
    return ZONES;
  }

  constructor(scope: Construct, id: string, props: StagingStackProps) {
    super(scope, id, props);

    // The containers sit in a public subnet with their own addresses, so they can reach AWS and
    // Anthropic without a NAT gateway, which would cost more than the API. Their firewall lets in
    // only the load balancer. The database and load balancer have no way in from outside.
    const vpc = new ec2.Vpc(this, "Network", {
      availabilityZones: ZONES,
      natGateways: 0,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: "private", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    const privateSubnets = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };
    const publicSubnets = { subnetType: ec2.SubnetType.PUBLIC };

    const tasksFirewall = new ec2.SecurityGroup(this, "TasksFirewall", {
      vpc,
      description: "The API and one-off tasks. Only the load balancer gets in.",
    });

    const database = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_18 }),
      // 2 GB. The micro (1 GB) swapped under 200 pairs, once its tables outgrew its memory.
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      vpc,
      vpcSubnets: privateSubnets,
      publiclyAccessible: false,
      multiAz: false,
      databaseName: DATABASE_NAME,
      credentials: rds.Credentials.fromGeneratedSecret(LOGIN, {
        secretName: "eutropia-staging/database",
        // Characters that are safe inside a database address without escaping.
        excludeCharacters: " %+~`#$&*()|[]{}:;<>?!'/@\"\\=,^",
      }),
      storageEncrypted: true,
      allocatedStorage: 20,
      backupRetention: Duration.days(1),
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
      deleteAutomatedBackups: true,
    });
    database.connections.allowDefaultPortFrom(tasksFirewall, "From the API and one-off tasks");
    const databasePassword = database.secret;
    if (!databasePassword) throw new Error("The database has no generated secret.");
    const anthropicKey = secrets.Secret.fromSecretNameV2(
      this,
      "AnthropicKey",
      ANTHROPIC_KEY_SECRET,
    );
    const prolificToken = secrets.Secret.fromSecretNameV2(
      this,
      "ProlificToken",
      PROLIFIC_TOKEN_SECRET,
    );

    const cluster = new ecs.Cluster(this, "Cluster", { vpc, clusterName: "eutropia-staging" });
    const image = ecs.ContainerImage.fromAsset(props.imageDirectory, {
      platform: Platform.LINUX_ARM64,
    });
    // The app reads one database address, and Secrets Manager holds only the password, so the
    // address is put together inside the container. ECS leaves `${...}` alone for the shell.
    const withDatabase = (then: string) => [
      "sh",
      "-c",
      `export DATABASE_URL="postgres://${LOGIN}:\${DATABASE_PASSWORD}@\${DATABASE_HOST}:\${DATABASE_PORT}/${DATABASE_NAME}?sslmode=require"; ${then}`,
      "sh",
    ];
    const databaseLocation = {
      DATABASE_HOST: database.dbInstanceEndpointAddress,
      DATABASE_PORT: database.dbInstanceEndpointPort,
    };
    const databaseSecret = {
      DATABASE_PASSWORD: ecs.Secret.fromSecretsManager(databasePassword, "password"),
    };
    const arm = {
      cpuArchitecture: ecs.CpuArchitecture.ARM64,
      operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
    };

    const apiTask = new ecs.FargateTaskDefinition(this, "ApiTask", {
      family: "eutropia-staging-api",
      cpu: 1024,
      memoryLimitMiB: 2048,
      runtimePlatform: arm,
    });
    const api = apiTask.addContainer("api", {
      image,
      // One container, so it can bring the database up to date itself before it starts. A
      // migration only adds (ADR 23). If it fails, the container stops and the deploy fails.
      entryPoint: withDatabase(
        'node packages/db/src/migrate-cli.ts && exec node apps/api/src/main.ts "$@"',
      ),
      environment: {
        PORT: String(API_PORT),
        NODE_ENV: "production",
        BEHIND_CLOUDFRONT: "true",
        ...databaseLocation,
      },
      secrets: {
        ...databaseSecret,
        ANTHROPIC_API_KEY: ecs.Secret.fromSecretsManager(anthropicKey),
        // The API pays owed bonuses with it. Without it, it pays nothing.
        PROLIFIC_TOKEN: ecs.Secret.fromSecretsManager(prolificToken),
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "api",
        logGroup: new logs.LogGroup(this, "ApiLogs", {
          logGroupName: "/eutropia-staging/api",
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }),
      portMappings: [{ containerPort: API_PORT }],
    });

    // Researchers' commands: `pnpm staging study …` and `pnpm staging admin …` run this with the
    // command given. Their output, a first password or a study's codes, is in this log for a day.
    const taskLogs = new logs.LogGroup(this, "TaskLogs", {
      logGroupName: "/eutropia-staging/tasks",
      retention: logs.RetentionDays.ONE_DAY,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const commandTask = new ecs.FargateTaskDefinition(this, "CommandTask", {
      family: "eutropia-staging-command",
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: arm,
    });
    commandTask.addContainer("command", {
      image,
      entryPoint: withDatabase('exec node apps/cli/src/main.ts "$@"'),
      command: ["study", "--help"],
      environment: { NODE_ENV: "production", ...databaseLocation },
      // The key too: `study launch` won't open a study that calls Anthropic's models without it,
      // nor one that pays bonuses without the Prolific token.
      secrets: {
        ...databaseSecret,
        ANTHROPIC_API_KEY: ecs.Secret.fromSecretsManager(anthropicKey),
        PROLIFIC_TOKEN: ecs.Secret.fromSecretsManager(prolificToken),
      },
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "command", logGroup: taskLogs }),
    });

    const service = new ecs.FargateService(this, "Api", {
      serviceName: "eutropia-staging-api",
      cluster,
      taskDefinition: apiTask,
      desiredCount: 1,
      assignPublicIp: true,
      vpcSubnets: publicSubnets,
      securityGroups: [tasksFirewall],
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: Duration.seconds(90),
      circuitBreaker: { rollback: true },
    });

    // The load balancer has no public address. CloudFront reaches it from inside the network.
    const balancerFirewall = new ec2.SecurityGroup(this, "BalancerFirewall", {
      vpc,
      description: "The load balancer for the API. Only CloudFront gets in.",
      allowAllOutbound: false,
    });
    balancerFirewall.addIngressRule(
      ec2.Peer.prefixList(CLOUDFRONT_PREFIX_LIST),
      ec2.Port.tcp(80),
      "From CloudFront",
    );
    const balancer = new elb.ApplicationLoadBalancer(this, "Balancer", {
      vpc,
      vpcSubnets: privateSubnets,
      internetFacing: false,
      securityGroup: balancerFirewall,
      dropInvalidHeaderFields: true,
    });
    const listener = balancer.addListener("Http", {
      port: 80,
      protocol: elb.ApplicationProtocol.HTTP,
      open: false,
    });
    listener.addTargets("Api", {
      port: API_PORT,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [service.loadBalancerTarget({ containerName: api.containerName })],
      healthCheck: { path: "/health", interval: Duration.seconds(15) },
      deregistrationDelay: Duration.seconds(30),
    });

    // The apps' files. Only CloudFront reads them.
    const appsBucket = new s3.Bucket(this, "Apps", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const router = new cloudfront.Function(this, "AppRouter", {
      functionName: "eutropia-staging-app-router",
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        readFileSync(path.join(import.meta.dirname, "router.js"), "utf8"),
      ),
    });
    const toApi: cloudfront.BehaviorOptions = {
      origin: origins.VpcOrigin.withApplicationLoadBalancer(balancer, {
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
        httpPort: 80,
        readTimeout: Duration.seconds(60),
      }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // With CloudFront's own headers, among them CloudFront-Viewer-Address: who the visitor is,
      // for the sign-in limit. CloudFront sets it, and overwrites one a visitor sends.
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_AND_CLOUDFRONT_2022,
    };
    const edge = new cloudfront.Distribution(this, "Edge", {
      comment: "Eutropia staging",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      // IPv4 only. The sign-in limit counts tries by address, and over IPv6 one visitor has a
      // whole /64 to try from, each address with tries of its own.
      enableIpv6: false,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(appsBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        // Its cache key leaves out the query, so a Prolific ID in a link never reaches S3.
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          { eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: router },
        ],
      },
      additionalBehaviors: Object.fromEntries(API_PATHS.map((pattern) => [pattern, toApi])),
    });

    // Index pages aren't cached, so a browser never gets one whose files aren't there yet.
    const publish = (name: string, dist: string, keyPrefix: string) => {
      new deploy.BucketDeployment(this, `${name}Files`, {
        sources: [deploy.Source.asset(dist)],
        destinationBucket: appsBucket,
        ...(keyPrefix ? { destinationKeyPrefix: keyPrefix } : {}),
        cacheControl: [deploy.CacheControl.noCache()],
        prune: false,
        distribution: edge,
        distributionPaths: [`/${keyPrefix}*`],
      });
    };
    publish("Participant", props.participantDist, "");
    publish("Admin", props.adminDist, "monitor/");

    new CfnOutput(this, "Url", { value: `https://${edge.distributionDomainName}` });
    new CfnOutput(this, "ClusterName", { value: cluster.clusterName });
    new CfnOutput(this, "CommandTaskFamily", { value: commandTask.family });
    new CfnOutput(this, "TaskLogGroup", { value: taskLogs.logGroupName });
    new CfnOutput(this, "TaskSubnets", {
      value: vpc.publicSubnets.map((subnet) => subnet.subnetId).join(","),
    });
    new CfnOutput(this, "TaskFirewallId", { value: tasksFirewall.securityGroupId });
  }
}
