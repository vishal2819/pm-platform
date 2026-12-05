# 0007 — Authentication: token transport and issuer

- **Status:** Proposed (reserved in Phase 1; finalised with the API in Phase 4)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

Every request needs a verified identity before any service call. The assessment has no identity
provider, so the dev flow must be self-contained while keeping a documented path to a real
OIDC IdP. The web client must not keep tokens in `localStorage`. Tests need a way to act as a
specific seeded user.

## Options

1. **httpOnly cookie** — a dev `/auth/dev-token` endpoint sets a signed JWT in a
   `HttpOnly; SameSite=Lax; Secure(in prod)` cookie; tests send the same JWT as a Bearer header.
2. **In-memory access token + httpOnly refresh cookie** — no token in JS memory beyond the
   session, refresh rotation.
3. **`localStorage` Bearer token** — simplest, and explicitly rejected by the project standards.
4. **Server-side sessions in Postgres/Redis** — opaque session id cookie.

## Comparison

| Option                             | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ---------------------------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| httpOnly cookie + Bearer for tests | 4           | 4        | 5       | 5    | 5        | 4     | **4.45** |
| In-memory + refresh cookie         | 4           | 5        | 3       | 4    | 4        | 5     | 4.15     |
| `localStorage`                     | 4           | 1        | 5       | 5    | 5        | 4     | 3.55     |
| Server-side sessions               | 4           | 4        | 2       | 3    | 3        | 4     | 3.25     |

## Decision (provisional)

**httpOnly cookie for the browser, Bearer header accepted for tests and tooling, HS256 dev
issuer with `jose`; production verifies RS256 against a JWKS endpoint.**

- Verify signature, issuer, audience and expiry on every request; reject `alg: none` and
  algorithms the issuer does not publish.
- The token carries only a subject (user id) and standard claims. Role and organization
  membership are **never** read from the token — they come from a DB lookup, per ADR 0004.
- CSRF: `SameSite=Lax` plus a required `Content-Type: application/json` on POST. No state is
  changed by GET.
- The dev issuer script is labelled as such and refuses to run when `NODE_ENV=production`.

## Consequences

- **Good:** no token in JS-readable storage; the browser cannot exfiltrate it via XSS.
- **Good:** the same verifier serves both transports, so tests exercise the production path.
- **Cost:** cookie auth needs CSRF reasoning and an explicit CORS credential allowlist; the dev
  flow needs one extra endpoint.
- **Cost:** HS256 dev tokens are symmetric — fine for local use, unusable in production, which
  is why the switch is explicit and guarded.
- **Residual risk:** no revocation list in the dev flow; a stolen dev token is valid until it
  expires (short TTL, 15 minutes).

## When I would revisit this

- Real users → OIDC authorization-code + PKCE, RS256/JWKS, refresh rotation, revocation.
- Multiple API instances needing instantaneous revocation → short TTLs plus a token version
  column checked in the membership lookup.
- Native/mobile clients → Bearer access tokens stored in the platform keychain, no cookies.
