/**
 * Per-environment configuration. Everything an operator may want to change without editing
 * stack code is here and can be overridden from the CLI, e.g.
 *   cdk deploy TodoProduction -c production='{"webDesiredCount":3,"dbInstanceClass":"t4g.medium"}'
 * or by editing the "todo" block in cdk.json. (REQ-068, SRD 6.1)
 */
export type EnvName = "staging" | "production";

export interface EnvConfig {
  envName: EnvName;
  /** AWS account id. Defaults to CDK_DEFAULT_ACCOUNT (the credentials used to run cdk). */
  account?: string;
  region: string;
  /** Exactly two AZs (SRD 6.2). Defaults to <region>a and <region>b. */
  availabilityZones?: string[];

  /** Public host name of the app, e.g. todo.example.com (staging: staging.todo.example.com). */
  domainName: string;
  /** Existing public Route 53 hosted zone that contains domainName. */
  hostedZoneId: string;
  hostedZoneName: string;
  /** Sender address used by the app (EMAIL_FROM). Must be on domainName. */
  emailFrom: string;
  /** DMARC aggregate-report mailbox (rua). Optional. */
  dmarcReportEmail?: string;
  dmarcPolicy: "none" | "quarantine" | "reject";

  /** Recipients of alarm and budget emails (O6). Each must confirm the SNS subscription email. */
  alarmEmails: string[];

  /** ECR image tag deployed by `cdk deploy`. CI normally rolls out a git SHA via ECS instead. */
  imageTag: string;
  webDesiredCount: number;
  webMaxCount: number;
  webCpu: number;
  webMemoryMiB: number;
  workerCount: number;
  workerCpu: number;
  workerMemoryMiB: number;

  /** RDS instance size without the "db." prefix, e.g. "t4g.small". */
  dbInstanceClass: string;
  dbMultiAz: boolean;
  dbAllocatedStorageGiB: number;
  dbBackupRetentionDays: number;
  dbDeletionProtection: boolean;

  /** GitHub repository allowed to assume the deploy roles, "owner/repo" (O3). */
  githubRepo: string;
  /** The OIDC provider exists once per AWS account: only one stack per account may create it. */
  createGithubOidcProvider: boolean;

  /** Monthly USD budget alert thresholds. Empty = no budgets (staging). */
  budgetUsdThresholds: number[];
  /** Comma-separated staff/test email domains excluded from dashboard metrics. */
  internalEmailDomains: string;
  /** Hard-protect against `cdk destroy` (CloudFormation termination protection + retained data). */
  protectData: boolean;
}

const common = {
  region: "us-east-1",
  domainName: "todo.example.com",
  hostedZoneId: "Z0000000000000EXAMPLE",
  hostedZoneName: "example.com",
  emailFrom: "no-reply@todo.example.com",
  dmarcPolicy: "quarantine" as const,
  alarmEmails: ["alerts@example.com"],
  imageTag: "latest",
  webCpu: 512,
  webMemoryMiB: 1024,
  workerCount: 1,
  workerCpu: 256,
  workerMemoryMiB: 512,
  githubRepo: "example-org/todo-web-app",
  internalEmailDomains: "",
};

const defaults: Record<EnvName, EnvConfig> = {
  staging: {
    ...common,
    envName: "staging",
    domainName: "staging.todo.example.com",
    emailFrom: "no-reply@staging.todo.example.com",
    dmarcPolicy: "none",
    webDesiredCount: 1,
    webMaxCount: 1,
    dbInstanceClass: "t4g.micro",
    dbMultiAz: false,
    dbAllocatedStorageGiB: 20,
    dbBackupRetentionDays: 7,
    dbDeletionProtection: false,
    createGithubOidcProvider: true,
    budgetUsdThresholds: [],
    protectData: false,
  },
  production: {
    ...common,
    envName: "production",
    webDesiredCount: 2,
    webMaxCount: 4,
    dbInstanceClass: "t4g.small",
    dbMultiAz: false,
    dbAllocatedStorageGiB: 20,
    dbBackupRetentionDays: 14,
    dbDeletionProtection: true,
    // Staging and production share one account by default (open question O2): staging owns the provider.
    createGithubOidcProvider: false,
    budgetUsdThresholds: [150, 250],
    protectData: true,
  },
};

/** Defaults < "todo" block in cdk.json < `-c <env>='{...}'`. */
export function loadConfig(
  envName: EnvName,
  overrides: Partial<EnvConfig> | undefined,
  env: NodeJS.ProcessEnv = process.env,
): EnvConfig {
  const cfg: EnvConfig = { ...defaults[envName], ...(overrides ?? {}), envName };
  cfg.availabilityZones ??= [`${cfg.region}a`, `${cfg.region}b`];
  cfg.account ??= env.CDK_DEFAULT_ACCOUNT ?? "123456789012";
  validate(cfg);
  return cfg;
}

function validate(c: EnvConfig) {
  const bad: string[] = [];
  if (c.availabilityZones?.length !== 2) bad.push("availabilityZones must list exactly 2 zones");
  if (!c.domainName.endsWith(c.hostedZoneName)) bad.push("domainName must be inside hostedZoneName");
  if (!c.emailFrom.endsWith(`@${c.domainName}`)) bad.push("emailFrom must be an address @domainName");
  if (c.alarmEmails.length === 0) bad.push("alarmEmails needs at least one address");
  if (c.webMaxCount < c.webDesiredCount) bad.push("webMaxCount must be >= webDesiredCount");
  if (c.dbBackupRetentionDays < 1 || c.dbBackupRetentionDays > 35) bad.push("dbBackupRetentionDays must be 1-35");
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.githubRepo)) bad.push("githubRepo must be owner/repo");
  if (bad.length) throw new Error(`Invalid ${c.envName} configuration: ${bad.join("; ")}`);
}
