# Todo Web App

Next.js 16 (App Router, `output: standalone`) + React 19, TypeScript 5 strict, Tailwind CSS 4, Radix UI,
TanStack Query 5, React Hook Form + Zod 4, Drizzle ORM (postgres.js) on PostgreSQL 17, pino, argon2,
SES (AWS SDK v3), React Email, Recharts. Node.js 24, pnpm 10.

## Local setup

```bash
nvm use                      # Node 24 (.nvmrc)
corepack enable              # pnpm 10 via packageManager
pnpm install
cp .env.example .env         # no real secrets; edit as needed
docker compose up -d         # PostgreSQL 17 (host port 5442) + MailHog (SMTP 1025, UI http://localhost:8025)
pnpm db:migrate
pnpm dev                     # http://localhost:3000, check /api/health
```

## Scripts

| Script                               | Purpose                                                       |
| ------------------------------------ | ------------------------------------------------------------- |
| `pnpm dev` / `build` / `start`       | Next.js dev server / production build / start                 |
| `pnpm worker`                        | Run the background worker locally (`build:worker` bundles it) |
| `pnpm lint` / `format` / `typecheck` | ESLint 9 / Prettier / `tsc --noEmit`                          |
| `pnpm test`                          | Vitest unit tests (`tests/unit`)                              |
| `pnpm test:integration`              | Vitest + Testcontainers PostgreSQL (needs Docker)             |
| `pnpm test:e2e`                      | Playwright + axe-core (`tests/e2e`)                           |
| `pnpm db:generate` / `db:migrate`    | drizzle-kit migration generation / apply                      |

## First admin (REQ-055)

After `pnpm db:migrate`, create or promote the first admin by email (needs `DATABASE_URL`):

```bash
# Promote an existing user (keeps their password; also verifies and activates them)
pnpm create-admin person@example.com
# Create a new, already verified admin (password 8-128 chars; env var keeps it out of shell history)
ADMIN_PASSWORD='a long passphrase' pnpm create-admin person@example.com
```

The script writes a `grant_admin` audit entry. Admins then manage roles in the app at `/admin/users`.
Set `INTERNAL_EMAIL_DOMAINS` to exclude staff/test domains from the dashboard at `/admin`.
Metric definitions are documented in `src/modules/stats/service.ts`.

Every schema change must be a committed drizzle-kit migration (`pnpm db:generate`, then commit `drizzle/`).
The first migration enables the `citext` extension (case-insensitive `users.email`).

## CI pipeline

`.github/workflows/ci.yml` runs on every pull request (and on pushes to `main`). The `CI gate` job aggregates all
jobs and is the single required status check on `main`.

| Job                | Local equivalent                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint               | `pnpm lint`                                                                                                                                                         |
| Typecheck          | `pnpm typecheck`                                                                                                                                                    |
| Unit tests         | `pnpm test`                                                                                                                                                         |
| Integration tests  | `pnpm test:integration` (Testcontainers starts PostgreSQL 17; Docker required)                                                                                      |
| Build              | `pnpm build && pnpm build:worker`                                                                                                                                   |
| E2E + axe          | `docker compose up -d && pnpm db:migrate && pnpm exec playwright install && pnpm test:e2e` (projects: chromium, firefox, webkit, iphone-13; add `--project=<name>`) |
| Dependency audit   | `pnpm audit --audit-level high`                                                                                                                                     |
| Secret scan        | `gitleaks git --redact .` ([install gitleaks](https://github.com/gitleaks/gitleaks))                                                                                |
| Docker image build | `docker build -t todo .` (`node:24-bookworm-slim`)                                                                                                                  |
| ZAP baseline       | build and start the app, then `docker run -t --network host ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t http://localhost:3000`                                |
| CDK synth/diff     | `cd infra && pnpm exec cdk synth` (no-op until `infra/cdk.json` exists)                                                                                             |

**Branch protection.** Run `scripts/protect-main.sh [owner/repo]` once as a repo admin: requires the `CI gate` check
(branch up to date), one approving review, no direct pushes, force pushes or deletions, admins included.
A pull request with a failing check shows as unmergeable.

**AWS access is OIDC only.** No AWS keys are stored in GitHub. Jobs that need AWS use `id-token: write` and
`aws-actions/configure-aws-credentials` with a role ARN held in the repository variable `AWS_CDK_DIFF_ROLE_ARN`
(a variable, not a secret). The role's trust policy must allow `token.actions.githubusercontent.com` for this repository.

**Dependabot** opens weekly update PRs for npm and GitHub Actions (`.github/dependabot.yml`).

## Docker

One image, two roles: `docker build -t todo .`; `docker run todo` (web, default) or `docker run todo worker`.

## Layout

| Path                                                 | Contents                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| `src/app`                                            | Routes, pages, `api/*` route handlers (`api/health`)                  |
| `src/modules/{auth,tasks,admin,notifications,stats}` | Feature code: services, schemas, data access                          |
| `src/db`                                             | Drizzle schema (`schema.ts`) and client                               |
| `src/worker`                                         | Background worker entry                                               |
| `src/emails`                                         | React Email templates                                                 |
| `src/lib`                                            | Shared helpers: `config`, `auth`, `client-ip`, `validation`, `logger` |
| `scripts`, `infra`, `tests`, `.github/workflows`     | Tooling, AWS infra, tests, CI                                         |
| `drizzle/`                                           | Committed migrations                                                  |

## Security conventions

- **SEC-006 versions:** Next.js and React are pinned to patched releases. Minimum safe versions: **Next.js >= 16.5.3**,
  **React / react-dom >= 19.3.1**. Do not downgrade. Every route handler and server component that needs a user must call
  `requireUser()` / `requireAdmin()` from `src/lib/auth.ts`; never rely on middleware alone. Avoid Server Actions unless needed.
- **SEC-001 request schemas:** build them with `requestSchema({...})` (`src/lib/validation.ts`, a `.strict()` Zod object with an
  explicit allow-list). Map validated fields to columns by hand; never spread a request body into Drizzle `.set()` / `.values()`.
- **SEC-003:** all absolute links use `absoluteUrl()` (from `APP_BASE_URL`); never build links from request headers.
- **SEC-004:** use `getClientIp()` (`src/lib/client-ip.ts`): right-most `X-Forwarded-For` entry added by the ALB (`TRUSTED_PROXY_COUNT=1`).
- **Config:** `src/lib/config.ts` reads secrets from env (filled from AWS Secrets Manager) and fails fast listing missing settings.
