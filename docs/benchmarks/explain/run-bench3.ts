import { Pool } from 'pg';

const OWNER_URL = 'postgres://pm_owner:pm_owner@localhost:5432/pm_bench';
const owner = new Pool({ connectionString: OWNER_URL, max: 1 });

// Get the acme-bench owner user ID
const userResult = await owner.query(`
  SELECT u.id, o.id as org_id
  FROM users u
  JOIN memberships m ON m.user_id = u.id
  JOIN organizations o ON o.id = m.organization_id
  WHERE m.role = 'owner' AND o.slug = 'acme-bench'
`);
const userId = userResult.rows[0].id;
const orgId = userResult.rows[0].org_id;

console.log('User ID:', userId);
console.log('Org ID:', orgId);

// Add user to startup-bench
const startupOrg = await owner.query(`SELECT id FROM organizations WHERE slug = 'startup-bench'`);
await owner.query(
  `
  INSERT INTO memberships (organization_id, user_id, role) 
  VALUES ($1, $2, 'member')
`,
  [startupOrg.rows[0].id, userId],
);

console.log('Added user to startup-bench');

// Now run benchmark as pm_app
await owner.end();

const APP_URL = 'postgres://pm_app:pm_app@localhost:5432/pm_bench';
const app = new Pool({ connectionString: APP_URL, max: 1 });

const client = await app.connect();
try {
  await client.query('BEGIN');
  await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [userId]);

  // Query 1: single-org style (current_date)
  const q1 = await client.query(`
    EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
    FROM tasks t
    WHERE t.deleted_at IS NULL
      AND t.completed_at IS NULL
      AND t.assignee_id = app.current_user_id()
      AND t.due_date IS NOT NULL
      AND t.due_date < current_date
    ORDER BY t.due_date, t.id
    LIMIT 100
  `);
  console.log('=== Query 1: single-org style (current_date) ===');
  console.log(q1.rows.map((r) => r['QUERY PLAN']).join('\n'));

  // Query 2: CTE approach
  const q2 = await client.query(`
    EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    WITH org_today AS (
      SELECT os.organization_id,
             (now() AT TIME ZONE COALESCE(os.timezone, 'UTC'))::date AS today
      FROM organization_settings os
      WHERE os.organization_id IN (SELECT * FROM app.current_org_ids())
    )
    SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
    FROM tasks t
    JOIN org_today ot ON ot.organization_id = t.organization_id
    WHERE t.deleted_at IS NULL
      AND t.completed_at IS NULL
      AND t.assignee_id = app.current_user_id()
      AND t.due_date IS NOT NULL
      AND t.due_date < ot.today
    ORDER BY t.due_date, t.id
    LIMIT 100
  `);
  console.log('=== Query 2: CTE approach ===');
  console.log(q2.rows.map((r) => r['QUERY PLAN']).join('\n'));

  await client.query('ROLLBACK');
} finally {
  client.release();
  await app.end();
}
