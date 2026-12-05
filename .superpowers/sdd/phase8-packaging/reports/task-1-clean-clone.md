# Task 1 report — clean-clone quickstart verification

Date: 2026-12-06. All commands below were run in a throwaway clone; no output is reconstructed.

## Clone

- `git clone --no-hardlinks . C:\Users\Visha\AppData\Local\Temp\opencode\pm-clean-20261206-001632`
- `git rev-parse HEAD` in the clone: `84ad360ff2882c3eed242ba2bb61aaad10d7beae` (= `84ad360`, the
  Phase 7 commit). Clone worktree clean at start (`git status --porcelain` printed nothing).
- `node -v` = v24.13.0, `npm -v` = 11.6.2 (inside `engines: >=22.15.0 <25`).

## Install

- `npm ci` — exit 0, `added 367 packages, and audited 370 packages in 16s`,
  `found 0 vulnerabilities`. Lockfile untouched (`git status` clean afterwards).
- `.env` copied from `.env.example`; only the four DB URLs changed to
  `pm_clean` / `pm_clean_test` (app + owner roles). JWT/cursor/port values kept as shipped.

## Database bootstrap

User's `pm` / `pm_test` were not touched. Fresh DBs created as superuser:

```
CREATE DATABASE pm_clean OWNER pm_owner;
CREATE DATABASE pm_clean_test OWNER pm_owner;
```

Then, because `ALTER DEFAULT PRIVILEGES` is database-scoped and `infra/db/init/01-roles.sql` only
ran for `pm`/`pm_test`, the equivalent bootstrap was replayed inside each new DB (public schema
owner, `CONNECT` for `pm_app`, `USAGE` on public, default table/sequence grants for `pm_owner`'s
future objects). Both statements blocks returned `ALTER SCHEMA` / `GRANT` /
`ALTER DEFAULT PRIVILEGES` with no errors.

## Migrate + seed

`npm run db:migrate` — exit 0:

```
Applied 0001_init.sql ... Applied 0008_grant_pm_app_on_tables.sql   (8 files, in order)
```

`npm run db:seed` — exit 0:

```
Seeded Acme Corp: 2100 tasks.
Seeded Globex: 220 tasks.
Seeded Initech: 80 tasks.
Seed complete: 3 organizations, 13 users, 3 projects, 2400 tasks.
```

Seed counts read back with psql against `pm_clean` (not `pm`):

```
orgs=3 users=13 projects=3 tasks=2400 acme_tasks=2100
```

Matches the brief's expectation (3 orgs, 13 users, 2,400 tasks, acme 2,100).

## Gates (all in the clone, all exit 0)

| command | exit | final line observed |
| --- | ---: | --- |
| `npm run lint` | 0 | `eslint . --max-warnings 0` produced no findings |
| `npm run format:check` | 0 | `All matched files use Prettier code style!` |
| `npm run typecheck` | 0 | api + web `tsc --noEmit`, no errors |
| `npm test` | 0 | api `Test Files 22 passed (22) / Tests 228 passed (228)`; web `Test Files 5 passed (5) / Tests 17 passed (17)` |
| `npm run build` | 0 | `✓ built in 450ms` (vite chunk-size warning only) |
| `npm run schema:check` | 0 | `part1/schema.sql matches the migrations.` |
| `npm audit --omit=dev --audit-level=high` | 0 | `found 0 vulnerabilities` |
| `docker compose config --quiet` | 0 | (no output) |

## Benchmark

`npm run bench -- --quick` in the clone, `.env` pointing at `pm_clean` (so `MIGRATION_DATABASE_URL`
was present for the dataset guard). Exit 0. Proof-of-path only; numbers are not publication data.

First scenario table rows:

```
| board-page | 5 | 22.10 | 25.14 | 27738 | 13.0 | 9.0 |
| board-page-2 | 5 | 14.99 | 21.06 | 27827 | 13.0 | 9.0 |
```

Last lines:

```
| concurrency | reqs | throughput req/s | p50 ms | p95 ms |
| 1 | 50 | 73.92 | 13.16 | 15.32 |
MEASURED — single machine (win32 10.0.26200 (x64), Node v24.13.0), environment-scoped.
```

