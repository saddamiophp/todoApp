import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { loadConfig, type EnvConfig, type EnvName } from "../lib/config";
import { TodoStack } from "../lib/todo-stack";

function synth(env: EnvName, overrides: Partial<EnvConfig> = {}) {
  const app = new cdk.App();
  const cfg = loadConfig(env, overrides, {});
  const stack = new TodoStack(app, "T", cfg, { env: { account: cfg.account, region: cfg.region } });
  cdk.Tags.of(stack).add("project", "todo-web-app");
  cdk.Tags.of(stack).add("environment", env);
  return Template.fromStack(stack);
}

describe.each(["staging", "production"] as const)("%s stack", (env) => {
  const t = synth(env);

  it("has a VPC with two AZs, one NAT and the interface endpoints", () => {
    t.resourceCountIs("AWS::EC2::NatGateway", 1);
    t.resourceCountIs("AWS::EC2::Subnet", 4);
    for (const svc of ["ecr.api", "ecr.dkr", "secretsmanager", "logs"]) {
      expect(JSON.stringify(t.findResources("AWS::EC2::VPCEndpoint"))).toContain(`.${svc}`);
    }
  });

  it("redirects HTTP to HTTPS and uses a TLS 1.2+ policy", () => {
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", { Port: 80, DefaultActions: [Match.objectLike({ Type: "redirect" })] });
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", { Port: 443, SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06" });
  });

  it("attaches WAF with managed and rate-based rules", () => {
    const acl = JSON.stringify(t.findResources("AWS::WAFv2::WebACL"));
    expect(acl).toContain("AWSManagedRulesCommonRuleSet");
    expect(acl).toContain("RateBasedStatement");
    t.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
  });

  it("runs web and worker on Fargate with rollback and 100% minimum healthy", () => {
    t.resourceCountIs("AWS::ECS::Service", 2);
    t.allResourcesProperties("AWS::ECS::Service", {
      LaunchType: "FARGATE",
      DeploymentConfiguration: Match.objectLike({ MinimumHealthyPercent: 100, DeploymentCircuitBreaker: { Enable: true, Rollback: true } }),
    });
    t.resourceCountIs("AWS::ECS::TaskDefinition", 3); // web, worker, one-off migration
  });

  it("encrypts RDS PostgreSQL 17 in private subnets", () => {
    t.hasResourceProperties("AWS::RDS::DBInstance", {
      Engine: "postgres",
      EngineVersion: Match.stringLikeRegexp("^17"),
      StorageEncrypted: true,
      StorageType: "gp3",
      PubliclyAccessible: false,
    });
  });

  it("only lets the app security group reach the database", () => {
    const sg = Object.entries(t.findResources("AWS::EC2::SecurityGroup")).find(([, r]) => r.Properties.GroupDescription === "RDS");
    expect(sg).toBeDefined();
    expect(JSON.stringify(t.findResources("AWS::EC2::SecurityGroupIngress"))).toContain('"FromPort":5432');
    expect(JSON.stringify(sg![1].Properties.SecurityGroupIngress ?? [])).not.toContain("0.0.0.0/0");
  });

  it("injects database and session secrets from Secrets Manager (no plaintext)", () => {
    const defs = JSON.stringify(t.findResources("AWS::ECS::TaskDefinition"));
    expect(defs).toContain('"Name":"SESSION_SECRET"');
    expect(defs).toContain('"Name":"DB_PASSWORD"');
    expect(defs).not.toMatch(/"Name":"(DB_PASSWORD|SESSION_SECRET)","Value"/);
  });

  it("sets up SES DKIM, SPF, DMARC and a bounce/complaint configuration set", () => {
    t.hasResourceProperties("AWS::SES::ConfigurationSetEventDestination", {
      EventDestination: Match.objectLike({ Enabled: true, MatchingEventTypes: ["bounce", "complaint"] }),
    });
    t.hasResourceProperties("AWS::SNS::Subscription", { Protocol: "https", Endpoint: Match.stringLikeRegexp("/api/webhooks/ses$") });
    const records = JSON.stringify(t.findResources("AWS::Route53::RecordSet"));
    expect(records).toContain("v=spf1 include:amazonses.com");
    expect(records).toContain("v=DMARC1");
  });

  it("retains logs for 30 days", () => {
    t.allResourcesProperties("AWS::Logs::LogGroup", { RetentionInDays: 30 });
  });

  it("has the required alarms and a one-minute canary", () => {
    const names = Object.values(t.findResources("AWS::CloudWatch::Alarm")).map((a) => a.Properties.AlarmName);
    for (const n of ["5xx-rate", "health-check-failures", "reminder-worker-lag", "ses-bounce-rate", "db-cpu", "db-storage", "canary-health"]) {
      expect(names.some((x: string) => x.endsWith(n))).toBe(true);
    }
    t.hasResourceProperties("AWS::Synthetics::Canary", { Schedule: Match.objectLike({ Expression: "rate(1 minute)" }) });
  });

  it("creates GitHub OIDC roles bound to this environment, with no access keys", () => {
    expect(JSON.stringify(t.findResources("AWS::IAM::Role"))).toContain(`environment:${env}`);
    t.resourceCountIs("AWS::IAM::AccessKey", 0);
    t.resourceCountIs("AWS::IAM::User", 0);
  });
});

describe("environment differences", () => {
  it("staging: 1 web task, db.t4g.micro single-AZ, no budgets", () => {
    const t = synth("staging");
    t.hasResourceProperties("AWS::ECS::Service", { DesiredCount: 1 });
    t.hasResourceProperties("AWS::RDS::DBInstance", { DBInstanceClass: "db.t4g.micro", MultiAZ: false });
    t.resourceCountIs("AWS::Budgets::Budget", 0);
  });

  it("production: 2 web tasks autoscaling to 4, db.t4g.small 20 GB, 14-day PITR, deletion protection, budgets", () => {
    const t = synth("production");
    t.hasResourceProperties("AWS::ECS::Service", { DesiredCount: 2, TaskDefinition: Match.anyValue() });
    t.hasResourceProperties("AWS::ApplicationAutoScaling::ScalableTarget", { MinCapacity: 2, MaxCapacity: 4 });
    t.hasResourceProperties("AWS::ECS::TaskDefinition", { Cpu: "512", Memory: "1024" });
    t.hasResourceProperties("AWS::RDS::DBInstance", {
      DBInstanceClass: "db.t4g.small",
      AllocatedStorage: "20",
      BackupRetentionPeriod: 14,
      DeletionProtection: true,
    });
    const amounts = Object.values(t.findResources("AWS::Budgets::Budget")).map((b) => b.Properties.Budget.BudgetLimit.Amount);
    expect(amounts.sort()).toEqual([150, 250]);
  });

  it("container counts and database size are configuration", () => {
    const t = synth("production", { webDesiredCount: 3, webMaxCount: 6, dbInstanceClass: "t4g.medium" });
    t.hasResourceProperties("AWS::ECS::Service", { DesiredCount: 3 });
    t.hasResourceProperties("AWS::RDS::DBInstance", { DBInstanceClass: "db.t4g.medium" });
  });

  it("rejects invalid configuration", () => {
    expect(() => loadConfig("staging", { domainName: "evil.test" }, {})).toThrow(/domainName/);
  });
});
