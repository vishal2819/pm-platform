# Task 5 — Fresh clone verification (F)

**Context**: Verify that a completely fresh clone of the repository can install, migrate, and pass `schema:check` without manual intervention.

**Requirements**:

1. Choose a temp directory outside the workspace (e.g., `C:\pm-platform-fresh-clone` or `~/pm-platform-fresh-clone`).
2. `git clone <this repo URL>` — but since we're local, use `git clone file:///C:/Users/Visha/Desktop/my_space/pm-platform` (or the actual remote if known; for local, a file:// clone works). Actually, we can't easily use file:// on Windows without a remote; simpler: copy the repo folder to the temp dir via `cp -r` and run from there (preserves .git). Or just `git clone . ../pm-platform-fresh` — but that uses the local .git as a remote.
3. In the fresh clone:
   - `npm ci` (or `npm install` — the repo uses npm workspaces; `npm ci` requires package-lock.json; use `npm install`).
   - `docker compose up -d` (start Postgres).
   - `npm run db:migrate --workspace @pm/api` (migrate the dev DB `pm`).
   - `npm run schema:check --workspace @pm/api` — must pass (exit 0).
   - `npm test` — must pass (32 API + 1 web or whatever the current count).
4. Capture the full terminal output of steps 3-4.
5. Save output to `docs/benchmarks/fresh-clone-verification.txt`.

**Deliverables**:

- `docs/benchmarks/fresh-clone-verification.txt` with full output.
- Ledger note: "Fresh clone verification: PASS" or "FAIL" with details.

**Global constraints**: All gates must pass (lint, format, typecheck, test, build, schema:check, audit, compose config). If any fails, stop and report.
