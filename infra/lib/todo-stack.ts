import * as cdk from "aws-cdk-lib";
import { Duration, RemovalPolicy } from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cw from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as targets from "aws-cdk-lib/aws-route53-targets";
import * as secrets from "aws-cdk-lib/aws-secretsmanager";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as synthetics from "aws-cdk-lib/aws-synthetics";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import { Construct } from "constructs";
import type { EnvConfig } from "./config";

/** Namespace of the worker's ReminderLagSeconds / WorkerHeartbeat EMF metrics (src/worker/index.ts). */
export const WORKER_METRICS_NAMESPACE_PREFIX = "TodoApp/Worker";

const GITHUB_OIDC_HOST = "token.actions.githubusercontent.com";
const APP_PORT = 3000;

/**
 * One complete environment. Staging and production are two instances of this stack with different
 * configuration (SRD 5.1, 6.1, 6.2), so they cannot drift apart structurally.
 */
export class TodoStack extends cdk.Stack {
  /** Fixed AZs from configuration: the default implementation needs an AWS lookup at synth time. */
  override get availabilityZones(): string[] {
    return this.cfg.availabilityZones!;
  }

  constructor(scope: Construct, id: string, readonly cfg: EnvConfig, props: cdk.StackProps) {
    super(scope, id, { ...props, terminationProtection: cfg.protectData });

    const prefix = `todo-${cfg.envName}`;
    const dataRemoval = cfg.protectData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const metricsNamespace = `${WORKER_METRICS_NAMESPACE_PREFIX}/${cfg.envName}`;

    // ---------------------------------------------------------------- network
    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.20.0.0/16"),
      availabilityZones: cfg.availabilityZones!, // explicit: synth needs no AWS lookups
      natGateways: 1,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }, // ALB + NAT only
        { name: "private", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 }, // ECS + RDS
      ],
    });
    const privateSubnets: ec2.SubnetSelection = { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS };

    // Endpoints keep image pulls, secret reads and log writes off the NAT gateway (SRD 6.2).
    const endpointSg = new ec2.SecurityGroup(this, "EndpointSg", { vpc, allowAllOutbound: false });
    endpointSg.addIngressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.tcp(443), "HTTPS from the VPC");
    for (const [name, service] of [
      ["Ecr", ec2.InterfaceVpcEndpointAwsService.ECR],
      ["EcrDocker", ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER],
      ["SecretsManager", ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER],
      ["Logs", ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS],
    ] as const) {
      vpc.addInterfaceEndpoint(`${name}Endpoint`, {
        service,
        subnets: privateSubnets,
        securityGroups: [endpointSg],
        privateDnsEnabled: true,
      });
    }
    vpc.addGatewayEndpoint("S3Endpoint", { service: ec2.GatewayVpcEndpointAwsService.S3 }); // ECR layers, free

    const albSg = new ec2.SecurityGroup(this, "AlbSg", { vpc, allowAllOutbound: false, description: "Public ALB" });
    albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP (redirected to HTTPS)");
    albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS");
    const appSg = new ec2.SecurityGroup(this, "AppSg", { vpc, description: "ECS tasks (web, worker, migration)" });
    appSg.addIngressRule(albSg, ec2.Port.tcp(APP_PORT), "From the ALB only");
    albSg.addEgressRule(appSg, ec2.Port.tcp(APP_PORT), "To the web tasks");
    const dbSg = new ec2.SecurityGroup(this, "DbSg", { vpc, allowAllOutbound: false, description: "RDS" });
    dbSg.addIngressRule(appSg, ec2.Port.tcp(5432), "PostgreSQL from the app tasks only");

    // ---------------------------------------------------------------- DNS + TLS
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", {
      hostedZoneId: cfg.hostedZoneId,
      zoneName: cfg.hostedZoneName,
    });
    const certificate = new acm.Certificate(this, "Cert", {
      domainName: cfg.domainName,
      validation: acm.CertificateValidation.fromDns(zone),
    });
    const appUrl = `https://${cfg.domainName}`;

    // ---------------------------------------------------------------- alarms topic
    const alarmTopic = new sns.Topic(this, "AlarmTopic", { displayName: `${prefix} alarms` });
    for (const email of cfg.alarmEmails) alarmTopic.addSubscription(new subs.EmailSubscription(email));
    const alarmAction = new cwActions.SnsAction(alarmTopic);
    const addAlarm = (a: cw.Alarm) => {
      a.addAlarmAction(alarmAction);
      a.addOkAction(alarmAction);
      return a;
    };

    // ---------------------------------------------------------------- database
    const dbKey = new kms.Key(this, "DbKey", {
      description: `${prefix} RDS storage and snapshots`,
      enableKeyRotation: true,
      removalPolicy: dataRemoval,
    });
    const db = new rds.DatabaseInstance(this, "Db", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_17 }),
      instanceType: new ec2.InstanceType(cfg.dbInstanceClass),
      vpc,
      vpcSubnets: privateSubnets,
      securityGroups: [dbSg],
      publiclyAccessible: false,
      multiAz: cfg.dbMultiAz,
      databaseName: "todo",
      // Alphanumeric only so the generated password is safe inside a connection URL.
      credentials: rds.Credentials.fromGeneratedSecret("todo", {
        excludeCharacters: " %+~`#$&*()|[]{}:;<>?!'/@\"\\=^,.-",
      }),
      storageType: rds.StorageType.GP3,
      allocatedStorage: cfg.dbAllocatedStorageGiB,
      storageEncrypted: true,
      storageEncryptionKey: dbKey,
      backupRetention: Duration.days(cfg.dbBackupRetentionDays), // point-in-time recovery window
      copyTagsToSnapshot: true,
      deletionProtection: cfg.dbDeletionProtection,
      deleteAutomatedBackups: !cfg.protectData,
      removalPolicy: cfg.protectData ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      autoMinorVersionUpgrade: true,
      cloudwatchLogsExports: ["postgresql"],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
    });
    const dbSecret = db.secret!;

    // ---------------------------------------------------------------- application secrets
    const sessionSecret = new secrets.Secret(this, "SessionSecret", {
      description: `${prefix} SESSION_SECRET`,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: dataRemoval,
    });

    // ---------------------------------------------------------------- SES
    const feedbackTopic = new sns.Topic(this, "SesFeedbackTopic", { displayName: `${prefix} SES bounces and complaints` });
    // The SES webhook verifies the SNS signature and confirms the subscription itself.
    feedbackTopic.addSubscription(new subs.UrlSubscription(`${appUrl}/api/webhooks/ses`, { protocol: sns.SubscriptionProtocol.HTTPS }));
    const configSet = new ses.ConfigurationSet(this, "SesConfigSet", {
      reputationMetrics: true,
      sendingEnabled: true,
      tlsPolicy: ses.ConfigurationSetTlsPolicy.REQUIRE,
    });
    configSet.addEventDestination("Feedback", {
      destination: ses.EventDestination.snsTopic(feedbackTopic),
      events: [ses.EmailSendingEvent.BOUNCE, ses.EmailSendingEvent.COMPLAINT],
    });
    feedbackTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [feedbackTopic.topicArn],
        conditions: { StringEquals: { "AWS:SourceAccount": this.account } },
      }),
    );
    const mailFromDomain = `mail.${cfg.domainName}`;
    // Default configuration set: the app sends without naming one, so events are always published.
    const sesIdentity = new ses.EmailIdentity(this, "SesIdentity", {
      identity: ses.Identity.domain(cfg.domainName),
      configurationSet: configSet,
      mailFromDomain,
      dkimSigning: true,
    });
    ([
      [sesIdentity.dkimDnsTokenName1, sesIdentity.dkimDnsTokenValue1],
      [sesIdentity.dkimDnsTokenName2, sesIdentity.dkimDnsTokenValue2],
      [sesIdentity.dkimDnsTokenName3, sesIdentity.dkimDnsTokenValue3],
    ] as [string, string][]).forEach(([name, value], i) => {
      new route53.CnameRecord(this, `Dkim${i + 1}`, { zone, recordName: name, domainName: value, ttl: Duration.minutes(5) });
    });
    const spf = "v=spf1 include:amazonses.com ~all";
    new route53.TxtRecord(this, "Spf", { zone, recordName: cfg.domainName, values: [spf] });
    new route53.TxtRecord(this, "MailFromSpf", { zone, recordName: mailFromDomain, values: [spf] });
    new route53.MxRecord(this, "MailFromMx", {
      zone,
      recordName: mailFromDomain,
      values: [{ priority: 10, hostName: `feedback-smtp.${this.region}.amazonses.com` }],
    });
    const rua = cfg.dmarcReportEmail ? `; rua=mailto:${cfg.dmarcReportEmail}` : "";
    new route53.TxtRecord(this, "Dmarc", {
      zone,
      recordName: `_dmarc.${cfg.domainName}`,
      values: [`v=DMARC1; p=${cfg.dmarcPolicy}${rua}; adkim=s; aspf=s`],
    });

    // ---------------------------------------------------------------- ECS
    const repo = new ecr.Repository(this, "Repo", {
      repositoryName: prefix,
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      removalPolicy: dataRemoval,
      emptyOnDelete: !cfg.protectData,
      lifecycleRules: [{ maxImageCount: 30, description: "Keep the 30 newest images" }],
    });
    const image = ecs.ContainerImage.fromEcrRepository(repo, cfg.imageTag);
    const cluster = new ecs.Cluster(this, "Cluster", { vpc, containerInsightsV2: ecs.ContainerInsights.ENABLED });

    const appTaskRole = new iam.Role(this, "AppTaskRole", { assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com") });
    appTaskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ses:SendEmail", "ses:SendRawEmail"],
        resources: [
          this.formatArn({ service: "ses", resource: "identity", resourceName: cfg.domainName }),
          this.formatArn({ service: "ses", resource: "configuration-set", resourceName: configSet.configurationSetName }),
        ],
      }),
    );

    const logGroup = (name: string) =>
      new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.ONE_MONTH, // 30 days
        removalPolicy: dataRemoval,
      });
    const webLogs = logGroup("Web");
    const workerLogs = logGroup("Worker");
    const migrateLogs = logGroup("Migrate");

    // docker-entrypoint.sh assembles DATABASE_URL from these (the password never appears in the task definition).
    const dbSecrets: Record<string, ecs.Secret> = {
      DB_HOST: ecs.Secret.fromSecretsManager(dbSecret, "host"),
      DB_PORT: ecs.Secret.fromSecretsManager(dbSecret, "port"),
      DB_NAME: ecs.Secret.fromSecretsManager(dbSecret, "dbname"),
      DB_USER: ecs.Secret.fromSecretsManager(dbSecret, "username"),
      DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, "password"),
    };
    const appSecrets = { ...dbSecrets, SESSION_SECRET: ecs.Secret.fromSecretsManager(sessionSecret) };
    const appEnv: Record<string, string> = {
      NODE_ENV: "production",
      APP_BASE_URL: appUrl,
      EMAIL_TRANSPORT: "ses",
      EMAIL_FROM: cfg.emailFrom,
      AWS_REGION: this.region,
      TRUSTED_PROXY_COUNT: "1", // the ALB
      LOG_LEVEL: "info",
      SES_SNS_TOPIC_ARN: feedbackTopic.topicArn,
      INTERNAL_EMAIL_DOMAINS: cfg.internalEmailDomains,
    };

    const webTask = new ecs.FargateTaskDefinition(this, "WebTask", {
      cpu: cfg.webCpu,
      memoryLimitMiB: cfg.webMemoryMiB,
      taskRole: appTaskRole,
    });
    webTask.addContainer("web", {
      image,
      command: ["web"],
      portMappings: [{ containerPort: APP_PORT }],
      environment: appEnv,
      secrets: appSecrets,
      logging: ecs.LogDrivers.awsLogs({ logGroup: webLogs, streamPrefix: "web" }),
      stopTimeout: Duration.seconds(30),
    });
    const webService = new ecs.FargateService(this, "WebService", {
      cluster,
      taskDefinition: webTask,
      desiredCount: cfg.webDesiredCount,
      vpcSubnets: privateSubnets,
      securityGroups: [appSg],
      assignPublicIp: false,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: true },
      healthCheckGracePeriod: Duration.seconds(60),
    });
    if (cfg.webMaxCount > cfg.webDesiredCount) {
      webService
        .autoScaleTaskCount({ minCapacity: cfg.webDesiredCount, maxCapacity: cfg.webMaxCount })
        .scaleOnCpuUtilization("Cpu", { targetUtilizationPercent: 60, scaleOutCooldown: Duration.minutes(2), scaleInCooldown: Duration.minutes(5) });
    }

    const workerTask = new ecs.FargateTaskDefinition(this, "WorkerTask", {
      cpu: cfg.workerCpu,
      memoryLimitMiB: cfg.workerMemoryMiB,
      taskRole: appTaskRole,
    });
    workerTask.addContainer("worker", {
      image,
      command: ["worker"],
      environment: { ...appEnv, METRICS_NAMESPACE: metricsNamespace },
      secrets: appSecrets,
      logging: ecs.LogDrivers.awsLogs({ logGroup: workerLogs, streamPrefix: "worker" }),
    });
    const workerService = new ecs.FargateService(this, "WorkerService", {
      cluster,
      taskDefinition: workerTask,
      desiredCount: cfg.workerCount,
      vpcSubnets: privateSubnets,
      securityGroups: [appSg],
      assignPublicIp: false,
      minHealthyPercent: 100,
      maxHealthyPercent: 200, // briefly two workers on deploy is safe: reminders use SKIP LOCKED
      circuitBreaker: { enable: true, rollback: true },
    });

    // One-off task, run by CI before each deploy: aws ecs run-task --task-definition <family> (see outputs).
    const migrateTask = new ecs.FargateTaskDefinition(this, "MigrateTask", {
      family: `${prefix}-migrate`,
      cpu: 256,
      memoryLimitMiB: 512,
    });
    migrateTask.addContainer("migrate", {
      image,
      command: ["migrate"],
      environment: { NODE_ENV: "production" },
      secrets: dbSecrets,
      logging: ecs.LogDrivers.awsLogs({ logGroup: migrateLogs, streamPrefix: "migrate" }),
    });

    // ---------------------------------------------------------------- ALB + WAF
    const alb = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc,
      internetFacing: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroup: albSg,
      dropInvalidHeaderFields: true,
      deletionProtection: cfg.protectData,
    });
    const https = alb.addListener("Https", {
      port: 443,
      certificates: [certificate],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS, // ELBSecurityPolicy-TLS13-1-2-2021-06: TLS 1.2 minimum
      open: false,
    });
    const webTargets = https.addTargets("Web", {
      port: APP_PORT,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [webService],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: {
        path: "/api/health",
        healthyHttpCodes: "200",
        interval: Duration.seconds(30),
        timeout: Duration.seconds(10),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    });
    alb.addRedirect({ sourcePort: 80, sourceProtocol: elbv2.ApplicationProtocol.HTTP, targetPort: 443, targetProtocol: elbv2.ApplicationProtocol.HTTPS, open: false });

    const managed = (name: string, priority: number): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: "AWS", name } },
      visibilityConfig: { cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: `${prefix}-${name}` },
    });
    const rateRule = (name: string, priority: number, limit: number, pathPrefix?: string): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      action: { block: {} },
      statement: {
        rateBasedStatement: {
          limit,
          aggregateKeyType: "IP",
          evaluationWindowSec: 300,
          ...(pathPrefix && {
            scopeDownStatement: {
              byteMatchStatement: {
                searchString: pathPrefix,
                positionalConstraint: "STARTS_WITH",
                fieldToMatch: { uriPath: {} },
                textTransformations: [{ priority: 0, type: "NONE" }],
              },
            },
          }),
        },
      },
      visibilityConfig: { cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: `${prefix}-${name}` },
    });
    const webAcl = new wafv2.CfnWebACL(this, "WebAcl", {
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: `${prefix}-acl` },
      rules: [
        rateRule("RateLimitAuth", 0, 100, "/api/auth/"), // sign-up, login, reset: 100 requests / 5 min / IP
        rateRule("RateLimitAll", 1, 2000), // everything: 2,000 requests / 5 min / IP
        managed("AWSManagedRulesCommonRuleSet", 10),
        managed("AWSManagedRulesKnownBadInputsRuleSet", 20),
        managed("AWSManagedRulesAmazonIpReputationList", 30),
      ],
    });
    new wafv2.CfnWebACLAssociation(this, "WebAclAssoc", { resourceArn: alb.loadBalancerArn, webAclArn: webAcl.attrArn });

    new route53.ARecord(this, "AppAlias", { zone, recordName: cfg.domainName, target: route53.RecordTarget.fromAlias(new targets.LoadBalancerTarget(alb)) });

    // ---------------------------------------------------------------- alarms
    const oneMin = Duration.minutes(1);
    const target5xx = alb.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: oneMin, statistic: "Sum" });
    const elb5xx = alb.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, { period: oneMin, statistic: "Sum" });
    const requests = alb.metrics.requestCount({ period: oneMin, statistic: "Sum" });
    addAlarm(
      new cw.Alarm(this, "Http5xxAlarm", {
        alarmName: `${prefix}-5xx-rate`,
        alarmDescription: "More than 2% of requests returned 5xx for 5 minutes (REQ-029)",
        metric: new cw.MathExpression({
          expression: "IF(req > 0, 100 * (t5 + e5) / req, 0)",
          usingMetrics: { req: requests, t5: target5xx, e5: elb5xx },
          period: oneMin,
          label: "5xx %",
        }),
        threshold: 2,
        evaluationPeriods: 5,
        datapointsToAlarm: 5,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "UnhealthyHostsAlarm", {
        alarmName: `${prefix}-health-check-failures`,
        alarmDescription: "The load balancer health check (/api/health) is failing for one or more web tasks",
        metric: webTargets.metrics.unhealthyHostCount({ period: oneMin, statistic: "Maximum" }),
        threshold: 1,
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "ReminderLagAlarm", {
        alarmName: `${prefix}-reminder-worker-lag`,
        alarmDescription: "The oldest unsent reminder is more than 5 minutes overdue (REQ-030)",
        metric: new cw.Metric({ namespace: metricsNamespace, metricName: "ReminderLagSeconds", period: oneMin, statistic: "Maximum" }),
        threshold: 300,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "WorkerHeartbeatAlarm", {
        alarmName: `${prefix}-worker-heartbeat-missing`,
        alarmDescription: "No worker heartbeat for 5 minutes: the worker is down or stuck",
        metric: new cw.Metric({ namespace: metricsNamespace, metricName: "WorkerHeartbeat", period: oneMin, statistic: "Sum" }),
        threshold: 1,
        evaluationPeriods: 5,
        datapointsToAlarm: 5,
        comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "SesBounceRateAlarm", {
        alarmName: `${prefix}-ses-bounce-rate`,
        alarmDescription: "SES bounce rate above 4% (AWS pauses sending at 10%)",
        // Reputation.BounceRate is a ratio (0.04 = 4%).
        metric: new cw.Metric({
          namespace: "AWS/SES",
          metricName: "Reputation.BounceRate",
          dimensionsMap: { "ses:configuration-set": configSet.configurationSetName },
          period: Duration.minutes(5),
          statistic: "Maximum",
        }),
        threshold: 0.04,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "DbCpuAlarm", {
        alarmName: `${prefix}-db-cpu`,
        alarmDescription: "Database CPU above 80% for 15 minutes",
        metric: db.metricCPUUtilization({ period: Duration.minutes(5), statistic: "Average" }),
        threshold: 80,
        evaluationPeriods: 3,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );
    addAlarm(
      new cw.Alarm(this, "DbStorageAlarm", {
        alarmName: `${prefix}-db-storage`,
        alarmDescription: "Database storage more than 80% used (less than 20% free)",
        metric: db.metricFreeStorageSpace({ period: Duration.minutes(5), statistic: "Minimum" }),
        threshold: cfg.dbAllocatedStorageGiB * 0.2 * 1024 ** 3,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
    );

    // Synthetics canary: GET /api/health every minute; alarm after 3 consecutive failures (REQ-026).
    const canary = new synthetics.Canary(this, "HealthCanary", {
      canaryName: `todo-${cfg.envName === "production" ? "prod" : "stg"}-health`, // max 21 characters
      schedule: synthetics.Schedule.rate(oneMin),
      runtime: synthetics.Runtime.SYNTHETICS_NODEJS_PUPPETEER_9_1,
      environmentVariables: { HEALTH_URL: `${appUrl}/api/health` },
      test: synthetics.Test.custom({ handler: "index.handler", code: synthetics.Code.fromInline(CANARY_CODE) }),
      artifactsBucketLifecycleRules: [{ expiration: Duration.days(30) }],
    });
    canary.node.addDependency(https);
    addAlarm(
      new cw.Alarm(this, "CanaryAlarm", {
        alarmName: `${prefix}-canary-health`,
        alarmDescription: "/api/health failed 3 consecutive minutes (external check)",
        metric: canary.metricSuccessPercent({ period: oneMin, statistic: "Average" }),
        threshold: 100,
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.BREACHING,
      }),
    );

    // ---------------------------------------------------------------- budgets (production)
    for (const amount of cfg.budgetUsdThresholds) {
      new budgets.CfnBudget(this, `Budget${amount}`, {
        budget: {
          budgetName: `${prefix}-monthly-${amount}usd`,
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount, unit: "USD" },
        },
        notificationsWithSubscribers: [
          {
            notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" },
            subscribers: cfg.alarmEmails.map((address) => ({ subscriptionType: "EMAIL", address })),
          },
        ],
      });
    }

    // ---------------------------------------------------------------- GitHub OIDC deploy roles
    const providerArn = cfg.createGithubOidcProvider
      ? new iam.OpenIdConnectProvider(this, "GithubOidc", { url: `https://${GITHUB_OIDC_HOST}`, clientIds: ["sts.amazonaws.com"] }).openIdConnectProviderArn
      : `arn:aws:iam::${this.account}:oidc-provider/${GITHUB_OIDC_HOST}`;
    const githubPrincipal = () =>
      new iam.WebIdentityPrincipal(providerArn, {
        StringEquals: {
          [`${GITHUB_OIDC_HOST}:aud`]: "sts.amazonaws.com",
          // Only jobs that run in this repository's GitHub environment of the same name (production needs approval).
          [`${GITHUB_OIDC_HOST}:sub`]: `repo:${cfg.githubRepo}:environment:${cfg.envName}`,
        },
      });

    // Role 1: release the application (push image, run migration task, roll ECS services).
    const appDeployRole = new iam.Role(this, "AppDeployRole", {
      roleName: `${prefix}-github-app-deploy`,
      description: "GitHub Actions: push image, run migrations, deploy ECS services",
      assumedBy: githubPrincipal(),
      maxSessionDuration: Duration.hours(1),
    });
    repo.grantPullPush(appDeployRole);
    const family = (td: ecs.FargateTaskDefinition) => td.family;
    appDeployRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition"], resources: ["*"] }));
    appDeployRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["ecs:UpdateService", "ecs:DescribeServices"], resources: [webService.serviceArn, workerService.serviceArn] }));
    appDeployRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ecs:RunTask"],
        resources: [this.formatArn({ service: "ecs", resource: "task-definition", resourceName: `${family(migrateTask)}:*` })],
        conditions: { ArnEquals: { "ecs:cluster": cluster.clusterArn } },
      }),
    );
    appDeployRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ecs:DescribeTasks", "ecs:StopTask"],
        resources: [this.formatArn({ service: "ecs", resource: "task", resourceName: `${cluster.clusterName}/*` })],
      }),
    );
    appDeployRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [appTaskRole.roleArn, webTask.obtainExecutionRole().roleArn, workerTask.obtainExecutionRole().roleArn, migrateTask.obtainExecutionRole().roleArn, migrateTask.taskRole.roleArn],
        conditions: { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } },
      }),
    );
    appDeployRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["logs:GetLogEvents", "logs:DescribeLogStreams"], resources: [migrateLogs.logGroupArn, `${migrateLogs.logGroupArn}:*`] }));

    // Role 2: run `cdk deploy`. It can only assume this account's CDK bootstrap roles, which do the real work.
    const infraDeployRole = new iam.Role(this, "InfraDeployRole", {
      roleName: `${prefix}-github-infra-deploy`,
      description: "GitHub Actions: cdk deploy via the CDK bootstrap roles",
      assumedBy: githubPrincipal(),
      maxSessionDuration: Duration.hours(1),
    });
    infraDeployRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*-${this.account}-${this.region}`],
      }),
    );
    infraDeployRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["cloudformation:DescribeStacks"], resources: [this.stackId] }));

    // ---------------------------------------------------------------- outputs
    const out = (id: string, value: string, description: string) => new cdk.CfnOutput(this, id, { value, description });
    out("AppUrl", appUrl, "Public URL");
    out("AlbDnsName", alb.loadBalancerDnsName, "Load balancer");
    out("EcrRepositoryUri", repo.repositoryUri, "Push the image here, tagged with the git SHA");
    out("ClusterName", cluster.clusterName, "ECS cluster");
    out("WebServiceName", webService.serviceName, "ECS web service");
    out("WorkerServiceName", workerService.serviceName, "ECS worker service");
    out("MigrationTaskFamily", migrateTask.family, "aws ecs run-task --task-definition <this>");
    out("PrivateSubnetIds", vpc.selectSubnets(privateSubnets).subnetIds.join(","), "Subnets for run-task");
    out("AppSecurityGroupId", appSg.securityGroupId, "Security group for run-task");
    out("MigrationLogGroup", migrateLogs.logGroupName, "Migration output");
    out("DbSecretArn", dbSecret.secretArn, "Database credentials (Secrets Manager)");
    out("AlarmTopicArn", alarmTopic.topicArn, "Alarm notifications");
    out("AppDeployRoleArn", appDeployRole.roleArn, "GitHub secret/var for the release workflow");
    out("InfraDeployRoleArn", infraDeployRole.roleArn, "GitHub secret/var for the cdk deploy workflow");
  }
}

/** Inline canary: fails (so CloudWatch sees SuccessPercent < 100) unless /api/health answers 200 {status:"ok"}. */
const CANARY_CODE = `
const https = require('https');
exports.handler = async () => {
  const url = process.env.HEALTH_URL;
  await new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('status ' + res.statusCode));
        try { if (JSON.parse(body).status !== 'ok') throw new Error('unhealthy'); } catch (e) { return reject(e); }
        resolve();
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
};
`;
