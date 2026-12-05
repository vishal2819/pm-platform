# Task 6 — Hardening (Security & Production Readiness)

## Context

Implement all production hardening: depth limit, operation-cost limit, introspection control, masked errors, rate limiting, body size limit, CORS allowlist, pino logging with redaction.

## Requirements

### 1. Depth Limit (already in lib/depth.ts, integrate in Yoga)

- Yoga `validationRules`: `depthLimit(10)` from `graphql-validation-complexity` or custom

### 2. Operation Cost Limit (already in lib/cost.ts, integrate in Yoga)

- Yoga plugin or `createYoga` option to run cost analysis before execution
- Reject if cost > 5000 (configurable via env `GRAPHQL_COST_LIMIT`)

### 3. Introspection Control

- `introspection: env.NODE_ENV !== 'production'` in createYoga
- In production: disable introspection entirely

### 4. Masked Errors (extensions.code contract)

- Yoga `maskedErrors: true` in production
- Custom `onError` handler:
  - Log full error with pino (redacted)
  - Return GraphQLError with safe message + `extensions.code`
  - Map known errors: UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, INVALID_INPUT, CONFLICT, RATE_LIMITED
  - Unknown → INTERNAL

### 5. Rate Limiting

- Per-IP rate limit: 100 req/min (configurable)
- Per-user rate limit: 500 req/min (configurable)
- `createOrganization`: 5 req/hour per user (service layer + IP)
- Use `rate-limiter-flexible` with Redis? Or in-memory for dev (document limitation)
- Return RATE_LIMITED with `retryAfterMs` in extensions

### 6. Body Size Limit

- `bodyParser.json({ limit: '100kb' })` in Yoga (via `fetch` options or middleware)

### 7. CORS Allowlist

- Already in server.ts: `origin: env.WEB_ORIGIN`
- Ensure `credentials: true` only for allowed origin

### 8. Pino Logging with Redaction

- `pino({ level: env.LOG_LEVEL, redact: ['req.headers.authorization', 'req.body.variables.token', 'req.body.variables.password', '*.jwt', '*.token', '*.secret'] })`
- Log request: method, path, userId (if auth), duration, status
- Log errors: full stack (server-side only)

### 9. Security Headers (via Yoga/Node)

- `helmet`-equivalent: `crossOriginResourcePolicy: 'same-origin'`, `xContentTypeOptions: 'nosniff'`, `referrerPolicy: 'strict-origin-when-cross-origin'`
- CSP not needed for GraphQL API

### 10. Statement Timeout & Idle-in-Tx Timeout

- Already in pool config (Task 1)
- Verify applied: `SET statement_timeout = '5s'; SET idle_in_transaction_session_timeout = '10s'`

## Files to Create/Modify

- `apps/api/src/server.ts` — integrate all hardening
- `apps/api/src/lib/logger.ts` — pino instance
- `apps/api/src/lib/rate-limiter.ts` — rate limiting (in-memory + Redis interface)

## Tests

- Introspection disabled in production mode
- Rate limit triggers RATE_LIMITED error
- Body > 100kb rejected
- Error masking: internal errors don't leak stack traces
- Pino redacted fields not in logs
- CORS rejects non-allowed origin

## Gates

All gates must pass: lint, format:check, typecheck, test, build
