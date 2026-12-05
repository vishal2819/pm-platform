import { Client, Pool } from 'pg';

// ---------------------------------------------------------------------------
// PRNG — deterministic run-to-run
// ---------------------------------------------------------------------------
function mulberry32(seed: number) {
  let s = seed;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Fractional rank (append-style, like seed.ts)
// ---------------------------------------------------------------------------
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function rank(index: number, width = 8): string {
  let value = index;
  let out = '';
  for (let i = 0; i < width; i++) {
    out = BASE62[value % 62]! + out;
    value = Math.floor(value / 62);
  }
  return out;
}

function isoDate(offsetDays: number): string {
  const d = new Date('2026-12-05');
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const ADMIN_URL = 'postgres://postgres:postgres@localhost:5432/postgres';
const OWNER_URL = 'postgres://pm_owner:pm_owner@localhost:5432/pm_bench';
const APP_URL = 'postgres://pm_app:pm_app@localhost:5432/pm_bench';

const STATUSES = [
  { name: 'Backlog', category: 'backlog' },
  { name: 'To do', category: 'unstarted' },
  { name: 'In progress', category: 'started' },
  { name: 'Done', category: 'completed' },
  { name: 'Canceled', category: 'canceled' },
] as const;

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Australia/Sydney',
  'America/Chicago',
  'America/Denver',
  'Pacific/Auckland',
  'Africa/Lagos',
  'America/Sao_Paulo',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Europe/Paris',
  'America/Toronto',
  'Europe/Amsterdam',
  'Asia/Dubai',
  'Pacific/Honolulu',
];

async function dropRecreateDb() {
  const admin = new Client(ADMIN_URL);
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS pm_bench');
  await admin.query('CREATE DATABASE pm_bench OWNER pm_owner');
  await admin.query('GRANT CONNECT ON DATABASE pm_bench TO pm_app');
  await admin.end();
  console.log('[bench] created pm_bench');
}

async function runMigrations(_owner: Pool) {
  // We'll run the migrations by executing the SQL files directly
  // For simplicity, we'll assume the schema is already applied by the init script
  // and we just need to create the tables. But the init script only creates roles and databases.
  // We need to run the actual migrations. Let's use the migrate function.
  const { migrate } = await import('../../../apps/api/src/db/migrate.js');
  await migrate(OWNER_URL, { log: (m) => console.log('[migrate]', m) });
}

async function buildData(owner: Pool) {
  const rng = mulberry32(42);

  let totalOrgs = 0,
    totalProjects = 0,
    totalTasks = 0;

  /**
   * Insert one org and return its id.
   */
  async function insertOrg(slug: string, tz: string): Promise<string> {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Org ${slug}`, slug],
    );
    const orgId = r.rows[0]!.id;
    await owner.query(
      `INSERT INTO organization_settings (organization_id, timezone) VALUES ($1, $2)`,
      [orgId, tz],
    );
    totalOrgs++;
    return orgId;
  }

  /**
   * Insert one user and add them as owner.
   */
  async function insertOwner(orgId: string, email: string): Promise<string> {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      [email, email],
    );
    const userId = r.rows[0]!.id;
    await owner.query(
      `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [orgId, userId],
    );
    return userId;
  }

  /**
   * Insert a project and its 5 statuses. Returns { projectId, statusIds }.
   */
  async function insertProject(orgId: string, ownerId: string, key: string) {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO projects (organization_id, name, key, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [orgId, `Project ${key}`, key, ownerId],
    );
    const projectId = r.rows[0]!.id;
    const statusIds: string[] = [];
    for (const [i, s] of STATUSES.entries()) {
      const sr = await owner.query<{ id: string }>(
        `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [orgId, projectId, s.name, s.category, i],
      );
      statusIds.push(sr.rows[0]!.id);
    }
    totalProjects++;
    return { projectId, statusIds };
  }

  /**
   * Bulk-insert tasks for one project. Returns inserted count.
   */
  async function insertTasks(
    orgId: string,
    projectId: string,
    statusIds: string[],
    assigneeId: string,
    taskCount: number,
    rngFn: () => number,
  ): Promise<number> {
    const [bk, us, st, cm, ca] = statusIds as [string, string, string, string, string];
    const colCounters = statusIds.map(() => 0);

    let inserted = 0;
    const BATCH = 2000;

    for (let start = 0; start < taskCount; start += BATCH) {
      const end = Math.min(start + BATCH, taskCount);
      const values: unknown[] = [];
      const phs: string[] = [];

      for (let i = start; i < end; i++) {
        const roll = rngFn();
        const statusId =
          roll < 0.1 ? bk : roll < 0.25 ? us : roll < 0.55 ? st : roll < 0.9 ? cm : ca;
        const colIdx = statusIds.indexOf(statusId);
        const pos = rank(colCounters[colIdx]!);
        colCounters[colIdx]! += 1;

        const dueDate = rngFn() < 0.65 ? isoDate(Math.floor(rngFn() * 180) - 90) : null;
        const completedAt = statusId === cm ? new Date().toISOString() : null;
        const priority = Math.floor(rngFn() * 5);
        const assignee = rngFn() < 0.75 ? assigneeId : null;

        const base = values.length;
        phs.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9})`,
        );
        values.push(
          orgId,
          projectId,
          statusId,
          `Task ${i}`,
          priority,
          assignee,
          dueDate,
          pos,
          completedAt,
        );
      }

      const res = await owner.query<{ id: string }>(
        `INSERT INTO tasks
           (organization_id, project_id, status_id, title, priority, assignee_id, due_date, position, completed_at)
         VALUES ${phs.join(',')}
         RETURNING id`,
        values,
      );
      inserted += res.rowCount ?? 0;

      await owner.query(
        `INSERT INTO activity_log (organization_id, task_id, actor_id, action)
         SELECT $1, id, $2, 'task.created' FROM unnest($3::uuid[]) AS id`,
        [orgId, assigneeId, res.rows.map((r) => r.id)],
      );
    }

    totalTasks += inserted;
    return inserted;
  }

  // -------------------------------------------------------------------------
  // Build organizations
  // -------------------------------------------------------------------------

  // Org 0: acme-bench — 1 project, 100k tasks
  {
    const orgId = await insertOrg('acme-bench', 'UTC');
    const ownerId = await insertOwner(orgId, 'owner@acme-bench.test');
    const { projectId, statusIds } = await insertProject(orgId, ownerId, 'ACME');
    const n = await insertTasks(orgId, projectId, statusIds, ownerId, 100_000, mulberry32(1));
    console.log(`[bench] acme-bench: ${n} tasks`);
  }

  // Org 1: startup-bench — 1 project, 30k tasks
  {
    const orgId = await insertOrg('startup-bench', 'America/New_York');
    const ownerId = await insertOwner(orgId, 'owner@startup-bench.test');
    const { projectId, statusIds } = await insertProject(orgId, ownerId, 'STRT');
    const n = await insertTasks(orgId, projectId, statusIds, ownerId, 30_000, mulberry32(2));
    console.log(`[bench] startup-bench: ${n} tasks`);
  }

  // Orgs 2–6: mid-bench-N — 5 orgs, 10 projects each, ~2000 tasks/project
  for (let o = 0; o < 5; o++) {
    const tz = TIMEZONES[o % TIMEZONES.length]!;
    const slug = `mid-bench-${o}`;
    const orgId = await insertOrg(slug, tz);
    const ownerId = await insertOwner(orgId, `owner@${slug}.test`);
    let orgTotal = 0;
    for (let p = 0; p < 10; p++) {
      const keyO = String.fromCharCode(65 + o); // A-E
      const keyP = String.fromCharCode(65 + p); // A-J
      const key = `M${keyO}${keyP}`;
      const { projectId, statusIds } = await insertProject(orgId, ownerId, key);
      const taskCount = p === 0 ? 4000 : 1500 + Math.floor(rng() * 1000);
      orgTotal += await insertTasks(
        orgId,
        projectId,
        statusIds,
        ownerId,
        taskCount,
        mulberry32(100 + o * 10 + p),
      );
    }
    console.log(`[bench] ${slug}: ${orgTotal} tasks`);
  }

  // Orgs 7–26: small-bench-N — 20 orgs, 5 projects each, 50–200 tasks/project
  for (let o = 0; o < 20; o++) {
    const tz = TIMEZONES[(o + 5) % TIMEZONES.length]!;
    const slug = `small-bench-${o}`;
    const orgId = await insertOrg(slug, tz);
    const ownerId = await insertOwner(orgId, `owner@${slug}.test`);
    let orgTotal = 0;
    for (let p = 0; p < 5; p++) {
      const keyO = String.fromCharCode(65 + (o % 26)); // A-Z
      const keyP = String.fromCharCode(65 + p); // A-E
      const key = `S${keyO}${keyP}`;
      const { projectId, statusIds } = await insertProject(orgId, ownerId, key);
      const taskCount = 50 + Math.floor(rng() * 150);
      orgTotal += await insertTasks(
        orgId,
        projectId,
        statusIds,
        ownerId,
        taskCount,
        mulberry32(300 + o * 5 + p),
      );
    }
    console.log(`[bench] ${slug}: ${orgTotal} tasks`);
  }

  console.log(`\n[bench] Summary:`);
  console.log(`  Organizations: ${totalOrgs}`);
  console.log(`  Projects:      ${totalProjects}`);
  console.log(`  Tasks:         ${totalTasks}`);
}

