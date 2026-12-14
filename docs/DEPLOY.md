# DEPLOY — Truckroll on Vercel + Neon

**Deployed 2026-12-14** at https://truckroll.labintelligence.co, behind the shared password; step 9's checks passed
(see `docs/RELEASE_NOTES.md`). Below is the order of work that got it there, kept as the rebuild recipe. This file was the order of work for Shane to put Truckroll on a public URL for the live gate
(Mon 2026-12-07). It was written by an unattended cloud run on 2026-12-02 that prepared the code and config and did
**not** create any project, database, domain or variable. Every step that touches Vercel or Neon is yours and is
marked **You:**. Decisions behind it: D-81 to D-86 in `docs/truckroll/DECISIONS.md`.

Still true once deployed: synthetic data only (two made-up shops around Muskogee and Tahlequah, fictional
918-555-01xx numbers), no real SMS (approved ETA texts land in the captured-message store, D-05, D-49), no email, and
no paid maps (D-01). Until step 9's checks pass, it is "not deployed"; after them, "deployed behind a shared password".

## The shape

| Piece | Where | What it runs |
|---|---|---|
| The app | Vercel project **truckroll** (repo root, Next.js) | Pages, server actions, the checker, `/api/cron`. Every page behind one shared password (D-82). |
| The solver | Vercel project **truckroll-solver** (same repo, Root Directory `solver`) | `solver/app.py`: FastAPI + OR-Tools, `POST /solve`, `GET /health`. Needs a bearer token (D-81). |
| The database | Neon project **truckroll**, Postgres 17 | Everything the app stores. |

No new account beyond the Vercel and Neon ones you already use. Nothing here needs a paid plan as far as the docs
below say, but see "Needs Shane" at the end.

## Variables

Names only. A value never goes in this repository, a cloud session or CI. Set each for **Production** only.
`VERCEL` and `VERCEL_ENV` are set by Vercel itself.

### App project (`truckroll`)

| Name | Value | Where it comes from | Without it |
|---|---|---|---|
| `DATABASE_URL` | `<Neon owner role, pooled>` | Neon → Connect → the owner role, **pooled** (host has `-pooler`). RLS stays off (D-85), so the app connects as the owner. | The app refuses to start (`Invalid environment: DATABASE_URL`). |
| `AUTH_SECRET` | `<generate: openssl rand -hex 32>` | You. 32+ characters. The **same value** goes in your `.env.hosted` (step 5): the seed seals the demo accounts' TOTP secrets with it. `/demo` sign-in works either way, but a mismatch (or changing it later) leaves those TOTP secrets unreadable; re-run `npm run seed:hosted` with the new value. | Refuses to start. |
| `APP_URL` | `https://<the app's address>` | The Vercel address you settle on in step 3 (origin only, no trailing slash). | Refuses to start. |
| `EMAIL_ENABLED` | `0` | Literal. On Vercel Production the app refuses to start unless email is configured or switched off; Truckroll sends no email. | Refuses to start (`RESEND_API_KEY, EMAIL_FROM`). |
| `SMS_ENABLED` | `0` | Literal. A guard: nothing in Truckroll calls the SMS sender (ETA texts are captured, D-49), and with this set nothing could. | Nothing changes today. |
| `DEMO_MODE` | `1` | Literal. Turns on `/demo`, the only sign-in with email off. | `/demo` is a 404. |
| `DEMO_ACCESS_PASSWORD` | `<you choose; 16+ characters suggested>` | You, and you give it to the people you demo to. Changing it needs a redeploy. | Every page answers 503 (the gate fails closed on Vercel). |
| `CRON_SECRET` | `<generate: openssl rand -hex 16>` | You. 16+ characters. Vercel Cron sends it to `/api/cron` as a bearer. | `/api/cron` answers 401; no nightly reset. |
| `SOLVER_URL` | `https://<the solver project's address>` | Step 4's production address, no trailing path. | **Plan the day** says the planner is unavailable (it falls back to `http://127.0.0.1:7801`). |
| `SOLVER_TOKEN` | `<generate: openssl rand -hex 32>` | You. The **same value** in both projects. | The solver answers 503 (on Vercel) or 401; the board says the planner is unavailable. |
| `TRUCKROLL_DEMO_RESET` | `1` | Literal. The nightly reset of the demo days (D-83). | The seed also makes tomorrow, so from the second day after your last seed the board's "today" is empty. |
| `ANTHROPIC_API_KEY` | optional | Only for DEMO.md stop 12 (Claude-written ETA drafts, D-85). Capped at $1.00/month per demo org by `withBudget`. | Every ETA draft uses the fixed template (D-06). |

