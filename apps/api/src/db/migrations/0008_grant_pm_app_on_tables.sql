-- 0008_grant_pm_app_on_tables.sql — Grant table permissions to pm_app
--
-- The migrations create tables as pm_owner, but pm_app needs explicit GRANTs
-- on all tenant tables for RLS policies to be evaluated. Without these,
-- pm_app gets "permission denied for table" errors before RLS even applies.
--
-- Exception: schema_migrations must remain DML-restricted for pm_app (SEC-3).
-- Only GRANT SELECT on that table.

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pm_app;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM pm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pm_app;