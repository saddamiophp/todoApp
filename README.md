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

Every schema change must be a committed drizzle-kit migration (`pnpm db:generate`, then commit `drizzle/`).
The first migration enables the `citext` extension (case-insensitive `users.email`).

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
