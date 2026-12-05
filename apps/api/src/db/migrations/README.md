# Migrations

Raw SQL, forward only, named `NNNN_description.sql` and applied in filename order by
`src/db/migrate.ts`. See `docs/adr/0006-migration-tooling.md`.

- Never edit an applied migration: its checksum is recorded, and a change is a hard failure.
- Every tenant table carries `organization_id`; policies live in the same PR as the table.
- `npm run schema:export` regenerates `part1/schema.sql`; `npm run schema:check` proves it has
  not drifted. Run both before committing a migration.
