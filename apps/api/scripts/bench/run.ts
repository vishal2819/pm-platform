/**
 * Phase 6 benchmark harness.
 *
 * Boots the real hardened API on an ephemeral port against the seeded `acme` project,
 * mints a dev token for its owner, and measures the board workload end to end: latency,
 * response payload bytes and SQL statement counts. Writes JSON + Markdown under
 * `docs/benchmarks/results/` and prints the Markdown table.
 *
 * Run with `npm run bench` (add `--quick`, `--iterations N`, `--warmup N`,
 * `--concurrency 1,10,25`).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { summarize, type Summary } from './stats.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const RESULTS_DIR = fileURLToPath(new URL('../../../../docs/benchmarks/results/', import.meta.url));

/** GraphQL requests per concurrency level (brief: 50 by default). */
const SWEEP_REQUESTS = 50;

/** Budgets applied to the harness app so measurement traffic is never rate-limited. */
const RATE_LIMIT_OVERRIDES = {
  ipPoints: 1_000_000,
  userPoints: 1_000_000,
  orgCreatePoints: 1_000_000,
} as const;

const USAGE = [
  'Usage: npm run bench -- [options]',
  '',
  '  --quick            warmup 1, iterations 5 (overrides --warmup and --iterations)',
  '  --warmup N         unmeasured warmup requests per scenario (default 3)',
  '  --iterations N     measured requests per scenario (default 20)',
  '  --concurrency LIST comma-separated worker counts for the board-page sweep (default 1)',
].join('\n');

const BOARD_PAGE_QUERY = `
  query BoardPage($projectId: ID!, $first: Int!, $after: String, $filter: TaskFilter) {
    tasks(projectId: $projectId, first: $first, after: $after, filter: $filter) {
      edges {
        cursor
        node {
          id
          title
          priority
          dueDate
          position
          version
          assignee { id displayName }
          status { id name category }
          labels { id name color }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const TASK_SUMMARY_QUERY = `
  query TaskSummary($projectId: ID!) {
    taskSummary(projectId: $projectId) {
      total
      overdue
      byStatus { status { id name } count }
      byPriority { priority count }
      byAssignee { assignee { id displayName } count }
    }
  }
`;

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Options {
  warmup: number;
  iterations: number;
  quick: boolean;
  concurrency: number[];
}

function positiveInt(value: string | undefined, flag: string): number {
  if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`${flag} requires a positive integer`);
  }
  return Number(value);
}

function parseOptions(argv: readonly string[]): Options {
  const options: Options = { warmup: 3, iterations: 20, quick: false, concurrency: [1] };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    switch (flag) {
      case '--quick':
        options.quick = true;
        break;
      case '--warmup':
        options.warmup = positiveInt(argv[index + 1], flag);
        index += 1;
        break;
      case '--iterations':
        options.iterations = positiveInt(argv[index + 1], flag);
        index += 1;
        break;
      case '--concurrency': {
        const raw = argv[index + 1];
        if (raw === undefined) throw new Error(`${flag} requires a comma-separated list`);
        options.concurrency = raw.split(',').map((part) => positiveInt(part.trim(), flag));
        index += 1;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${flag}\n\n${USAGE}`);
    }
  }

  if (options.quick) {
    options.warmup = 1;
    options.iterations = 5;
  }
  return options;
}

// ---------------------------------------------------------------------------
// SQL counting — patches pg's Client.prototype in this process only
// ---------------------------------------------------------------------------

interface SqlCount {
  statements: number;
  selects: number;
}

const originalClientQuery = Client.prototype.query;
let sqlWindow: SqlCount | null = null;

function queryText(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'object' && arg !== null && 'text' in arg) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

/**
 * Installs the counting wrapper once. Every `client.query` call (including those made by
 * `pool.query`) flows through here, so no production code needs a counting hook.
 */
function installSqlCounter(): void {
  Client.prototype.query = function patchedQuery(this: Client, ...args: unknown[]): unknown {
    if (sqlWindow !== null) {
      sqlWindow.statements += 1;
      if (/^\s*select/i.test(queryText(args[0]))) sqlWindow.selects += 1;
    }
    // why: pg's query() is overloaded ((text, values, callback) / (config)); forwarding the
    // raw argument list keeps every overload intact without an `any` cast per overload.
    return (originalClientQuery as unknown as (...all: unknown[]) => unknown).apply(this, args);
  } as unknown as Client['query'];
}

