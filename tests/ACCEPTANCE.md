# Acceptance traceability (FAC-51)

Every acceptance criterion of every **must** requirement (plus REQ-051, should) in the approved baseline, with the automated test that proves it. Criteria that cannot be proven by this suite name the later step that does.

Keys are the approved baseline keys (REQ-037…). Test comments and `describe` titles in `tests/integration` use the older SRD keys (approved key = SRD key + 36, e.g. SRD REQ-001 = REQ-037).

**Legend.** `I:` Vitest integration (`tests/integration`), `U:` Vitest unit (`tests/unit`), `E:` Playwright e2e (`tests/e2e`, run on Chromium, Firefox, WebKit; `tasks.spec.ts` also on iPhone 13). Machine check: `node scripts/acceptance-report.mjs` fails if a referenced test file or title is missing and writes `acceptance-report.md`.

## Wording deviations (reported, not blocking)

| REQ     | Criterion text                                          | Behaviour                                                 | Reason                                                                                                                                               |
| ------- | ------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| REQ-039 | Wrong credentials show 'Email or password is incorrect' | Shows 'Incorrect email or password' (same for both cases) | Copy only. The criterion's intent (identical message for both cases) is tested.                                                                      |
| REQ-039 | Disabled account sees 'This account has been disabled'  | Shows the same generic 'Incorrect email or password'      | Security decision (no account-state oracle). Tests assert the generic message and that login is blocked. Needs approver confirmation of the wording. |

## Functional requirements

### REQ-037 Sign up

- New email + valid password creates unverified account, shows 'Check your email': I: `REQ-001 sign-up › creates an unverified account…`; E: `auth.spec › sign up → verify → …`
- Existing email in any letter case: one account, neutral message: I: `treats email case-insensitively…`; I: `SEC-002 …signing up with a verified email…`; `db.test › applies migrations and treats email case-insensitively`
- Password <8 or >128 rejected inline before request, and by the API: E: `acceptance.spec › sign-up validates the password length in the browser…` (asserts zero requests); I: `validates input with per-field errors (400)`
- Time zone from the browser, fallback America/New_York: I: `creates an unverified account, stores the browser time zone…`, `falls back to America/New_York…`

### REQ-038 Email verification

- Unverified user sees 'Verify your email', task APIs return 403: I: `unverified users get 403 on task APIs…`, `tasks › access › rejects unverified accounts with 403`
- Valid link verifies, signs in, opens empty list: I: `verify link signs the user in…`; E: `auth.spec › sign up → verify …`
- Expired / used / tampered link shows an error and offers resend: I: `rejects an expired link (24 h)`, `…is single use`; E: `acceptance.spec › every public screen…` (tampered link error + way forward)
- Resend limit 3/h; new link invalidates older: I: `resend: new link invalidates the old one; 4th resend in an hour is 429`; I: `verification token lifetime is 24 h and only a SHA-256 hash is stored`

### REQ-039 Log in / out

- Verified user logs in; session survives restart: E: `acceptance.spec › a session survives a browser restart…` (persistent 30-day HttpOnly cookie, restored in a fresh context); I: `logs in with a server-side session, 30-day sliding expiry…`
- Same generic error for wrong email and wrong password: I: `gives the same generic error…`; E: `auth.spec` (see deviation table)
- Log out deletes server session; old cookie gets 401 and redirect: E: `acceptance.spec › a session survives…` (401 from API, redirect from page); I: `logs in … and logs out`
- Disabled account cannot log in: I: `blocks disabled accounts with the same generic error`; E: `acceptance.spec › admin actions work with the keyboard; a disabled user…` (see deviation table)
- 30-day idle expiry: I: `logs in with a server-side session, 30-day sliding expiry…`; `worker.test › cleanup` purges expired sessions

### REQ-040 Password reset

