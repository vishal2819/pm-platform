# Task 1 — clean-clone quickstart verification

## Goal

Prove the repository runs from a fresh clone at HEAD, using only committed files and the
documented README quickstart, without disturbing the working tree.

## Steps

1. Create a temp clone outside the repo, e.g.
   `git clone --no-hardlinks . "$env:TEMP/opencode/pm-clean-<timestamp>"`.
   Record the HEAD sha cloned.
2. Create fresh databases `pm_clean` and `pm_clean_test` in the running Postgres container
   (owner role). Do not modify the user's `pm` / `pm_test`.
3. In the clone: `npm ci` (lockfile only), copy `.env.example` to `.env`, set the two database
   URLs to the clean DBs, keep the example JWT/cursor values. Run `npm run db:migrate`,
   `npm run db:seed`.
4. Verify the seed counts (3 orgs, 2,400 tasks; acme project 2,100) with psql.
5. Run the full gate set in the clone: lint, format:check, typecheck, test, build, schema:check,
   prod audit, `docker compose config`. Report real final lines.
6. Run `npm run bench -- --quick` in the clone against the clean seeded DB to prove the
   benchmark path works from a fresh install (report exit code + first/last table lines; do not
   treat these numbers as publication data).
7. Compare the README quickstart, `.env.example` and package scripts against reality. Fix only
   genuine packaging defects (missing env var, wrong command, broken link) in the real working
   tree, not the clone.
8. Tear down: drop the two databases, remove the temp clone. Report what was removed.

## Report

Write `.superpowers/sdd/phase8-packaging/reports/task-1-clean-clone.md` with: clone sha, install
outcome, DB setup, seed counts, gate lines, bench exit, README/env discrepancies and their fixes,
cleanup. Return status, fixes, evidence, concerns.

## Constraints

- No feature work, no dependency changes.
- Do not touch the main repo's databases, working-tree files unrelated to packaging, or
  `.gitignore`.
- Do not commit.