function restoreSqlCounter(): void {
  Client.prototype.query = originalClientQuery;
  sqlWindow = null;
}

function startSqlWindow(): void {
  sqlWindow = { statements: 0, selects: 0 };
}

function endSqlWindow(): SqlCount {
  const counts = sqlWindow ?? { statements: 0, selects: 0 };
  sqlWindow = null;
  return counts;
}

// ---------------------------------------------------------------------------
// Dataset guard
// ---------------------------------------------------------------------------

interface Dataset {
  projectId: string;
  projectName: string;
  organizationSlug: string;
  ownerId: string;
  timezone: string;
  tasks: number;
  totalTasks: number;
  postgresVersion: string;
}

interface DatasetRow {
  project_id: string;
  project_name: string;
  organization_slug: string;
  owner_id: string | null;
  timezone: string | null;
  tasks: number;
  total_tasks: number;
}

/** Reads the acme project, its owner and the dataset counts through the owner connection. */
async function loadDataset(): Promise<Dataset> {
  // why: the app role is subject to RLS, so it cannot verify another tenant's dataset. Falling
  // back to DATABASE_URL would silently report 0 tasks on a fully seeded database.
  const ownerUrl = process.env.MIGRATION_DATABASE_URL;
  if (!ownerUrl) {
    throw new Error(
      'MIGRATION_DATABASE_URL (owner role) is required to verify the benchmark dataset',
    );
  }

  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const version = await pool.query<{ version: string }>(
      "SELECT current_setting('server_version') AS version",
    );
    const result = await pool.query<DatasetRow>(
      `SELECT p.id AS project_id,
              p.name AS project_name,
              o.slug AS organization_slug,
              (SELECT u.id
                 FROM memberships m
                 JOIN users u ON u.id = m.user_id
                WHERE m.organization_id = p.organization_id AND m.role = 'owner'
                ORDER BY u.created_at, u.id
                LIMIT 1) AS owner_id,
              (SELECT s.timezone
                 FROM organization_settings s
                WHERE s.organization_id = p.organization_id) AS timezone,
              (SELECT count(*)::int
                 FROM tasks t
                WHERE t.project_id = p.id AND t.deleted_at IS NULL) AS tasks,
              (SELECT count(*)::int
                 FROM tasks t
                WHERE t.deleted_at IS NULL) AS total_tasks
         FROM projects p
         JOIN organizations o ON o.id = p.organization_id
        WHERE o.slug = 'acme'
        ORDER BY p.created_at, p.id
        LIMIT 1`,
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error('benchmark project has 0 tasks; run npm run db:seed (needs 2000+)');
    }
    if (!row.owner_id) {
      throw new Error('benchmark project has no owner; run npm run db:seed');
    }

    return {
      projectId: row.project_id,
      projectName: row.project_name,
      organizationSlug: row.organization_slug,
      ownerId: row.owner_id,
      timezone: row.timezone ?? 'UTC',
      tasks: row.tasks,
      totalTasks: row.total_tasks,
      postgresVersion: version.rows[0]?.version ?? 'unknown',
    };
  } finally {
    await pool.end();
  }
}

// ---------------------------------------------------------------------------
// HTTP + measurement
// ---------------------------------------------------------------------------

interface Harness {
  baseUrl: string;
  token: string;
  projectId: string;
}

interface GraphQLResponse {
  elapsedMs: number;
  bytes: number;
  data: unknown;
}