- Identical confirmation for known and unknown email: I: `REQ-004 › answers identically for known and unknown emails`
- Valid link sets new password, old one stops working: I: `reset link is single use (1 h), changes the password…`; E: `auth.spec` (full reset flow)
- Single use, expires after 1 h: I: `reset link is single use…`, `rejects an expired reset link…`
- All other sessions end after reset: I: `…ends ALL sessions and signs in`
- 5 per hour per email and per IP: I: `rate limits reset requests: 6th per email in an hour is 429`. Per-IP counting uses the shared limiter proven in `rate limits login per IP across different emails…`.

### REQ-041 Add a task

- Enter adds within 100 ms, field cleared and focused: E: `tasks.spec › add, complete, reopen, views…` (row present synchronously, focus asserted on desktop)
- Empty / whitespace title not added: I: `does not add an empty or whitespace-only title`
- Title >500 chars rejected inline: I: `accepts a 500-character title and rejects 501…`, `measures the title length after trimming`
- Failed save shows 'Not saved' + Retry: E: `tasks.spec › failed add shows Not saved + Retry…`
- Added in Today gets today's date: E: `tasks.spec › add, complete…` ("Adding while in Today sets today's date"); I: `Today …`

### REQ-042 Due date and time

- Set, change, clear date and optional time: I: `GET/PATCH /api/tasks/:id › edits title, notes, due date/time…`, `clearing the due date also clears the time`, `can clear only the time…`; E: `tasks.spec › detail panel…`
- Displayed in profile zone: E: `tasks.spec › add, complete…`; U: `task-time.test`
- Zone change changes today/overdue, not stored values: I: `Today follows the profile time zone…`, `changing the profile time zone recomputes remind_at…`; U: `changing the zone changes overdue…`
- Overdue marked with text: I: `marks open tasks overdue…`; E: `tasks.spec › add, complete…`

### REQ-043 Detail panel

- Open on click, Escape/Close returns focus to the task: E: `tasks.spec › detail panel…`; `acceptance.spec › task list works with the keyboard alone`
- Autosave, 'Saved' within 2 s: E: `tasks.spec › detail panel…`, `acceptance.spec › task list works with the keyboard alone`
- Empty title restored with message: E: `tasks.spec › detail panel…`; I: `does not allow clearing the title and keeps the old one`
- Notes plain text, line breaks kept: E: `tasks.spec › detail panel…`

### REQ-044 Complete and reopen

- One-click complete leaves All and Today: I: `completing moves a task out of All and Today into Completed…`; E: `tasks.spec › add, complete, reopen…`
- Completed ordered newest first: I: `Completed: only completed tasks, most recently completed first`
- Reopen restores details and views: I: `reopening returns the task to All and Today with its original details…`
- Completion cancels reminder: I: `cancels the pending reminder on completion`; `worker.test › is cancelled by complete, delete…`

### REQ-045 Delete and undo

- Immediate removal, Undo toast for 8 s: E: `tasks.spec › delete shows an announced, keyboard-reachable Undo toast…`
- Undo restores identical task: I: `restore brings the task back exactly as it was…`
- Not shown elsewhere, purged within 25 h: I: `removes the task from every view…`, `cannot restore after the 24 h window and the purge removes expired…`; `worker.test › cleanup`
- Toast announced and keyboard reachable: E: `tasks.spec › delete shows…`, `acceptance.spec › task list works with the keyboard alone`

### REQ-046 Views

- All, Today, Completed contents and order: I: `GET /api/tasks?view= (REQ-010)` (all seven tests)
- View in URL and survives reload: E: `tasks.spec › add, complete, reopen, views with counts, URL state…`

### REQ-047 Saved to account, any device

- Second device sees changes within 60 s / on focus: E: `tasks.spec › a second browser context sees changes within 60 s`
- Storage cleared then sign in shows tasks, no loss on restart: E: `acceptance.spec › a session survives a browser restart…` (new context, same account); data lives in PostgreSQL only (I: `db.test`). Deploy-time no-loss is verified at staging acceptance (REQ-069 pipeline).
- Complete/edit/delete reflected on other device: E: `tasks.spec › a second browser context…`