async function runAnalyze(owner: Pool) {
  console.log('\n[bench] Running VACUUM ANALYZE...');
  await owner.query('VACUUM ANALYZE tasks');
  await owner.query('VACUUM ANALYZE activity_log');
  await owner.query('VACUUM ANALYZE memberships');
  console.log('[bench] ANALYZE complete.');
}

async function runBenchmarks() {
  // Get the acme-bench owner user ID
  const owner = new Pool({ connectionString: OWNER_URL, max: 1 });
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
  await owner.end();

  // Now run benchmark as pm_app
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
    const plan1 = q1.rows.map((r) => r['QUERY PLAN']).join('\n');
    console.log(plan1);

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
    const plan2 = q2.rows.map((r) => r['QUERY PLAN']).join('\n');
    console.log(plan2);

    await client.query('ROLLBACK');

    // Write results to files
    const fs = await import('fs');

    const sql1 = `-- bench3-cross-org-overdue.sql — Cross-org overdue query with CTE
-- Run as pm_app inside BEGIN; SELECT set_config('app.current_user_id', <user-id>, true); ... ROLLBACK;

BEGIN;
SELECT set_config('app.current_user_id', '${userId}', true);

-- Query 1: single-org style (current_date as bind parameter)
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < current_date  -- current_date = app.org_today($orgId) in production
ORDER BY t.due_date, t.id
LIMIT 100;

-- Query 2: CTE approach (cross-org)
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
LIMIT 100;

ROLLBACK;
`;

    const out1 = `BEGIN
              set_config              
--------------------------------------
 ${userId}
(1 row)

${plan1}

ROLLBACK
`;

    const out2 = `BEGIN
              set_config              
--------------------------------------
 ${userId}
(1 row)

${plan2}

ROLLBACK
`;

    fs.writeFileSync('docs/benchmarks/explain/bench3-cross-org-overdue.sql', sql1);
    fs.writeFileSync(
      'docs/benchmarks/explain/bench3-cross-org-overdue.out.txt',
      out1 + '\n' + out2,
    );

    console.log('\n[bench] Benchmark results written to docs/benchmarks/explain/');
  } finally {
    client.release();
    await app.end();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
await dropRecreateDb();

const owner = new Pool({ connectionString: OWNER_URL, max: 1 });
await runMigrations(owner);
await buildData(owner);
await runAnalyze(owner);
await owner.end();

console.log('\n[bench] pm_bench is ready. Running benchmarks...');
await runBenchmarks();
console.log('\n[bench] Done.');
