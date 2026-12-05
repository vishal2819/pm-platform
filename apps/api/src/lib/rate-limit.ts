import { RateLimiterMemory } from 'rate-limiter-flexible';
import { rateLimited } from './errors.js';

const apiLimiter = new RateLimiterMemory({
  points: 300,
  duration: 60,
});

const orgCreateLimiter = new RateLimiterMemory({
  points: 5,
  duration: 60,
});

/** Enforces per-user or per-IP GraphQL request rate limits. */
export async function consumeApiRateLimit(key: string): Promise<void> {
  try {
    await apiLimiter.consume(key, 1);
  } catch {
    throw rateLimited('API request rate limit exceeded');
  }
}

/** Enforces stricter per-user rate limiting on tenant-minting `createOrganization`. */
export async function consumeOrgCreateRateLimit(userId: string): Promise<void> {
  try {
    await orgCreateLimiter.consume(userId, 1);
  } catch {
    throw rateLimited('Organization creation rate limit exceeded');
  }
}