### REQ-048 Reminders

- Timed reminder within 2 min after due time: I: `worker.test › sends a timed reminder at the due time, not before, and only once`; `reports reminder lag`
- Date-only at 09:00 local, incl. DST: I: `reminds date-only tasks at 09:00 local, including on a spring-forward day`, `handles a timed task inside the spring-forward gap and a fall-back day`; U: `task-time.test` (UTC−10 … UTC+14, spring-forward gap, fall-back overlap)
- Reschedule on due-date change; cancel on complete, delete, off: I: `is cancelled by complete, delete, toggle-off and due-date change`, `re-arms the reminder when a sent task's due date changes`; `tasks › recomputes remind_at and re-arms…`
- At most one reminder per due time, also across restarts: I: `never double-sends when two workers run concurrently`, `retries after a failed send, still exactly once`
- Not for disabled accounts or reminders off: I: `skips users with reminders off, disabled users, suppressed and unverified addresses`

### REQ-049 Empty, loading, error states

- Distinct empty states with add field: E: `tasks.spec › add, complete, reopen, views…`, `delete shows…`
- Skeleton after 300 ms: E: `tasks.spec › failed add shows Not saved + Retry; load errors, skeleton…`
- API unreachable → error with working Retry: same test
- Inline, announced validation errors: E: `acceptance.spec › sign-up validates the password length…` (aria-invalid, alert); `auth.spec`

### REQ-050 Responsive layout

- No horizontal scroll at 320/375/768/1280/1920: E: `acceptance.spec › every public screen…` (all public screens, all five widths); `tasks.spec` (task list, detail panel); `settings.spec`; `admin.spec`
- Touch targets ≥44×44 on phones: E: `tasks.spec` (`smallTargets`, iPhone 13 project)
- Detail panel sheet <768 px, side panel ≥768 px: E: `tasks.spec › detail panel…`
- Passes on iPhone 13 and desktop: E: `iphone-13` project runs `tasks.spec`; Chromium/Firefox/WebKit desktop run everything

### REQ-051 Account settings (should)

- Searchable zone list, Today updates: E: `settings.spec › settings: profile, time zone banner…`; I: `settings.test › changes the time zone…`
- Browser-zone mismatch banner, dismissible: E: `settings.spec`
- Reminders off stops reminders: I: `settings.test › changes the time zone and the reminder preference`; `worker.test › skips users with reminders off`
- Password change needs current password, ends other sessions: I: `settings.test › POST /api/me/password` (all five tests); E: `settings.spec`

### REQ-052 Usage events

- One event row per action with user id and UTC time: I: `admin.test › writes exactly one event per task action…`, `tasks › product events`, `auth › records user_logged_in…`
- No titles, notes, passwords, tokens: I: `never stores task titles, notes, passwords or tokens in properties`; U: `sanitizeProperties`
- app_opened once per user per UTC day: I: `records app_opened at most once per user per UTC day, even across processes`
- Events anonymised on user delete: I: `delete needs the exact email, removes the account data and keeps events anonymised`

### REQ-053 Admin dashboard

- Admin-only; others 404 page / 403 API: I: `REQ-018 access control › returns 403 from every admin endpoint…`; E: `admin.spec › non-admins see no admin UI…`
- Metrics match SQL definitions: I: `computes sign-ups, verification, DAU/WAU/MAU, tasks, activation and retention`, `is available to admins over the API with a default 30-day range`; U: `admin-stats.test`
- Under 3 s with 1,000 users / 200,000 events; ≤5 min stale: **Later: performance step (REQ-061 load test)**. Staleness: metrics are computed per request (no cache), asserted by the API test above.

### REQ-054 User management

