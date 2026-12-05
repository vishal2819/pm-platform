# SDD ledger — plan: .superpowers/sdd/phase6-benchmarks/plan.md

BASE commit: b306ee1

## Rulings

- Continue on `master` — phases 0–4 are committed there, the Phase 5 web tree is a parallel
  effort, and a worktree would duplicate the running Docker/test setup. Cost if wrong:
  benchmark commits sit on the same branch as the web work.
- No reachable formal spec beyond `docs/PLAN.md` Phase 6 row and A2/A9; exit gate is the
  authority. Rulings here are provisional against the RFC (Phase 7) needs.
- Task 1 surfaced two real `created_at` cursor defects (bad signature + microsecond loop).
  Fix production first (Task 1b) and remove the harness workaround before publishing numbers;
  publishing with a workaround would hide a broken page-2 path. Cost if wrong: one extra
  fix task before the benchmark doc.

## Environment notes

- Local `pm` DB was empty; seeded with `npm run db:seed` → 2,400 tasks total, 2,100 in the
  acme project (guard target met). `npm run db:migrate` reports a checksum mismatch on
  `0007_fix_accept_invitation.sql` for this pre-existing local DB; `pm_test` is clean and all
  gates pass. Not a code defect — a fresh clone migrates from scratch.

## Completed

- **Task 2 — execute and publish results (DONE).**
  - `docs/benchmarks/results/phase6-20261205-234710-827.{json,md}` — full run
    (`npm run bench`, warmup 3 / 20 iterations / c=1), exit 0.
  - `docs/benchmarks/results/phase6-20261205-234727-839.{json,md}` — quick run + sweep
    (`npm run bench -- --quick --concurrency 1,10,25`), exit 0.
  - `docs/benchmarks/phase6-results.md` published; `docs/PROGRESS.md`, `docs/FUTURE_WORK.md`,
    `README.md` updated. Report: `reports/task-2-report.md`.
  - Numbers (full-run JSON): board-page p50 18.84 / p95 24.77 ms, 27,738 B, 13 stmts / 9
    SELECTs per request; board-page-2 19.73 / 22.84; board-filtered 17.85 / 19.40;
    task-summary 15.62 / 25.61, 1,118 B; one traversal 21 pages, 362.72 ms, 1,164,119 B,
    273/189 stmts/selects. Quick sweep: 60.26 / 169.49 / 167.80 req/s at c=1/10/25.
  - Harness unchanged; no defects surfaced this task. Gates all exit 0.

## Tasks

1. Benchmark harness (script + stats + scenarios + query count + JSON/Markdown output + test) — implemented, workaround removed after 1b, review in flight
1b. Fix `created_at` task cursor defects (signature mismatch + microsecond loop) — implemented, reviewed (`APPROVE WITH FIXES`), fixes folded into 1c
1c. Cursor correctness completion: due_date test, mode-tagged task cursors, typed keyset cast, dead helper, same text-key fix for comments/activity/projects/memberships — implemented, reviewed; final fixes in flight (cursor v2 + ADR 0018/0019, deterministic test dates, HMAC mode-binding tests)
2. Execute and publish results (full run + quick repeatability, results doc, docs updates) — done; artifacts `phase6-20261205-234710-827` (full) and `phase6-20261205-234727-839` (quick + sweep), both exit 0

Review findings deliberately not actioned: `cursor_key` runtime guard (the traversal tests fail loudly if the alias drifts); re-export of `MembershipCursorRow` (nothing imports it; inferred from the method).
