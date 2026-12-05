# Part 1.3 — My Analysis (scaffold)

> SCAFFOLD ONLY. Headings and guiding questions. Final 500–750 words go here later.
> Inputs: `part1/AI_CRITIQUE.md` (the AI critique) + my own reading of schema/ADRs/migrations.

## 1. Where I agree with the critique, and why

- Walk through each finding I accept (N-x, C-x, S-x, SEC-x, I-x). For each: state the
  agreement in one sentence + the piece of evidence that makes me accept it (a probe output,
  an ADR line, a policy/DDL clause). Which findings do I accept _at their severity_?
- Which "sound" items did I independently confirm, and which did I trust on faith?

## 2. Where I disagree, and why

- Which findings do I downgrade / reject / consider out of scope? For each: the concrete
  reason (wrong root cause, threat model not in play, cost outweighs benefit, ADR already
  defers it deliberately).
- Severity calibration: does the critique overweight any item? (e.g., a "High" that is
  really a Phase 6 number, or a "Critical" that blocks nothing at current scope.)
- Did the critique misattribute a finding to the wrong layer (schema vs service vs doc)?

## 3. What the critique missed

- Gaps I found on my own reading that are absent from AI_CRITIQUE.md, or that it got
  wrong. Candidate list below (items G1–G8) — keep the ones that survive my own
  re-verification, drop the rest, and say which survived and with what evidence.
- Anything the _assignment brief_ itself requires that neither the schema nor the critique
  addresses?

## 4. What I would fix first, and why

- My own top-3 (not the critique's top-5): what ships the most value per unit of risk, and
  what has to land before Phase 4 resolvers can be written correctly?
- Ordering constraints between the fixes (e.g., which findings share one migration train)?
- What I explicitly would _not_ fix now, and the one-line justification for deferring each.

## 5. Trade-offs I'm accepting

- For each accepted trade-off: what is being given up, what breaks when (the trigger
  condition), and where is it written down (ADR / FUTURE_WORK / this analysis)?

## Candidate gaps the critique may have missed or gotten wrong

### G1 — `enforce_last_owner` serializes all owner-role changes on one row

The trigger takes `FOR UPDATE` on the `organizations` row for _any_ owner-role demotion or
owner-row delete. Concurrent admin operations that touch owner rows (ownership transfer,
last-owner guard) queue on that single row.
**Evidence needed:** two concurrent role-change transactions as `pm_owner` against the same
org; `pg_locks` / wait-event capture showing the second blocks on the org row; or an
EXPLAIN/lock analysis of the trigger body. Verdict I need: is the contention window
actually measurable at invitation-volume, or theoretical?

### G2 — Root cause of S-1 may be wrong (INCLUDE semantics vs planner cost)

The critique says the overdue seq scan is because `completed_at` is unindexed and `due_date`
is INCLUDE-only. But INCLUDE columns _are_ stored and filterable in an index-only scan (just
not skippable). The planner may have chosen seq scan on pure cost, not on column
availability. If that's true, an index that only adds `completed_at` to the INCLUDE list
might fix S-1 without a new index.
**Evidence needed:** scratch table at ~240k rows, EXPLAIN (ANALYZE, BUFFERS) comparing
(a) current `tasks_summary_idx`, (b) `INCLUDE (+ completed_at)`, (c) the proposed
`tasks_overdue_idx` partial key index; confirm which plan actually wins and why.

### G3 — Trigram case-sensitivity: the critique's "sound" list may be over-claiming

`similarity('Mobile','mobile')=1` proves pg_trgm lowercases trigrams, i.e. the GIN index is
case-insensitive. The critique flags ILIKE-only as I-5, but its _sound_ items and the TECH
DOC describe the index as simply "serving the title search". If the Phase 4 repository
writes `lower(title) LIKE`, the index is bypassed (expression mismatch) and search degrades
to seq scan at scale — a silent perf regression the critique's index analysis doesn't
predict.
**Evidence needed:** `enable_seqscan=off` plan comparison of `title ILIKE '%x%'` vs
`lower(title) LIKE '%x%'` on a ≥100k-row scratch table; confirm which one the GIN admits.

### G4 — `users.email` is self-updatable while invitations are email-keyed

`users_update_self` lets a user change their own email (only the global unique constraint
stops squatting a live one). Invitations are keyed by email and have **no FK to `users`**
(deliberate, anti-enumeration). A user can change email to an address with a pending
invitation in some org; whether the later acceptance binds to _them_ or to the invited
address depends on the (unwritten) accept flow's user-resolution rule.
**Evidence needed:** the Phase 4 accept contract (doesn't exist yet → check ADR 0007/0008
text); a seeded scenario: user A changes email to B's invited address, acceptance runs,
inspect `memberships.user_id`.

### G5 — `ROWS 10` planner hint is wrong for multi-org power users

`app.current_org_ids()` carries `ROWS 10` — true for the 1–3-org seed, false for a user in
500 orgs; the planner's selectivity for every tenant predicate is then off by ~50×.
The critique dropped this entirely.
**Evidence needed:** seed one user into N=500 memberships on a scratch DB; EXPLAIN
(ANALYZE) a tenant-scoped query with estimates vs actuals; check whether the hash-subplan
cost or any tenant scan plan degrades measurably.

### G6 — Unbounded JSONB in `activity_log.old_value/new_value`

No size CHECK on either jsonb column; a field change with a 20,000-char `description`
old/new value writes a ~40KB audit row. No cap means a bulk edit (or a bug that dumps the
whole row into `new_value`) is a storage amplifier that the append-only retention policy
then keeps forever (pairs with S-4 partitioning).
**Evidence needed:** `pg_constraint` scan of `activity_log` for size constraints (expect
none); the Zod action vocabulary validator (Phase 4, check whether it caps value sizes);
a written value of `char_length(description)` through the trigger path.

### G7 — Archived projects are never filtered anywhere

`projects.archived_at` exists, `archiveProject` sets it, but no query surface in
`schema.graphql` excludes archived projects (no `archived` filter input; `taskSummary`
"across the caller's projects" presumably includes archived ones), and no index or partial
predicate serves the live-vs-archived split.
**Evidence needed:** grep `schema.graphql` for `archivedAt` usage in queries/filters;
decide product semantics; then measure the cost of `WHERE projects.archived_at IS NULL`
joins at 100× if the feature is kept.

### G8 — `overdue` day-boundary correctness depends on server clock + org tz

`app.org_today(org)` = `now() AT TIME ZONE org.tz` — correct by construction _if the server
clock is right_; there is no per-tenant "today" caching and no boundary test in the schema
artifact itself. At 100× a clock-skewed node makes "overdue" flip for an entire tenant for
a window.
**Evidence needed:** unit boundary tests for `org_today` (mocked `now()`, DST edges:
tz where local 00:30 doesn't exist); check the seed's `organization_settings.timezone`
values; confirm whether the doc's "test at the boundary" actually exists yet.
