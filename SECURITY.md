# Security

Status: **draft at Phase 0.** Controls marked _planned_ land in Phase 4 (API) and Phase 5
(web); the final version is reviewed in Phase 8. Nothing here is claimed as working until it
is tested.

## Trust boundaries

- Browser → API: untrusted input, untrusted identity claims until the JWT is verified.
- API → Postgres: trusted code, but the database is the last line of defence for tenancy, so
  the runtime role cannot bypass row-level security.
- Migrations → Postgres: owner role, never reachable from the running API.

## Threat model (STRIDE-lite)

| Asset                              | Threat                                                                  | Mitigation                                                                                                                           | Status                                   |
| ---------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Tasks/comments of another org      | Information disclosure via any query, filter, aggregate or nested field | Membership-based RLS + service-layer authz + composite FKs; cross-tenant negative tests per entry point; `NOT_FOUND` for foreign ids | Planned (Phase 4); RLS policy in Phase 1 |
| Tenant data via a forgotten filter | Tampering/Information disclosure                                        | RLS as defense in depth; app role is non-owner and `NOBYPASSRLS`; boot assertion refuses a privileged runtime role                   | Partial (role + assertion in Phase 1/4)  |
| Role escalation                    | Elevation of privilege                                                  | Role read from the DB membership row, never from the token or client; single policy module with a test per role×operation            | Planned (Phase 4)                        |
| JWT forgery / replay               | Spoofing                                                                | Verify signature, issuer, audience, expiry with `jose`; dev issuer clearly labelled; OIDC/JWKS swap documented                       | Planned (Phase 4)                        |
| Query flooding / enumeration       | Denial of service                                                       | Depth + cost limits, max page size 100, filter-list caps, per-user/IP rate limit, request size limit                                 | Planned (Phase 4)                        |
| Cursor tampering                   | Information disclosure                                                  | HMAC-signed, versioned, filter-bound opaque cursors                                                                                  | Planned (Phase 4)                        |
| SQL injection                      | Tampering                                                               | Parameterised SQL only; ORDER BY from an allowlist                                                                                   | Planned (Phase 4)                        |
| Secret leakage in logs             | Information disclosure                                                  | Structured logging with redaction of tokens/PII; no secrets in repo; env validated at boot                                           | Partial (env validation done)            |
| Supply chain                       | Tampering                                                               | Pinned versions + lockfile, minimal dependencies, `npm audit --omit=dev`, secret scan before final commit                            | Partial (pinning + audit in CI done)     |
| Unsafe HTML                        | Cross-site scripting                                                    | No `dangerouslySetInnerHTML`; React escaping only                                                                                    | Planned (Phase 5)                        |
| Token theft                        | Spoofing                                                                | Tokens kept out of `localStorage`; same-origin httpOnly cookie or in-memory access token (ADR in Phase 4)                            | Planned (Phase 4/5)                      |

## Local development credentials

`docker-compose.yml` and `.env.example` contain fixed passwords (`pm_owner`, `pm_app`,
`postgres`). These are create-only roles on a localhost container, not secrets, and must not
be reused in any deployed environment. Production role provisioning is out of band.

## Not done / out of scope

- No production IdP, MFA, session revocation or refresh-token rotation.
- No WAF, DDoS protection or distributed rate limiting (single-process limiter only).
- No encryption at rest beyond the database defaults; no per-tenant keys.
- No dependency-substitution or SBOM signing.
- No penetration test.