Read by the app but **not** set here: `DIRECT_URL` (only migrations use it, and they run from your laptop),
`DATABASE_URL_SYSTEM` and `RLS_MODE` (RLS off, D-85), `RESEND_API_KEY` / `EMAIL_FROM` / `EMAIL_SANDBOX_TO`,
`TWILIO_*` / `SMS_SANDBOX_TO` (no real SMS, D-05), `AI_ENABLED` (the AI kill switch; leave unset), `SHADOW_DATABASE_URL` (CI's migration diff only), `STRIPE_*` (billing removed, D-08), `SSO_*`, `ALLOW_CLOUD_DB` (only for your
laptop's `.env.hosted`), `WEBHOOK_ALLOW_PRIVATE` (refused in production), `NODE_ENV`.

### Solver project (`truckroll-solver`)

| Name | Value | Without it |
|---|---|---|
| `SOLVER_TOKEN` | the same value as the app's | `POST /solve` answers 503 on Vercel (fails closed). |

## Steps, in order

1. **You: merge the PR** "Truckroll: deploy prep for the live gate (no deploy)" once its CI is green. With no Vercel
   project linked yet, merging starts CI and nothing else.
2. **You: create the database (Neon).** New project `truckroll`, Postgres 17, the default database and owner role.
   Pick the region closest to your Vercel functions' region (Vercel's default is Washington, D.C., `iad1`; this run
   did not check your team's setting). Copy two connection strings for the owner role: **pooled** (for the app's
   `DATABASE_URL`) and **direct** (for your laptop's `.env.hosted`).
   - **Check once, in Neon's SQL editor:** `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user;` must
     answer `t`. The RLS policies are on and forced in the migrations, and with `RLS_MODE` unset the app relies on the
     owner bypassing them. If it answers `f`, stop: the app would see no org rows. (The README says Neon's console
     role bypasses; this run could not check.)
3. **You: create the app project (Vercel).** Add New → Project → import `shanelabountyai/truckroll`. Framework
   Next.js, Root Directory the repo root, build command left as is, production branch `main`. Name it `truckroll`
   so the address is predictable (or add your own subdomain, as Turnstile has `turnstile.labintelligence.co`).
   The import starts a first build. With no variables it may fail, and if it builds the pages answer errors (the app
   refuses to start without `DATABASE_URL`, and the gate answers 503 without `DEMO_ACCESS_PASSWORD`). That is
   expected; this run did not see which of the two happens.
4. **You: create the solver project (Vercel).** Add New → Project → import the **same** repo again. Root Directory
   `solver`. Vercel should detect FastAPI (it looks for an `app` instance in `app.py` and reads `pyproject.toml`) and
   Python 3.13 (`solver/.python-version`). Name it `truckroll-solver`.
   - Settings → Variables: `SOLVER_TOKEN` (Production).
   - Settings → **Deployment Protection**: the app calls the solver server to server and cannot pass Vercel's login,
     so the solver's production address must be reachable without one. Either turn Vercel Authentication off for
     this project, or give it a custom domain (custom production domains are outside Standard Protection). The
     bearer token is what guards `POST /solve`. Vercel's page is ambiguous about whether the production
     `*.vercel.app` address is protected under Standard Protection, so check with step 9.1.
   - Settings → Environment Variables: leave "Automatically expose System Environment Variables" on (do the same in
     the app project). The solver and the app's password gate fail closed only when they can see `VERCEL` at runtime;
     with it hidden and a token or password missing, they would be open instead of answering 503.
   - Redeploy after setting the variable (both `vercel.json` files build a Redeploy of the same commit; D-84). In the build log: the dependencies from `pyproject.toml` installing
     (`ortools==9.15.6755` among them). In this sandbox `du -sh` gave 216M for the installed packages (pip and the test extras included); Vercel's documented Python limit
     is 500 MB.
5. **You: migrate and seed from your laptop** (one time; the nightly cron keeps it fresh after that). In your
   `truckroll` folder, on `main` after the merge, with `npm ci` done, create `.env.hosted` (gitignored by `.env.*`):

   ```
   DATABASE_URL=<Neon owner role, direct (no -pooler)>
   DIRECT_URL=<the same direct string>
   ALLOW_CLOUD_DB=1
   AUTH_SECRET=<the same value as the app project's>
   APP_URL=https://<the app's address>
   ```

   Then:

   ```bash
   npm run db:migrate:hosted   # prisma migrate deploy: 27 migrations on a new database
   npm run seed:hosted         # seed-demo (two shops, six demo accounts) then seed-dispatch (the demo days)
   ```

   `seed:hosted` prints the six accounts and, per shop, the fixed day 2026-11-16, yesterday "finished", today and
   tomorrow "to plan". `ALLOW_CLOUD_DB=1` is the cloud-database guard's escape hatch (INV-18); keep it out of
   `.env.local`. Delete `.env.hosted` afterwards if you like; it holds the owner's connection string.
6. **You: set the app's variables** (table above), Production only.
7. **You: deploy the app.** Deployments → the latest → Redeploy (or push any non-doc commit to `main`; the
   `ignoreCommand` skips docs-only commits and every Preview, D-84). The build is `next build`; nothing in it touches
   the database.
8. **You: address in the README.** Once step 9 passes, replace "Not deployed" in the README's "Demo" section with
   the address and "behind a shared password". Never put the password in the repository.
9. **You: smoke checks**, in this order. `$APP`, `$SOLVER` are the two addresses.
   1. Solver: `curl $SOLVER/health` → `{"ok":true}` with no Vercel login page. `curl -X POST $SOLVER/solve -H
      'content-type: application/json' -d '{}'` → 401 (no token; the token is checked before the body). A 503 here
      means the solver project has no `SOLVER_TOKEN`. The first call after a quiet spell may be slow
      (cold start; not measured on Vercel).
   2. App gate: `curl -I $APP/` → 401 with `WWW-Authenticate: Basic`. In a private window, any username and the
      password → the home page.
   3. Health: `$APP/api/health` (with the password) → `{"ok":true}`.
   4. Cron and reset: `curl -H "Authorization: Bearer <CRON_SECRET>" $APP/api/cron` → JSON with
      `"demoReset":{"ran":true,"lines":[…]}` naming both shops' days. Without the header: 401. This call is also the
      on-demand reset (it replaces the seeded days' jobs, plans and ETA texts; accounts and the audit log stay).
   5. `/demo` lists the six accounts. Sign in as `admin@acme.demo.test` → **Acme Studio** → **Dispatch**: today
      shows 24 jobs and 6 technicians. Press **Plan the day**: "Plan saved: 24 stops, 0 unassigned" (or with your
      pin). This is the first call from the app to the deployed solver; if it says the planner is unavailable, check
      `SOLVER_URL`, `SOLVER_TOKEN` in both projects, and step 4's Deployment Protection.
   6. Walk the README's "Demo script" steps 1–8 once, top to bottom (the gate's "one clean end-to-end flow").
10. **You: the nightly reset.** The next morning, read the app's runtime log line `cron.done` and its `demoReset`
    field (Vercel Hobby fires a daily cron somewhere in the scheduled hour: 06:00–06:59 UTC, which is midnight to
    1 a.m. in Chicago in winter).

## Live gate checklist (Mon 2026-12-07)

| Gate item | How to verify it | Covered by |
|---|---|---|
| **Public URL** | Step 9.2: the address answers 401 without the password and the home page with it, from a phone on cellular. | D-82 |
| **Seeded demo path** | Step 9.4 on the morning of the 7th (or the nightly reset's log line): `demoReset.ran: true` with that day as "to plan". Step 9.5: 24 jobs / 6 technicians on today; **Metrics** on yesterday shows 23 done and 1 can't complete. | D-83, D-58 |
| **One clean end-to-end flow** | Step 9.6: README "Demo script" 1–8 on the deployed address (behind the password): pin, Plan the day, the technician's phone, the 10:40 emergency re-plan, ETA texts approved, metrics, Globex sees nothing of Acme's. Note any step that differs from the script. | CI e2e (`e2e/dispatch.spec.ts`) on a laptop-style build; not yet on Vercel |
| **Design implemented** | The navy header and amber mark, blue actions, red emergencies, timeline per technician (D-60, D-61); open the board and My day at phone width (390 px, no sideways scroll; DEMO.md stop 18). | `e2e/design.spec.ts` (axe WCAG 2.1 AA) |
| **README demo script** | README "Demo" points at `docs/DEMO.md` and this file; after step 8 it carries the address. The "Demo script" section's steps match what you saw in 9.6. | This PR (no address yet) |
| **Your click-through** | `docs/DEMO.md` stops **12** (a Claude-written ETA draft: set `ANTHROPIC_API_KEY` in the app project and redeploy, or run it on your laptop; D-85), **13** (Audit log lists each `dispatch.eta_approved`), **17** (`admin@globex.demo.test`: Globex's own board, none of Acme's data). Mark each in DEMO.md. | Not yet clicked through by Shane |

## Rolling back

- **A bad app deploy:** Vercel → Deployments → the last good one → Promote (Instant Rollback). Variables are bound
  per deployment.
- **The solver:** the same, in the solver project. The app needs no change.
- **This PR adds no migration**, so there is nothing to undo in the database.
- **Taking the demo down without deleting anything:** pause both Vercel projects, or remove the app's production
  domain. Removing `DEMO_ACCESS_PASSWORD` is not an off switch that opens nothing: on Vercel the gate then answers
  503 to everyone, which does take it down.
- **Stopping the nightly reset:** unset `TRUCKROLL_DEMO_RESET` and redeploy.
- **Removing everything:** delete the two Vercel projects and the Neon project.

## What this run checked, and what it did not (2026-12-02, cloud sandbox)

Checked here:

- The solver with the token (`uvicorn`, `VERCEL=1`): `/health` 200 without a token; `POST /solve` 401 without or
  with a wrong bearer (and, after the review fix, 401 for an empty body too: `solver/tests/test_auth.py`), 200 with the right one in 66 ms on fixture `03-demo-day`, and the same bytes as the open
  laptop solver; with `VERCEL=1` and no token, 503.
- A local production build of the app with `VERCEL=1`, `DEMO_ACCESS_PASSWORD`, `DEMO_MODE=1`, `CRON_SECRET` and
  `TRUCKROLL_DEMO_RESET=1` against Postgres 16: `/`, `/demo` and `/api/health` 401 without the password and 200 with
  it; `/api/cron` 401 without its bearer and, with it, `demoReset.ran: true` and both shops' days reseeded.
- The whole vitest suite and the Playwright e2e (25/25) with `src/proxy.ts` in place, gate open off Vercel.

Not checked, because this run has no Vercel or Neon access and must not:

- Anything on Vercel: that the solver project is detected as FastAPI and builds within the Python size limit, its
  cold start, the Deployment Protection behaviour on its `*.vercel.app` address, the cron firing, `proxy.ts` on
  Vercel's runtime.
- Anything on Neon: `rolbypassrls` for the owner role, the pooler with the dispatch advisory locks (D-28), latency.
- `prisma migrate deploy` itself (the engine download is blocked here, D-12; CI runs it on Postgres 17).

Docs read on 2026-12-02 for these steps: [Vercel FastAPI](https://vercel.com/docs/frameworks/backend/fastapi),
[Vercel Python runtime](https://vercel.com/docs/functions/runtimes/python),
[Python bundle limit 500 MB](https://vercel.com/changelog/python-vercel-functions-bundle-size-limit-increased-to-500mb),
[Deployment Protection](https://vercel.com/docs/deployment-protection),
[Cron jobs](https://vercel.com/docs/cron-jobs) and [their limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

## Needs Shane

- **Plan check.** Two Vercel projects and one Neon project. Vercel's docs list the Python 500 MB limit and a
  once-a-day cron for Hobby, but the bundle-limit changelog does not say which plans it covers, and this run did not
  look up Hobby's terms of use or either provider's prices. Confirm your plan fits before step 3.
- **The password.** Decide how a hiring manager gets `DEMO_ACCESS_PASSWORD`; it must not be written in the repo.
- **Stop 12** needs an Anthropic key in the app project if you want it on the deployed address (D-85).