/** POSTs one GraphQL operation, timing fetch through body read (JSON parse excluded). */
async function postGraphQL(
  harness: Harness,
  query: string,
  variables: Record<string, unknown>,
): Promise<GraphQLResponse> {
  const payload = JSON.stringify({ query, variables });
  const startedAt = performance.now();
  const response = await fetch(`${harness.baseUrl}/graphql`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${harness.token}`,
    },
    body: payload,
  });
  const body = await response.text();
  const elapsedMs = performance.now() - startedAt;

  if (response.status !== 200) {
    throw new Error(`HTTP ${response.status} from /graphql: ${body.slice(0, 300)}`);
  }
  const parsed = JSON.parse(body) as { data?: unknown; errors?: Array<{ message?: string }> };
  if (parsed.errors && parsed.errors.length > 0) {
    throw new Error(`GraphQL error: ${parsed.errors[0]?.message ?? 'unknown error'}`);
  }

  return { elapsedMs, bytes: Buffer.byteLength(body, 'utf8'), data: parsed.data };
}

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface TasksPage {
  edges: unknown[];
  pageInfo: PageInfo;
}

/** Narrows the task connection out of an untyped GraphQL payload. */
function readTasksPage(data: unknown): TasksPage {
  const tasks = (data as { tasks?: { edges?: unknown; pageInfo?: Partial<PageInfo> } } | undefined)
    ?.tasks;
  const pageInfo = tasks?.pageInfo;
  if (!tasks || !pageInfo || typeof pageInfo.hasNextPage !== 'boolean') {
    throw new Error('response is missing tasks.pageInfo');
  }
  return {
    edges: Array.isArray(tasks.edges) ? tasks.edges : [],
    pageInfo: {
      hasNextPage: pageInfo.hasNextPage,
      endCursor: typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : null,
    },
  };
}

interface ScenarioResult {
  name: string;
  requests: number;
  latency: Summary;
  latencyTotalMs: number;
  payloadBytesMean: number;
  payloadBytesTotal: number;
  sqlStatements: number;
  sqlSelects: number;
  sqlStatementsPerRequest: number;
  sqlSelectsPerRequest: number;
  traversals?: number;
  pagesPerTraversal?: number;
  /** Totals for exactly one full traversal (derived from the measured totals). */
  perTraversal?: {
    requests: number;
    latencyTotalMs: number;
    payloadBytesTotal: number;
    sqlStatements: number;
    sqlSelects: number;
  };
  note?: string;
}

function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function roundedSummary(values: readonly number[]): Summary {
  const summary = summarize(values);
  return {
    count: summary.count,
    min: round(summary.min),
    mean: round(summary.mean),
    p50: round(summary.p50),
    p95: round(summary.p95),
    max: round(summary.max),
  };
}

function buildScenario(
  name: string,
  latencies: readonly number[],
  payloadBytes: readonly number[],
  sql: SqlCount,
): ScenarioResult {
  const requests = latencies.length;
  const payloadTotal = sum(payloadBytes);
  return {
    name,
    requests,
    latency: roundedSummary(latencies),
    latencyTotalMs: round(sum(latencies)),
    payloadBytesMean: requests === 0 ? 0 : Math.round(payloadTotal / requests),
    payloadBytesTotal: payloadTotal,
    sqlStatements: sql.statements,
    sqlSelects: sql.selects,
    sqlStatementsPerRequest: requests === 0 ? 0 : round(sql.statements / requests),
    sqlSelectsPerRequest: requests === 0 ? 0 : round(sql.selects / requests),
  };
}

/** Bootstraps page 2's `after` cursor once, before any measurement starts. */
async function bootstrapPage2Cursor(harness: Harness): Promise<string> {
  const response = await postGraphQL(harness, BOARD_PAGE_QUERY, {
    projectId: harness.projectId,
    first: 50,
    after: null,
    filter: null,
  });
  const endCursor = readTasksPage(response.data).pageInfo.endCursor;
  if (!endCursor) throw new Error('page 1 returned no endCursor; cannot benchmark board-page-2');
  return endCursor;
}

/** Warms up, then measures one fixed request per iteration, counting SQL for the window. */
async function runScenario(
  name: string,
  harness: Harness,
  query: string,
  variables: Record<string, unknown>,
  warmup: number,
  iterations: number,
): Promise<ScenarioResult> {
  for (let index = 0; index < warmup; index += 1) {
    await postGraphQL(harness, query, variables);
  }

  const latencies: number[] = [];
  const payloadBytes: number[] = [];
  startSqlWindow();
  for (let index = 0; index < iterations; index += 1) {
    const response = await postGraphQL(harness, query, variables);
    latencies.push(response.elapsedMs);
    payloadBytes.push(response.bytes);
  }
  const sql = endSqlWindow();

  return buildScenario(name, latencies, payloadBytes, sql);
}

/** Pages through the whole project at `first: 100`, one full traverse per iteration. */
async function runFetchAllBaseline(
  harness: Harness,
  warmup: number,
  iterations: number,
): Promise<ScenarioResult> {
  const latencies: number[] = [];
  const payloadBytes: number[] = [];
  let pagesPerTraversal = 0;

  const traverse = async (count: boolean): Promise<number> => {
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const response = await postGraphQL(harness, BOARD_PAGE_QUERY, {
        projectId: harness.projectId,
        first: 100,
        after: cursor,
        filter: null,
      });
      const page = readTasksPage(response.data);
      pages += 1;
      if (count) {
        latencies.push(response.elapsedMs);
        payloadBytes.push(response.bytes);
      }
      if (!page.pageInfo.hasNextPage) break;
      if (page.pageInfo.endCursor === null) {
        throw new Error('hasNextPage was true but endCursor was null');
      }
      cursor = page.pageInfo.endCursor;
      if (pages >= 10_000) throw new Error('pagination did not terminate; cursor loop?');
    }
    return pages;
  };

  for (let index = 0; index < warmup; index += 1) {
    await traverse(false);
  }

  startSqlWindow();
  for (let index = 0; index < iterations; index += 1) {
    pagesPerTraversal = await traverse(true);
  }
  const sql = endSqlWindow();

  const result = buildScenario('fetch-all-baseline', latencies, payloadBytes, sql);
  result.traversals = iterations;
  result.pagesPerTraversal = pagesPerTraversal;
  result.perTraversal = {
    requests: pagesPerTraversal,
    latencyTotalMs: round(result.latencyTotalMs / iterations),
    payloadBytesTotal: Math.round(result.payloadBytesTotal / iterations),
    sqlStatements: Math.round(result.sqlStatements / iterations),
    sqlSelects: Math.round(result.sqlSelects / iterations),
  };
  result.note =
    `full project traversal at first:100 (${pagesPerTraversal} pages/pass); ` +
    'p50/p95 are per page, scenario columns are per request, per-traversal totals below';
  return result;
}

interface ConcurrencyResult {
  concurrency: number;
  requests: number;
  elapsedMs: number;
  throughputPerSecond: number;
  latency: Summary;
}

/** Runs `requests` board-page calls with `concurrency` workers; SQL counting is skipped. */
async function runConcurrencyLevel(
  harness: Harness,
  concurrency: number,
  requests: number,
): Promise<ConcurrencyResult> {
  const variables: Record<string, unknown> = {
    projectId: harness.projectId,
    first: 50,
    after: null,
    filter: null,
  };

  // Warm one request per worker so connection setup is not charged to the measurement.
  await Promise.all(
    Array.from({ length: concurrency }, () => postGraphQL(harness, BOARD_PAGE_QUERY, variables)),
  );

  const latencies: number[] = [];
  let next = 0;
  const startedAt = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= requests) return;
        const response = await postGraphQL(harness, BOARD_PAGE_QUERY, variables);
        latencies.push(response.elapsedMs);
      }
    }),
  );
  const elapsedMs = performance.now() - startedAt;

  return {
    concurrency,
    requests: latencies.length,
    elapsedMs: round(elapsedMs),
    throughputPerSecond: round(latencies.length / (elapsedMs / 1000)),
    latency: roundedSummary(latencies),
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

interface BenchmarkResult {
  generatedAt: string;
  environment: {
    os: string;
    arch: string;
    cpus: number;
    node: string;
    nodeEnv: string;
    logLevel: string;
    postgres: string;
    rateLimits: {
      ipPoints: number;
      userPoints: number;
      orgCreatePoints: number;
    };
    dataset: {
      projectId: string;
      projectName: string;
      organization: string;
      tasks: number;
      totalTasks: number;
      timezone: string;
    };
    command: Options & { sweepRequests: number };
  };
  scenarios: ScenarioResult[];
  concurrency: ConcurrencyResult[];
}

function localTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}` +
    `-${String(date.getMilliseconds()).padStart(3, '0')}`
  );
}

