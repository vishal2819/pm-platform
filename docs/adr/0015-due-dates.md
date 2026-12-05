# 0015 — Due dates: calendar date vs timestamp

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

Tasks have due dates shown as calendar days. "Overdue" drives a board filter and a summary
count, evaluated per organization whose members may sit in different timezones. The column is
also part of a keyset sort and a range filter.

## Options

1. **`date`** — a calendar day with no time.
2. **`timestamptz`** — an instant, displayed in the viewer's timezone.
3. **`timestamp` (no tz)** — wall-clock time with no zone.
4. **`text`** — ISO string.

## Comparison

| Option        | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| `date`        | 5           | 4        | 5       | 5    | 5        | 4     | **4.60** |
| `timestamptz` | 3           | 4        | 4       | 5    | 5        | 3     | 3.85     |
| `text`        | 2           | 4        | 4       | 4    | 5        | 2     | 3.40     |
| `timestamp`   | 2           | 4        | 3       | 5    | 5        | 2     | 3.30     |

`timestamptz` is the "safe default" trap here: it forces a time of day nobody chose. A task due
"Friday" becomes overdue at 00:00 or 23:59 depending on the stored instant and the reader's
zone — two users disagree about whether it is overdue. `text` loses range queries and sorting.

## Decision

**`tasks.due_date date`** and a timezone on the organization settings (`organization_settings.timezone`).

- "Overdue" is `due_date < (now() AT TIME ZONE org.timezone)::date AND completed_at IS NULL`,
  computed in SQL with the organization's timezone passed as a parameter (`:today`), so every
  member of an org agrees. A completed-but-past-due task is not overdue. The `:today` value
  is resolved once before the query by calling `app.org_today($orgId)` and binding the result;
  a correlated subquery form would evaluate per row (confirmed by EXPLAIN in Phase 2).
- Range filters (`dueBefore`, `dueAfter`) are inclusive date comparisons.
- Indexes are partial (`WHERE deleted_at IS NULL AND due_date IS NOT NULL`) because most tasks
  may have no due date.
- The GraphQL `Date` scalar serialises `YYYY-MM-DD`, no timezone suffix — the wire format
  matches the domain.

## Consequences

- **Good:** no timezone ambiguity, no DST edge cases, range queries and sorts are trivial and
  index-friendly.
- **Good:** "Friday" means Friday for everyone in the organization.
- **Good:** A completed-but-past-due task is not overdue (filtered by `completed_at IS NULL`);
  the partial index on `tasks_assignee_due_idx` already carries this condition.
- **Cost:** cannot express "due Friday 5pm". That is a product decision, and the upgrade is
  additive: add `due_at timestamptz` alongside `due_date` and prefer it when present.
- **Cost:** overdue must be computed with the org timezone, not the server's. A missing join to
  settings would make counts wrong at the day boundary; the summary query takes the timezone as
  an explicit parameter and has a test at the boundary.
- **Cost:** users in a different timezone from their organization see the org's day, not their
  own. That is intentional (shared expectations) and documented in the UI copy later.

## When I would revisit this

- Reminders or SLAs by hour → add `due_at timestamptz` (additive, keep `due_date` for display).
- Per-user timezones for overdue → keep org timezone as the default, add a per-user override.
- Recurring tasks → a separate `recurrence` rule that generates `due_date` values.