- Search by part of email, 25 per page: I: `shows the required columns, searches by part of an email and pages by 25…`; E: `admin.spec`
- Disable ends sessions, blocks login until enabled: I: `disable ends sessions, blocks login and reminders; enable restores access`; E: `acceptance.spec › admin actions work with the keyboard…`
- Delete by typing email, removes all data: I: `delete needs the exact email, removes the account data…`
- List and detail never show task content: I: user-list test above; `admin.test` response scan
- Own row: no disable/delete, API rejects: I: `an admin cannot disable, delete or change the role of their own account`

### REQ-055 Roles and audit

- Documented command creates/promotes first admin: I: `create-admin promotes an existing user or creates a verified admin`; E: `admin.spec`, `acceptance.spec` use `pnpm create-admin`
- Non-admins 403 and no admin navigation: I: `returns 403 from every admin endpoint…`; E: `admin.spec`
- Audit entry per disable/enable/delete/role change: I: `grants and removes the admin role, audits each change…`; `disable ends sessions…`; `delete needs…`
- Audit log newest first, append-only: I: `…lists newest first, is append-only`; E: `admin.spec`

### REQ-056 Account email

- Arrives in Gmail/Outlook within 1 min, passes SPF/DKIM/DMARC: **Later: staging acceptance (needs verified SES domain; `email.test` proves SMTP delivery only)**
- HTML + text, no tracking pixels: U: `email-templates.test › renders html + text with no external images or pixels`
- Hard bounces and complaints suppress further mail: I: `email.test › it.each(…)` (bounce/complaint types), `does not suppress on a soft bounce`, `rejects forged, unsigned and wrong-topic notifications`; `worker.test` suppressed skip; U: `sns.test`
- Reminder email has settings link: U: `email-templates.test › reminder includes manage-settings link in both parts`

## Non-functional requirements

### REQ-057 Passwords and sessions

- Argon2id password hashes, hashed session/email tokens: I: `creates an unverified account… hashes the password with Argon2id`, `verification token… only a SHA-256 hash is stored`, `records user_logged_in and never logs/stores the raw session token`
- Cookie flags HttpOnly, Secure, SameSite=Lax: I: `logs in with a server-side session…` (flags asserted); E: `acceptance.spec › a session survives…` (HttpOnly, Lax, 30-day expiry). `Secure` is set only over HTTPS in production, verified at staging acceptance.
- Foreign Origin → 403: I: `rejects state-changing requests from another or missing Origin with 403`; `tasks › access`, `settings.test › rejects cross-origin state changes`
- Security headers on HTML: E: `auth.spec › security headers are present on HTML pages` (CSP frame-ancestors, HSTS, nosniff)
- ZAP baseline: **Later: security step (CI `zap` job)**

### REQ-058 Isolation

- A gets 404 for B's task (read, edit, complete, reopen, delete, restore): I: `data isolation › user A gets 404 reading, editing…`, `answers identically for another user's task and for a task that does not exist`
- Every query filters by owner: I: `TaskRepository filters every query by owner`
- List endpoints return only the caller's tasks: I: `list endpoints and counts return only the caller's tasks`, `the open-task cap is per user`
- Admin responses contain no task titles or notes: I: `admin.test` user list/detail test (asserts no task content)

### REQ-059 Encryption and secrets

- HTTP→HTTPS, TLS ≥1.2: **Later: operations step (ALB listener policy in CDK) and staging acceptance**
- RDS and snapshots KMS-encrypted; DB reachable only from private subnets: **Later: operations step (CDK review/synth) and staging acceptance**
- No secrets in repo or image: **Later: security step (CI `secret-scan` + `docker` jobs)**; HSTS header tested above

### REQ-060 Abuse protection

- 11th login in 15 min → 429 + Retry-After: I: `rate limits login: 11th attempt per email is 429 with Retry-After; forged X-Forwarded-For does not reset`; per IP: `rate limits login per IP across different emails…`
- Invalid fields → 400 with field errors, nothing saved: I: `validates input with per-field errors (400)`, `validates dates and times and saves nothing on error`, `rejects unknown and server-owned fields (SEC-001)`, `settings.test › rejects invalid time zones…`
- Body >100 KB → 413: I: `rejects bodies over 100 KB with 413 (declared and undeclared length)`; `tasks › rejects malformed JSON with 400 and bodies over 100 KB with 413`
- > 10,000 open tasks → clear error: I: `10,000 open-task cap › refuses the 10,001st open task…`, `also applies to reopening and restoring`
- Also covered: sign-up and general API limits (`rate limits sign-up…`, `rate limits general API use…`)