function renderMarkdown(result: BenchmarkResult): string {
  const { environment, scenarios, concurrency } = result;
  const command = environment.command;
  const lines: string[] = [
    `# Phase 6 benchmark — ${result.generatedAt}`,
    '',
    `Project **${environment.dataset.projectName}** (\`${environment.dataset.projectId}\`), ` +
      `${environment.dataset.tasks} tasks, timezone ${environment.dataset.timezone}. ` +
      `Postgres ${environment.postgres}.`,
    '',
    `Warmup ${command.warmup}, measured iterations ${command.iterations}. ` +
      'Per-request figures; run totals are in the JSON. p50/p95 are per request ' +
      '(per page for fetch-all-baseline).',
    '',
    '## Scenarios',
    '',
    '| scenario | reqs | p50 ms | p95 ms | payload B/req | sql stmts/req | sql selects/req |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const scenario of scenarios) {
    lines.push(
      `| ${scenario.name} | ${scenario.requests} | ${scenario.latency.p50.toFixed(2)} | ` +
        `${scenario.latency.p95.toFixed(2)} | ${scenario.payloadBytesMean} | ` +
        `${scenario.sqlStatementsPerRequest.toFixed(1)} | ` +
        `${scenario.sqlSelectsPerRequest.toFixed(1)} |`,
    );
  }

  lines.push('');
  const fetchAll = scenarios.find((scenario) => scenario.perTraversal !== undefined);
  if (fetchAll?.perTraversal) {
    const perTraversal = fetchAll.perTraversal;
    lines.push('### fetch-all-baseline — one full traversal');
    lines.push('');
    lines.push(
      `${fetchAll.traversals} measured passes; one pass issues ${perTraversal.requests} ` +
        'requests at first:100. The scenario table above reports the whole measured run.',
    );
    lines.push('');
    lines.push(
      '| pages | ms/traversal | payload B/traversal | sql stmts/traversal | sql selects/traversal |',
    );
    lines.push('| ---: | ---: | ---: | ---: | ---: |');
    lines.push(
      `| ${perTraversal.requests} | ${perTraversal.latencyTotalMs.toFixed(2)} | ` +
        `${perTraversal.payloadBytesTotal} | ${perTraversal.sqlStatements} | ` +
        `${perTraversal.sqlSelects} |`,
    );
    lines.push('');
  }
  for (const scenario of scenarios) {
    if (scenario.note) lines.push(`- \`${scenario.name}\`: ${scenario.note}.`);
  }

  lines.push('');
  lines.push(`## Concurrency sweep (board-page, ${command.sweepRequests} requests per level)`);
  lines.push('');
  lines.push('| concurrency | reqs | throughput req/s | p50 ms | p95 ms |');
  lines.push('| ---: | ---: | ---: | ---: | ---: |');
  for (const level of concurrency) {
    lines.push(
      `| ${level.concurrency} | ${level.requests} | ${level.throughputPerSecond.toFixed(2)} | ` +
        `${level.latency.p50.toFixed(2)} | ${level.latency.p95.toFixed(2)} |`,
    );
  }
  lines.push('');
  lines.push(
    'SQL statement counts are omitted from the sweep because they are not attributable to a ' +
      'single request under concurrency.',
  );
  lines.push('');
  lines.push(
    `MEASURED — single machine (${environment.os}, Node ${environment.node}), environment-scoped.`,
  );
  lines.push('');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));

  // pino fixes its level when the logger module loads, so silence the per-request lines
  // before importing the app. Dev tokens are refused under NODE_ENV=production; this is a
  // local tool, so force a non-production env for the harness process.
  process.env.LOG_LEVEL = 'fatal';
  if (process.env.NODE_ENV === 'production') {
    process.env.NODE_ENV = 'development';
  }

  const { parseEnv } = await import('../../src/config/env.js');
  const { createApp } = await import('../../src/server.js');
  const { issueDevToken } = await import('../../src/lib/auth.js');
  const { closePool } = await import('../../src/lib/pool.js');

  const dataset = await loadDataset();
  if (dataset.tasks < 2000) {
    throw new Error(
      `benchmark project has ${dataset.tasks} tasks; run npm run db:seed (needs 2000+)`,
    );
  }

  const env = parseEnv({
    ...process.env,
    NODE_ENV: 'development',
    RATE_LIMIT_IP_POINTS: String(RATE_LIMIT_OVERRIDES.ipPoints),
    RATE_LIMIT_USER_POINTS: String(RATE_LIMIT_OVERRIDES.userPoints),
    RATE_LIMIT_ORG_CREATE_POINTS: String(RATE_LIMIT_OVERRIDES.orgCreatePoints),
  });

  // Patch before boot so every query made by the app is attributable to the counter.
  installSqlCounter();
  const app = createApp(env);
  const generatedAt = new Date();

  try {
    await new Promise<void>((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const address = app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server did not bind a TCP port');
    }

    const harness: Harness = {
      baseUrl: `http://127.0.0.1:${address.port}`,
      token: await issueDevToken(dataset.ownerId),
      projectId: dataset.projectId,
    };

    const page2Cursor = await bootstrapPage2Cursor(harness);
    const scenarios: ScenarioResult[] = [];

    scenarios.push(
      await runScenario(
        'board-page',
        harness,
        BOARD_PAGE_QUERY,
        { projectId: dataset.projectId, first: 50, after: null, filter: null },
        options.warmup,
        options.iterations,
      ),
    );
    const boardPage2 = await runScenario(
      'board-page-2',
      harness,
      BOARD_PAGE_QUERY,
      { projectId: dataset.projectId, first: 50, after: page2Cursor, filter: null },
      options.warmup,
      options.iterations,
    );
    boardPage2.note = 'after cursor is page 1 endCursor';
    scenarios.push(boardPage2);
    scenarios.push(
      await runScenario(
        'board-filtered',
        harness,
        BOARD_PAGE_QUERY,
        {
          projectId: dataset.projectId,
          first: 50,
          after: null,
          filter: { priorities: ['HIGH', 'URGENT'] },
        },
        options.warmup,
        options.iterations,
      ),
    );
    scenarios.push(
      await runScenario(
        'task-summary',
        harness,
        TASK_SUMMARY_QUERY,
        { projectId: dataset.projectId },
        options.warmup,
        options.iterations,
      ),
    );
    scenarios.push(await runFetchAllBaseline(harness, options.warmup, options.iterations));

    const concurrency: ConcurrencyResult[] = [];
    for (const level of options.concurrency) {
      concurrency.push(await runConcurrencyLevel(harness, level, SWEEP_REQUESTS));
    }

    const result: BenchmarkResult = {
      generatedAt: generatedAt.toISOString(),
      environment: {
        os: `${platform()} ${release()} (${arch()})`,
        arch: arch(),
        cpus: cpus().length,
        node: process.version,
        nodeEnv: env.NODE_ENV,
        logLevel: process.env.LOG_LEVEL ?? 'unset',
        postgres: dataset.postgresVersion,
        rateLimits: {
          ipPoints: env.RATE_LIMIT_IP_POINTS,
          userPoints: env.RATE_LIMIT_USER_POINTS,
          orgCreatePoints: env.RATE_LIMIT_ORG_CREATE_POINTS,
        },
        dataset: {
          projectId: dataset.projectId,
          projectName: dataset.projectName,
          organization: dataset.organizationSlug,
          tasks: dataset.tasks,
          totalTasks: dataset.totalTasks,
          timezone: dataset.timezone,
        },
        command: { ...options, sweepRequests: SWEEP_REQUESTS },
      },
      scenarios,
      concurrency,
    };

    const basename = `phase6-${localTimestamp(generatedAt)}`;
    const markdown = renderMarkdown(result);
    await mkdir(RESULTS_DIR, { recursive: true });
    await writeFile(join(RESULTS_DIR, `${basename}.json`), `${JSON.stringify(result, null, 2)}\n`);
    await writeFile(join(RESULTS_DIR, `${basename}.md`), markdown);

    console.log(`Wrote docs/benchmarks/results/${basename}.json and .md`);
    console.log('');
    console.log(markdown);
  } finally {
    restoreSqlCounter();
    app.server.closeAllConnections();
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    await closePool();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
