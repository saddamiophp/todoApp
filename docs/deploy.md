# Deploying staging and production (REQ-068, REQ-069)

Pipeline: `.github/workflows/ci.yml` (PR + main) -> `.github/workflows/deploy.yml` (runs after CI succeeds on `main`).

```
merge to main -> CI green -> staging: build image once (tag = git SHA) -> push to ECR -> migrate (one-off ECS task)
  -> ECS rolling deploy -> smoke tests -> OWASP ZAP baseline -> production (waits for required reviewer)
  -> same image pushed to the production ECR repo -> migrate -> rolling deploy -> smoke tests
```

Rolling deploys keep 100% healthy tasks and use the ECS deployment circuit breaker with rollback (set by CDK);
`scripts/deploy/ecs-deploy.sh` fails the job if the services end up on a different task definition than the one rolled out.

## One-time setup (needs a human with AWS admin and GitHub admin rights)

1. **Inputs (open questions O1-O3, O6):** AWS account id, public Route 53 hosted zone + staging/production domains, alarm
   emails, GitHub `owner/repo`. Put them in `infra/cdk.json` under `todo.staging` / `todo.production`
   (see `infra/README.md`, "Configuration").
2. **Deploy staging** (staging first: it creates the account's GitHub OIDC provider). From `infra/`, with admin credentials:
   ```sh
   npm ci && npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1
   npx cdk deploy TodoStaging -c staging='{"webDesiredCount":0,"webMaxCount":0,"workerCount":0}'
   ```
   All resources carry the tags `project=todo-web-app` and `environment=staging`.
3. **Create the GitHub environments** `staging` and `production` (Settings > Environments). On `production` add a
   **required reviewer** (a named person) and restrict deployment branches to `main`.
4. **Set environment variables** on each environment from the stack outputs
   (`aws cloudformation describe-stacks --stack-name TodoStaging --query 'Stacks[0].Outputs'`):

   | Variable | Stack output |
   |---|---|
   | `AWS_ROLE_ARN` | `AppDeployRoleArn` |
   | `AWS_REGION` | `us-east-1` |
   | `ECR_REPOSITORY` | `EcrRepositoryUri` |
   | `ECS_CLUSTER` | `ClusterName` |
   | `WEB_SERVICE` / `WORKER_SERVICE` | `WebServiceName` / `WorkerServiceName` |
   | `MIGRATE_FAMILY` | `MigrationTaskFamily` |
   | `PRIVATE_SUBNETS` / `APP_SECURITY_GROUP` | `PrivateSubnetIds` / `AppSecurityGroupId` |
   | `APP_URL` | `AppUrl` |

   These are identifiers, not secrets. No AWS keys are stored anywhere: the roles trust only GitHub OIDC jobs in the matching
   environment.
5. **First image:** run **Actions > Deploy > Run workflow** with `target=staging`, `sha=<a commit on main>`, `migrate=on`.
   The image is built, pushed and migrated; with zero tasks the rolling step has nothing to wait for. Then scale up on that image:
   `npx cdk deploy TodoStaging -c staging='{"imageTag":"<sha>"}'`. After that every merge to `main` deploys automatically.
   Any later manual `cdk deploy` must pass the currently deployed SHA as `imageTag`, or it resets the services to `latest`.
6. Repeat 2-5 for `TodoProduction` when production is wanted (its first deploy also needs a `sha`).
7. Optional: set repository variable `AWS_CDK_DIFF_ROLE_ARN` so CI runs `cdk diff`.

## SES (REQ-059, REQ-056)

The CDK stack creates the domain identity with DKIM, SPF, custom MAIL FROM and DMARC records in Route 53.

1. After `cdk deploy`, verify in the SES console (or `aws sesv2 get-email-identity --email-identity <domain>`) that
   `VerifiedForSendingStatus`, DKIM and MAIL FROM are `SUCCESS`; check the DNS records with `dig TXT _dmarc.<domain>`.
2. **Request production access** (SES console > Account dashboard > Request production access, or
   `aws sesv2 put-account-details --production-access-enabled --mail-type TRANSACTIONAL --website-url <APP_URL> --use-case-description "..." --contact-language EN`).
   Record the case id and status in the task comment. Until it is granted, staging can only send to verified addresses:
   verify the test inbox addresses with `aws sesv2 create-email-identity --email-identity <addr>`.
3. Test: sign up on the staging URL with a verified test inbox, confirm the verification email arrives and reset works.

## Rollback

Images are tagged with the git SHA and tags are immutable, so every released version stays in ECR (the repository keeps
recent images) and a rollback is a redeploy of the previous SHA:

1. Find the previous good SHA: the previous successful **Deploy** run for that environment (Actions > Deploy), or
   `aws ecs describe-task-definition --task-definition <WEB_SERVICE task def>` and read the image tag of the prior revision.
2. **Actions > Deploy > Run workflow**: `target=<staging|production>`, `sha=<previous SHA>`, `migrate=off`.
   Production rollbacks still need the reviewer's approval. The job reuses the image already in ECR and rolls it out with
   the same rolling deploy and smoke tests (typically 5-10 minutes).
3. **Emergency (no CI):** `aws ecs update-service --cluster <c> --service <svc> --task-definition <previous task definition ARN>`
   for the web and worker services.
4. Database: migrations are forward-only and are written to be backward compatible with the previous release
   (expand/contract), so rolling the app back does not roll the schema back. If a migration itself is the problem, restore from
   the RDS point-in-time backup (production: 14 days) into a new instance and cut over; this needs a human decision.

The ECS circuit breaker already rolls a failing rolling deploy back automatically; the workflow then fails.