### REQ-061 Performance

All four criteria: **Later: performance step** (k6 load test at 20 rps and 100 users, Lighthouse mobile LCP, bundle budget). Optimistic-update speed (100 ms) is asserted in E: `tasks.spec › add, complete, reopen…`.

### REQ-062 Availability and recovery

All four criteria: **Later: operations step and staging acceptance** (uptime check, rolling restart, PITR restore drill, deploy health).

### REQ-063 Privacy

- Sign-up links to Privacy and Terms, reachable logged out: E: `auth.spec › privacy and terms placeholder pages are linked from the footer`; `acceptance.spec › every public screen…` (both pages, axe)
- No third-party scripts or pixels: U: `email-templates.test` (emails); **Later: security step** for production network inspection
- Logs free of passwords, tokens, titles, notes: I: `records user_logged_in and never logs/stores the raw session token`, `never stores task titles…`; full-run log review is **Later: security step**
- US AWS region: **Later: operations step (CDK review)**

### REQ-064 Accessibility

- axe: no serious/critical violations on every screen: E: `acceptance.spec › every public screen…` (login, sign-up, forgot, reset, verify, check-email, privacy, terms); `tasks.spec` (list, detail panel, empty states); `settings.spec`; `admin.spec` (dashboard, users, detail, audit log); `acceptance.spec` after admin actions. Shared helper `expectNoAxeViolations` fails on serious and critical.
- Keyboard-only add, edit, complete, reopen, delete, undo, switch view, admin actions: E: `acceptance.spec › task list works with the keyboard alone…`, `admin actions work with the keyboard…`
- Contrast 4.5:1 / 3:1: E: axe `color-contrast` rule inside the checks above (desktop and iPhone 13). Contrast of states axe cannot reach is covered by the manual pass.
- VoiceOver / NVDA manual pass: **Later: staging acceptance (manual)**

### REQ-065 Browsers and devices

- Suite passes in Chromium, Firefox, WebKit: E: all projects in `playwright.config.ts`; CI matrix job `e2e`
- Real iPhone and Android smoke test: **Later: staging acceptance (manual)**
- Old browsers see a readable message: E: `tasks.spec › unsupported old browsers see a readable message`
- Remaining criteria listed under REQ-065 in the baseline (JSON logs with request id, alarms, log retention, load test, budget alerts, CDK drift/tags, pipeline gates, rollback, schedule, sign-in, scope, stack) belong to REQ-066…REQ-073: **Later: operations, performance and staging acceptance steps**. Stack and scope items with tests here: U: `config.test › requestSchema`; the sign-up and log-in screens offer only email and password (E: `auth.spec`); there is no share endpoint (no route exists under `src/app/api`).

## Defects found and fixed in this step

| REQ               | Defect                                                                                                                                                                   | Fix                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| REQ-037           | Sign-up and reset forms sent a request for passwords outside 8–128 characters; the inline check ran only after the API answered                                          | Client check in `src/components/auth/shared.tsx` and `forms.tsx`; e2e asserts zero requests |
| REQ-054 / REQ-053 | Admin user list and detail counts (`taskCount`, `lastActiveAt`, open and completed tasks) resolved the sub-select's own `id` instead of `users.id`, so counts were wrong | Qualified column in `src/modules/admin/service.ts`; integration tests updated               |

## Open items

- Wording decisions for REQ-039 (see top table): approver to confirm the generic copy for wrong credentials and disabled accounts.
- Items marked **Later** are not automatable in this step and remain open until those steps report.
