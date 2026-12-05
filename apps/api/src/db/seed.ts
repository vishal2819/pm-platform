import { Pool } from 'pg';

interface SeedOrg {
  name: string;
  slug: string;
  project: { name: string; key: string; description: string };
  taskCount: number;
}

const ORGANIZATIONS: SeedOrg[] = [
  {
    name: 'Acme Corp',
    slug: 'acme',
    project: {
      name: 'Website Relaunch',
      key: 'WEB',
      description: 'Marketing site rebuild, design system and launch checklist.',
    },
    taskCount: 2100,
  },
  {
    name: 'Globex',
    slug: 'globex',
    project: {
      name: 'Mobile App',
      key: 'MOB',
      description: 'React Native client for the customer portal.',
    },
    taskCount: 220,
  },
  {
    name: 'Initech',
    slug: 'initech',
    project: {
      name: 'Platform Ops',
      key: 'OPS',
      description: 'Infrastructure, on-call and reliability work.',
    },
    taskCount: 80,
  },
];

const STATUSES = [
  { name: 'Backlog', category: 'backlog' },
  { name: 'To do', category: 'unstarted' },
  { name: 'In progress', category: 'started' },
  { name: 'Done', category: 'completed' },
  { name: 'Canceled', category: 'canceled' },
] as const;

const LABELS = [
  { name: 'bug', color: '#DC2626' },
  { name: 'feature', color: '#2563EB' },
  { name: 'design', color: '#7C3AED' },
  { name: 'infra', color: '#059669' },
  { name: 'docs', color: '#D97706' },
];

const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
const TITLES = [
  'Audit the onboarding flow',
  'Write the migration plan',
  'Fix flaky checkout test',
  'Design the empty state',
  'Instrument the board query',
  'Add keyboard navigation',
  'Review accessibility labels',
  'Split the settings module',
  'Cache the status lookup',
  'Document the cursor format',
  'Reduce the bundle size',
  'Add a regression test',
  'Triage incoming reports',
  'Polish the task drawer',
  'Backfill missing due dates',
];
const BODY =
  'Seeded fixture data. This description exists so the board, detail view and search have realistic text to render.';

/** Deterministic PRNG, so two runs produce the same dataset. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Append-style fractional rank: fixed-width base62, so lexical order equals numeric order. */
export function rank(index: number, width = 6): string {
  let value = index;
  let out = '';
  for (let i = 0; i < width; i += 1) {
    out = BASE62[value % 62]! + out;
    value = Math.floor(value / 62);
  }
  return out;
}

