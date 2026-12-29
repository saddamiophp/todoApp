# infra: AWS CDK (TypeScript) for staging and production

Two stacks, `TodoStaging` and `TodoProduction`, built from the same `TodoStack` class (`lib/todo-stack.ts`) with
different configuration (`lib/config.ts`). They implement SRD 5.1, 6.1 and 6.2 (REQ-068; infrastructure parts of
REQ-059, 062, 063, 066, 067, 069). The app ships as **one Docker image** run as `web`, `worker` or `migrate`
(`docker-entrypoint.sh`).

| | Staging | Production |
|---|---|---|
| Web tasks | 1 (0.5 vCPU / 1 GB) | 2 across 2 AZs, autoscaling to 4 on CPU 60% |
| Worker tasks | 1 | 1 |
| Database | RDS PostgreSQL 17, `db.t4g.micro`, single-AZ | `db.t4g.small`, 20 GB gp3, 14-day PITR, deletion protection |
| Budgets | none | alerts at US$150 and US$250 per month |

Common to both: VPC in us-east-1 (public subnets for the ALB and NAT, private subnets for ECS and RDS, 2 AZs, one NAT
gateway, VPC endpoints for ECR, Secrets Manager, CloudWatch Logs and S3), ALB with ACM certificate (HTTP redirects to
HTTPS, TLS 1.2+ policy), AWS WAF (AWS managed rule sets plus rate-based rules), Route 53 records, ECS Fargate with
rolling deploys (minimum healthy 100%, circuit breaker with rollback), a one-off migration task definition, KMS-encrypted
RDS reachable only from the app security group, Secrets Manager for database credentials and `SESSION_SECRET`, SES
domain identity (DKIM, SPF, DMARC, custom MAIL FROM) with a configuration set that publishes bounces and complaints to
SNS and on to `/api/webhooks/ses`, 30-day CloudWatch Logs, alarms and a one-minute Synthetics canary emailing via SNS,
and GitHub OIDC deploy roles (no long-lived keys). Every resource is tagged `project=todo-web-app` and `environment`.

## Alarms (all email the `alarmEmails` through one SNS topic)

| Alarm | Condition |
|---|---|
| `5xx-rate` | ALB + target 5xx over 2% of requests for 5 consecutive minutes |
| `health-check-failures` | any unhealthy web target for 3 minutes |
| `reminder-worker-lag` | `ReminderLagSeconds` over 300 (EMF metric from the worker) |
| `worker-heartbeat-missing` | no `WorkerHeartbeat` for 5 minutes |
| `ses-bounce-rate` | `Reputation.BounceRate` over 0.04 |
| `db-cpu` / `db-storage` | CPU over 80% for 15 min / under 20% storage free |
| `canary-health` | canary on `/api/health` (every minute) fails 3 times in a row |

## Configuration

Defaults live in `lib/config.ts`. Override in the `todo` block of `cdk.json` or on the command line:

```sh
npm run synth -- -c production='{"webDesiredCount":3,"webMaxCount":6,"dbInstanceClass":"t4g.medium"}'
```

Container counts (`webDesiredCount`, `webMaxCount`, `workerCount`), sizes (`webCpu`, `webMemoryMiB`, `worker*`),
database size (`dbInstanceClass`, `dbAllocatedStorageGiB`, `dbMultiAz`, `dbBackupRetentionDays`) are all configuration.

**Values you must set before deploying (open questions O1-O3, O6; placeholders are used so synth passes):**

| Key | Meaning |
|---|---|
| `domainName`, `emailFrom` | e.g. `todo.example.com` / `no-reply@todo.example.com` (staging: its own subdomain) |
| `hostedZoneId`, `hostedZoneName` | existing public Route 53 zone that contains the domain |
| `alarmEmails` | alarm and budget recipients |
| `githubRepo` | `owner/repo` allowed to assume the deploy roles |
| `account` | defaults to the account of the credentials running `cdk` |
| `createGithubOidcProvider` | see below |

## Deploy both stacks from an empty AWS account

Prerequisites: Node.js 24, AWS credentials with administrator rights for the one-time bootstrap, a public Route 53
hosted zone for the domain, Docker.