Run artifacts (`docs/benchmarks/results/phase6-<ts>.json|.md`) were written inside the clone only
and removed with it; the main tree's committed benchmarks were not modified.

## Quickstart audit vs reality

| Item | Result |
| --- | --- |
| README repo map paths | all 11 listed paths exist, plus every linked doc (`docs/benchmarks/phase6-results.md`, `part3/RFC-...md`, `SECURITY.md`, `docs/FUTURE_WORK.md`) |
| package scripts | every script named in README exists at root and in the workspaces; bench flags `--quick`, `--concurrency` are parsed by `apps/api/scripts/bench/run.ts` |
| `.env.example` | covers every env var the API validates (`JWT_SECRET`, `CURSOR_HMAC_SECRET`, `WEB_ORIGIN`, cost/rate limits, four DB URLs) |
| seeded personas | `owner@acme.test`, `admin@acme.test`, `member@acme.test` present, as README claims |
| Node range | `engines >=22.15.0 <25`; README says "Node 24" (in range). No mismatch found |
| `npm install` (README) | works in a fresh clone and leaves `package-lock.json` byte-identical; `npm ci` is not required for the documented path |
| Postgres readiness | **defect** — see below |

### Defect found and fixed

`README.md` quickstart ran `docker compose up -d` then `npm run db:migrate` immediately. On a fresh
volume the entrypoint init script that creates `pm`/`pm_owner`/`pm_app` runs *after* `up -d`
returns. Measured with a throwaway `postgres:18.7-alpine` container using the repo's
`infra/db/init` volume:

- immediate `psql` at t=0.5 s: `connection to server on socket ... failed: No such file or directory`
- `pm` database exists at t=1.7 s
- with the repo's healthcheck shape (`pg_isready -U postgres -d postgres`, interval 5 s): healthy at t=5.4 s

Running the clone's `npm run db:migrate` right after starting such a container exits 1 with
`Error: Connection terminated unexpectedly`. That is the documented first-run path, so this is a
packaging defect, not a local fluke.

Fix (main working tree, `README.md:22`):

```diff
-docker compose up -d
+docker compose up -d --wait   # waits for Postgres; first run creates the roles/databases
```

`--wait` is supported by the installed Compose (v5.7.1) and the container only reports healthy
after the init scripts have finished (verified above). `npx prettier --check README.md` and the
full `npm run format:check` pass in the main tree after the edit.

### Non-blocking observations (no change made)

- `.env.example:29-31` still says "see docs/adr/0007-authentication.md once Phase 4 lands"; Phase 4
  has landed. Comment-only staleness with no run impact — left for the Task 2 docs audit.
- README's `npm install` is not the lockfile-exact `npm ci`, but it does not break or dirty a fresh
  clone, so it was not changed.
- `npm run dev` could not be smoke-tested end-to-end here because this machine already runs the
  user's own dev servers on 4000 and 5173. The clone's API alone was started on `PORT=4100` and
  logged `API ready at http://localhost:4100/graphql`, answering an anonymous query with the
  designed `UNAUTHENTICATED` error; Vite 8.4.1 also started from the clone (`ready in 239ms`).
  Both workspace dev scripts were invoked by `concurrently`, so the quickstart command shape is
  correct; a reviewer on free ports gets the documented 4000/5173.

## Cleanup

- `DROP DATABASE pm_clean; DROP DATABASE pm_clean_test;` — both dropped; remaining databases:
  `pm,pm_test`.
- Temp clone directory removed (`Test-Path` false afterwards); no stray containers
  (`docker ps` shows only `pm-postgres`).
- User data intact: `select count(*) from tasks` in `pm` = **2400**.
- Main tree `git status --porcelain`: `M .gitignore` (pre-existing, untouched), `M README.md`
  (the fix), `?? .superpowers/sdd/phase8-packaging/` (these notes). Nothing committed.

## Concerns

- The clean-DB run needed the manual grant bootstrap described above; that is expected from
  database-scoped default privileges, not a repo defect, but a fresh volume is the only path where
  `infra/db/init` does the grant automatically.
- The web dev server is pinned (`strictPort: true`, port 5173); on a machine where 5173 is taken,
  `npm run dev` fails. Not fixed — it is a deliberate single-port dev setup, not a packaging bug.
