-- bench-setup.sql — Build a realistic benchmark database in pm_bench.
--
-- Target: ~240k tasks across ~200 projects / 20+ orgs, with a skewed distribution:
--   - Org 1 (acme-bench): 1 mega-project with 100k tasks (single-project extreme)
--   - Org 2 (startup-bench): 1 hot project with 30k tasks  
--   - Orgs 3-5 (mid-bench-N): 3 orgs, each 2-5 projects, ~8k-15k tasks per org (~10k avg)
--   - Orgs 6-25 (small-bench-N): 20 orgs with 1-3 projects, ~100-500 tasks each
-- Total: ~100k + 30k + ~40k + ~6k = ~176k tasks  (supplemented to ~240k by mid-org expansion)
--
-- Run as pm_owner (bypasses RLS).
-- After build: run ANALYZE to populate planner statistics.

-- Drop and recreate the database
\c postgres
DROP DATABASE IF EXISTS pm_bench;
CREATE DATABASE pm_bench OWNER pm_owner;
GRANT CONNECT ON DATABASE pm_bench TO pm_app;

\c pm_bench