1. **Install and check:** `cd infra && npm ci && npm run typecheck && npm test && npm run synth`.
2. **Configure** the values above in `cdk.json` (`"todo": {"staging": {...}, "production": {...}}`).
3. **Bootstrap CDK** once per account and region: `npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1`.
4. **Deploy staging with no tasks yet.** The ECR repository is created by the stack, and the services need an image,
   so start them at zero:
   `npx cdk deploy TodoStaging -c staging='{"webDesiredCount":0,"webMaxCount":0,"workerCount":0}'`
   (set `webMaxCount` to 0 only for this step). Certificate validation records are created automatically, so the first
   deploy waits a few minutes for ACM.
5. **Build and push the image** (use the `EcrRepositoryUri` output; tags are immutable, use the git SHA):
   ```sh
   aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <ECR_URI_HOST>
   docker build -t <EcrRepositoryUri>:<sha> .  && docker push <EcrRepositoryUri>:<sha>
   ```
6. **Run migrations**, then **start the services** with that tag:
   ```sh
   aws ecs run-task --cluster <ClusterName> --launch-type FARGATE --task-definition todo-staging-migrate \
     --network-configuration "awsvpcConfiguration={subnets=[<PrivateSubnetIds>],securityGroups=[<AppSecurityGroupId>]}"
   npx cdk deploy TodoStaging -c staging='{"imageTag":"<sha>"}'
   ```
   Read the migration result in the `MigrationLogGroup` log group. Run migrations before the services start, because
   the app expects the schema.
7. **Confirm emails.** Each alarm recipient receives an SNS "confirm subscription" email and must click it. The SES
   feedback subscription (`/api/webhooks/ses`) is confirmed automatically by the app once it is running. If the app was
   not reachable when SNS tried, re-create the subscription: `aws sns subscribe` with the `https` protocol, or redeploy.
8. **SES:** DKIM, SPF, MAIL FROM and DMARC records are created in Route 53. A new account starts in the SES sandbox:
   request production access in the console before launch (staging can stay in the sandbox with verified recipients).
9. **Production:** repeat steps 4-7 with `TodoProduction` (`-c production=...`). Budget alerts and the deletion-protected
   database are only in production. Budget emails need no confirmation.
10. **First admin and release flow:** see the application README. Afterwards releases go through GitHub Actions.

### GitHub OIDC roles

Each stack creates two roles, trusted only for jobs that run in the GitHub **environment** with the same name
(`repo:<githubRepo>:environment:staging|production`), so production deploys inherit the manual approval gate:

* `todo-<env>-github-app-deploy`: push images to this stack's ECR repository, register task definitions, update the two
  services, run the migration task, read its logs, `iam:PassRole` for the task roles only.
* `todo-<env>-github-infra-deploy`: may only assume this account's CDK bootstrap roles to run `cdk deploy`.

The IAM OIDC provider exists once per account. By default `staging` creates it and `production` assumes it exists
(shared account, open question O2), so **deploy staging first**. With separate accounts set
`createGithubOidcProvider: true` for production. Use the role ARNs from the stack outputs in the workflow
(`aws-actions/configure-aws-credentials` with `role-to-assume`, `permissions: id-token: write`).

## Notes and limits

* `RemovalPolicy`: in production the database, KMS key, secrets, ECR repository and log groups are retained, the stack
  has termination protection and the database takes a final snapshot. Staging data is destroyed with the stack.
* The WAF rate limits (100 requests per 5 minutes per IP on `/api/auth/`, 2,000 on everything) are starting points;
  adjust in `lib/todo-stack.ts` after load testing.
* AWS Budgets are account-wide (not filtered by tag) because cost-allocation tags must be activated by a billing admin.
* The task definitions receive `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` from Secrets Manager;
  `docker-entrypoint.sh` builds `DATABASE_URL` (with `sslmode=require`) at start. Staging and production workers write
  metrics to separate namespaces (`TodoApp/Worker/<env>`, set through `METRICS_NAMESPACE`).
* Nothing has been deployed by this step. `cdk synth` for both stacks and the unit tests (`npm test`) run without AWS
  credentials.
