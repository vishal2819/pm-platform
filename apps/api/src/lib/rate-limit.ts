import { RateLimiterMemory } from 'rate-limiter-flexible';
import type { AppEnv } from '../config/env.js';
import { rateLimited } from './errors.js';

type RateLimitKnobs = Pick<
  AppEnv,
  'RATE_LIMIT_IP_POINTS' | 'RATE_LIMIT_USER_POINTS' | 'RATE_LIMIT_ORG_CREATE_POINTS'
>;

const ORG_CREATE_WINDOW_SECONDS = 60 * 60;

// why: in-memory counters are per-process, so limits are not shared across replicas and reset
// on restart. That is enough for a single-node deployment; move to RateLimiterRedis with the
// same interface before running more than one API process.
let ipLimiter = new RateLimiterMemory({ points: 100, duration: 60 });
let userLimiter = new RateLimiterMemory({ points: 500, duration: 60 });
let orgCreateLimiter = new RateLimiterMemory({ points: 5, duration: ORG_CREATE_WINDOW_SECONDS });

/**
 * Applies the validated env budgets at boot. Tests call it with tiny budgets to exercise
 * rejection without waiting a real minute.
 */
export function configureRateLimits(env: RateLimitKnobs): void {
  ipLimiter = new RateLimiterMemory({ points: env.RATE_LIMIT_IP_POINTS, duration: 60 });
  userLimiter = new RateLimiterMemory({ points: env.RATE_LIMIT_USER_POINTS, duration: 60 });
  orgCreateLimiter = new RateLimiterMemory({
    points: env.RATE_LIMIT_ORG_CREATE_POINTS,
    duration: ORG_CREATE_WINDOW_SECONDS,
  });
}

async function consume(limiter: RateLimiterMemory, key: string, message: string): Promise<void> {
  try {
    await limiter.consume(key, 1);
  } catch (rejection) {
    // why: rate-limiter-flexible rejects with a RateLimiterRes, not an Error, and carries
    // msBeforeNext so callers can surface a precise retryAfterMs.
    const msBeforeNext = (rejection as { msBeforeNext?: unknown }).msBeforeNext;
    throw rateLimited(
      message,
      typeof msBeforeNext === 'number' ? Math.ceil(msBeforeNext) : undefined,
    );
  }
}

/** Enforces the per-IP GraphQL request budget (100/min by default). */
export function consumeIpRateLimit(ip: string): Promise<void> {
  return consume(ipLimiter, ip, 'API request rate limit exceeded for this IP');
}

/** Enforces the per-user GraphQL request budget (500/min by default). */
export function consumeUserRateLimit(userId: string): Promise<void> {
  return consume(userLimiter, userId, 'API request rate limit exceeded for this user');
}

/** Enforces the stricter tenant-minting budget on `createOrganization` (5/hour by default). */
export function consumeOrgCreateRateLimit(userId: string): Promise<void> {
  return consume(orgCreateLimiter, userId, 'Organization creation rate limit exceeded');
}
