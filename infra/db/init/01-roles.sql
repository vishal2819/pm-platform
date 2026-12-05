-- Dev/test bootstrap only. Production roles are provisioned out of band.
-- Runs once, on an empty data directory (docker compose down -v to re-run).
--
-- Two roles, deliberately separated:
--   pm_owner  owns the schema and runs migrations.
--   pm_app    owns nothing and cannot bypass RLS. The API connects as this role,
--             which is what makes row-level security actually apply.

CREATE ROLE pm_owner LOGIN PASSWORD 'pm_owner' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE pm_app LOGIN PASSWORD 'pm_app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

CREATE DATABASE pm OWNER pm_owner;
CREATE DATABASE pm_test OWNER pm_owner;

\connect pm
ALTER SCHEMA public OWNER TO pm_owner;
GRANT CONNECT ON DATABASE pm TO pm_app;
GRANT USAGE ON SCHEMA public TO pm_app;
-- Applied to every table pm_owner creates from now on, i.e. every migration.
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO pm_app;

\connect pm_test
ALTER SCHEMA public OWNER TO pm_owner;
GRANT CONNECT ON DATABASE pm_test TO pm_app;
GRANT USAGE ON SCHEMA public TO pm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO pm_app;
