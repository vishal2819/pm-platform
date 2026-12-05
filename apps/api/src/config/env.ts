import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // Non-owner role. RLS is only enforced because this connection cannot bypass it.
  DATABASE_URL: z.url(),
  // Owner role: migrations, plus the dev-only /auth/dev-token lookup (disabled in production).
  MIGRATION_DATABASE_URL: z.url().optional(),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_ISSUER: z.string().min(1),
  JWT_AUDIENCE: z.string().min(1),

  // Dedicated from JWT_SECRET so rotating one does not invalidate the other. The local
  // default exists for tests that boot without a full .env; production must override it.
  CURSOR_HMAC_SECRET: z
    .string()
    .min(32, 'CURSOR_HMAC_SECRET must be at least 32 characters')
    .default('dev-only-cursor-hmac-secret-32-chars-min'),

  WEB_ORIGIN: z.url(),

  // Hardening budgets. Defaults mirror the security brief; override for tuning or tests.
  GRAPHQL_COST_LIMIT: z.coerce.number().int().min(1).default(500),
  RATE_LIMIT_IP_POINTS: z.coerce.number().int().min(1).default(100),
  RATE_LIMIT_USER_POINTS: z.coerce.number().int().min(1).default(500),
  RATE_LIMIT_ORG_CREATE_POINTS: z.coerce.number().int().min(1).default(5),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validates configuration once, at boot. Injected source keeps tests hermetic and
 * avoids importing a half-configured module just to assert on failures.
 */
export function parseEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
