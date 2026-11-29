import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elb from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import type { Construct } from "constructs";

/** CloudFront's addresses, as a list AWS maintains, for one region. The value is Truman 3's. */
const CLOUDFRONT_PREFIX_LIST = "pl-3b927c52";
const API_PORT = 3000;
const ZONES = ["us-east-1a", "us-east-1b"];
const DATABASE_NAME = "eutropia";

export interface CheckStackProps extends StackProps {
  /** The repository root, where the Dockerfile is. */
  imageDirectory: string;
}

/**
 * The smallest copy of how Truman 3 is hosted that can answer one question: do WebSockets hold
 * through CloudFront and a private load balancer, across two copies of the API?
 *
 * Everything is deleted with the stack. Nothing here is meant to last a day.
 */
export class CheckStack extends Stack {
  /** Named here, so CDK never has to ask AWS which zones the account has. */
  override get availabilityZones(): string[] {
    return ZONES;
  }

  constructor(scope: Construct, id: string, props: CheckStackProps) {
    super(scope, id, props);

    // No NAT gateway, as in Truman 3: the API sits in a public subnet so it can reach AWS, and its
    // firewall lets in only the load balancer. The load balancer and database have no way out.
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
      description: "API containers and one-off tasks. Only the load balancer gets in.",
    });

    const database = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_18 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: privateSubnets,
      publiclyAccessible: false,
      multiAz: false,
      databaseName: DATABASE_NAME,
      credentials: rds.Credentials.fromGeneratedSecret("eutropia", {
        // Characters that are safe inside a database address without escaping.
        excludeCharacters: " %+~`#$&*()|[]{}:;<>?!'/@\"\\=,^",
      }),
      storageEncrypted: true,
      allocatedStorage: 20,
      backupRetention: Duration.days(0),
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
      deleteAutomatedBackups: true,
    });
    database.connections.allowDefaultPortFrom(tasksFirewall, "From the API and one-off tasks");
    const password = database.secret;
    if (!password) throw new Error("The database has no generated secret.");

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
      // Left at AWS's default on purpose. Part of the check is what the default does.
    });

    const cluster = new ecs.Cluster(this, "Cluster", { vpc, clusterName: "eutropia-alb-check" });
    const task = new ecs.FargateTaskDefinition(this, "ApiTask", {
      family: "eutropia-alb-check-api",
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });
    const container = task.addContainer("api", {
      image: ecs.ContainerImage.fromAsset(props.imageDirectory, { platform: Platform.LINUX_ARM64 }),
      // The app reads one database address, and Secrets Manager holds only the password, so the
      // address gets put together inside the container. ECS leaves `${...}` alone for the shell.
      entryPoint: [
        "sh",
        "-c",
        `export DATABASE_URL="postgres://eutropia:\${DATABASE_PASSWORD}@\${DATABASE_HOST}:\${DATABASE_PORT}/${DATABASE_NAME}?sslmode=require"; exec "$@"`,
        "sh",
      ],
      command: ["node", "apps/api/src/main.ts"],
      environment: {
        PORT: String(API_PORT),
        DATABASE_HOST: database.dbInstanceEndpointAddress,
        DATABASE_PORT: database.dbInstanceEndpointPort,
      },
      secrets: { DATABASE_PASSWORD: ecs.Secret.fromSecretsManager(password, "password") },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "api",
        logGroup: new logs.LogGroup(this, "Logs", {
          logGroupName: "/eutropia-alb-check/api",
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }),
      portMappings: [{ containerPort: API_PORT }],
    });

    // Two copies, so a reconnect can land on the other one.
    const service = new ecs.FargateService(this, "Api", {
      serviceName: "eutropia-alb-check-api",
      cluster,
      taskDefinition: task,
      desiredCount: 2,
      assignPublicIp: true,
      vpcSubnets: publicSubnets,
      securityGroups: [tasksFirewall],
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: Duration.seconds(60),
    });
    const listener = balancer.addListener("Http", {
      port: 80,
      protocol: elb.ApplicationProtocol.HTTP,
      open: false,
    });
    listener.addTargets("Api", {
      port: API_PORT,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [service.loadBalancerTarget({ containerName: container.containerName })],
      healthCheck: { path: "/health", interval: Duration.seconds(30) },
      deregistrationDelay: Duration.seconds(30),
    });

    // CloudFront is the one way in, as in Truman 3.
    const edge = new cloudfront.Distribution(this, "Edge", {
      comment: "eutropia-alb-check",
      defaultBehavior: {
        origin: origins.VpcOrigin.withApplicationLoadBalancer(balancer, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
          httpPort: 80,
          readTimeout: Duration.seconds(60),
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
      },
    });

    new CfnOutput(this, "Url", { value: `https://${edge.distributionDomainName}` });
    new CfnOutput(this, "ClusterName", { value: cluster.clusterName });
    new CfnOutput(this, "TaskFamily", { value: task.family });
    new CfnOutput(this, "TaskNetwork", {
      description: "For `aws ecs run-task --network-configuration`.",
      value: `awsvpcConfiguration={subnets=[${vpc.publicSubnets
        .map((subnet) => subnet.subnetId)
        .join(",")}],securityGroups=[${tasksFirewall.securityGroupId}],assignPublicIp=ENABLED}`,
    });
  }
}