function isoDate(offsetDays: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export interface SeedSummary {
  organizations: number;
  projects: number;
  tasks: number;
  users: number;
}

/**
 * Inserts the demo dataset. Idempotent by slug: if `acme` already exists nothing is written,
 * so `npm run db:seed` can be run twice without duplicating rows.
 *
 * Runs as the owner role (RLS bypassed) because it creates the first memberships the app
 * role could not insert directly.
 */
export async function seed(
  databaseUrl: string,
  log: (message: string) => void = () => {},
): Promise<SeedSummary> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const existing = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM organizations WHERE slug = 'acme'`,
    );
    if (existing.rows[0]!.count > 0) {
      log('Seed data already present; nothing to do.');
      const counts = await pool.query<{
        organizations: number;
        projects: number;
        tasks: number;
        users: number;
      }>(
        `SELECT (SELECT count(*)::int FROM organizations) AS organizations,
                (SELECT count(*)::int FROM projects) AS projects,
                (SELECT count(*)::int FROM tasks) AS tasks,
                (SELECT count(*)::int FROM users) AS users`,
      );
      return counts.rows[0]!;
    }

    const summary: SeedSummary = { organizations: 0, projects: 0, tasks: 0, users: 0 };

    // One shared consultant belongs to every organization; that exercises cross-org reads.
    const consultant = await insertUser(pool, 'consultant@example.test', 'Casey Consultant');
    summary.users += 1;

    for (const [orgIndex, org] of ORGANIZATIONS.entries()) {
      const orgId = await insertOrganization(pool, org);
      summary.organizations += 1;

      const people: { id: string; role: (typeof ROLES)[number] }[] = [];
      for (const role of ROLES) {
        const email = `${role}@${org.slug}.test`;
        const id = await insertUser(
          pool,
          email,
          `${role[0]!.toUpperCase()}${role.slice(1)} ${org.name.split(' ')[0]}`,
        );
        people.push({ id, role });
        summary.users += 1;
      }
      people.push({ id: consultant, role: 'member' });

      for (const person of people) {
        await pool.query(
          `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, $3)`,
          [orgId, person.id, person.role],
        );
      }

      const projectId = await insertProject(pool, orgId, org.project, people[0]!.id);
      summary.projects += 1;

      const statusIds = await insertStatuses(pool, orgId, projectId);
      await insertLabels(pool, orgId);

      const inserted = await insertTasks(pool, {
        orgId,
        orgIndex,
        projectId,
        statusIds,
        people,
        taskCount: org.taskCount,
      });
      summary.tasks += inserted;

      log(`Seeded ${org.name}: ${org.taskCount} tasks.`);
    }

    return summary;
  } finally {
    await pool.end();
  }
}

async function insertUser(pool: Pool, email: string, displayName: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (email, display_name) VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
    [email, displayName],
  );
  return result.rows[0]!.id;
}

async function insertOrganization(pool: Pool, org: SeedOrg): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
    [org.name, org.slug],
  );
  const id = result.rows[0]!.id;
  await pool.query('INSERT INTO organization_settings (organization_id) VALUES ($1)', [id]);
  return id;
}

async function insertProject(
  pool: Pool,
  orgId: string,
  project: SeedOrg['project'],
  createdBy: string,
): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO projects (organization_id, name, key, description, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [orgId, project.name, project.key, project.description, createdBy],
  );
  return result.rows[0]!.id;
}

async function insertStatuses(pool: Pool, orgId: string, projectId: string): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, status] of STATUSES.entries()) {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [orgId, projectId, status.name, status.category, index],
    );
    ids.push(result.rows[0]!.id);
  }
  return ids;
}

async function insertLabels(pool: Pool, orgId: string): Promise<void> {
  for (const label of LABELS) {
    await pool.query(`INSERT INTO labels (organization_id, name, color) VALUES ($1, $2, $3)`, [
      orgId,
      label.name,
      label.color,
    ]);
  }
}

async function insertTasks(
  pool: Pool,
  context: {
    orgId: string;
    orgIndex: number;
    projectId: string;
    statusIds: string[];
    people: { id: string; role: string }[];
    taskCount: number;
  },
): Promise<number> {
  const { orgId, orgIndex, projectId, statusIds, people, taskCount } = context;
  const random = mulberry32(1000 + orgIndex);
  const assignable = people.filter((person) => person.role !== 'viewer');
  const author = people[0]!.id;
  const columnCounters = statusIds.map(() => 0);
  const [backlog, unstarted, started, completed, canceled] = statusIds as [
    string,
    string,
    string,
    string,
    string,
  ];

  let inserted = 0;
  const batchSize = 400;

  for (let start = 0; start < taskCount; start += batchSize) {
    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (let index = start; index < Math.min(start + batchSize, taskCount); index += 1) {
      const roll = random();
      const statusId =
        roll < 0.15
          ? backlog
          : roll < 0.35
            ? unstarted
            : roll < 0.6
              ? started
              : roll < 0.95
                ? completed
                : canceled;
      const columnIndex = statusIds.indexOf(statusId);
      /* eslint-disable security/detect-object-injection -- columnIndex comes from a fixed status array, not input */
      const position = rank(columnCounters[columnIndex]!);
      columnCounters[columnIndex]! += 1;
      /* eslint-enable security/detect-object-injection */

      const assignee =
        random() < 0.8 ? assignable[Math.floor(random() * assignable.length)]! : null;
      const priority = Math.floor(random() * 5);
      const dueDate = random() < 0.75 ? isoDate(Math.floor(random() * 90) - 30) : null;
      const title = `${TITLES[index % TITLES.length]} #${index + 1}`;
      const completedAt = statusId === completed ? new Date().toISOString() : null;

      const row = [
        orgId,
        projectId,
        statusId,
        title,
        BODY,
        priority,
        assignee?.id ?? null,
        dueDate,
        position,
        author,
        completedAt,
      ];
      const base = values.length;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, ` +
          `$${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`,
      );
      values.push(...row);
    }

    const rows = await pool.query<{ id: string }>(
      `INSERT INTO tasks (organization_id, project_id, status_id, title, description, priority,
                          assignee_id, due_date, position, created_by, completed_at)
       VALUES ${placeholders.join(', ')} RETURNING id`,
      values,
    );
    inserted += rows.rowCount ?? 0;

    // One activity row per task, written with the task it describes.
    await pool.query(
      `INSERT INTO activity_log (organization_id, task_id, actor_id, action)
       SELECT $1, id, $2, 'task.created' FROM unnest($3::uuid[]) AS id`,
      [orgId, author, rows.rows.map((row) => row.id)],
    );

    // A handful of comments on the first tasks, so the detail view has content.
    if (start === 0) {
      for (const taskId of rows.rows.slice(0, 10)) {
        await pool.query(
          `INSERT INTO comments (organization_id, task_id, author_id, body)
           VALUES ($1, $2, $3, $4)`,
          [orgId, taskId.id, people[1]!.id, 'Initial triage: reproduced locally.'],
        );
      }
    }
  }

  return inserted;
}
