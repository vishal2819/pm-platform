# 0019 — Cursor format and integrity

- **Status:** Accepted (Phase 4)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

ADR 0018 chooses keyset pagination. Clients then hold a cursor and send it back on the next
request. That string is attacker-controlled input. Three properties matter:

1. **Integrity** — a client must not be able to move the window by editing the sort key or `id`
   (for example, to skip a filter or a tenant boundary).
2. **Opacity** — the cursor should not become a public API for internal column names and UUIDs;
   the sort strategy must be changeable without a client release.
3. **No authority** — a cursor must never grant access. Authorization stays with the token,
   membership lookup and RLS (ADRs 0004, 0007).

The payload contains no secret, so encryption is not required. A signature and a bounded,
versioned shape are.

## Options

1. **Signed JSON envelope, signature embedded** — one base64url string containing a JSON object
   with the version, kind, position, id and signature.
2. **Two-part envelope** — `base64url(payload).base64url(signature)`, signature appended to the
   payload with a separator.
3. **Encrypted cursor** — encrypt the payload (JWE/AES-GCM) so clients cannot read it at all.
4. **Plain base64** — no signature; smallest code, trivially forgeable.

## Comparison

| Option        | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Embedded JSON | 5           | 4        | 5       | 5    | 5        | 4     | **4.70** |
| Two-part      | 5           | 4        | 4       | 5    | 5        | 4     | 4.50     |
| Encrypted     | 5           | 5        | 2       | 4    | 4        | 4     | 4.10     |
| Plain base64  | 2           | 1        | 5       | 5    | 5        | 4     | 3.20     |

## Decision

**A single base64url-encoded JSON envelope with an embedded HMAC-SHA256 signature.**

```text
cursor = base64url(JSON.stringify({
  v: "2",            // cursor version
  k: "task",         // kind: task | comment | activity | project | membership
  p: "<sort key>",   // position (created_at / due_date / position / name value)
  i: "<uuid>",       // id tiebreaker
  m: "position",     // optional sort mode (task cursors only; absent for other kinds)
  s: "<signature>"   // base64url(HMAC-SHA256(secret, `${v}|${k}|${p}|${i}|${m}`)).slice(0, 16)
}))
```

`m` is optional: task cursors carry the sort mode that produced them (`created_at`, `due_date`
or `position`), so replaying one under a different ordering is detected (ADR 0018). Cursors for
the other kinds omit `m`. When `m` is absent the signature input ends with a trailing `|`
(`v|k|p|i|`), and a cursor whose `m` is stripped or altered without re-signing fails
verification.

### Verification

- `decodeCursor` decodes, requires `v === "2"`, a known `k`, string `p`/`i`/`s`, and `m` as a
  string when present, recomputes the signature (including `m`) and compares it with
  `timingSafeEqual`. Any failure returns `null`.
- `decodeCursorStrict` is called at the service boundary and turns `null` (or a cursor of the
  wrong kind for that connection) into `INVALID_INPUT` — “Invalid or tampered pagination
  cursor”. Repositories use the lenient variant internally and never emit a partially decoded
  cursor.
- Rejecting an unknown `v` is deliberate: a future format bumps the version, adds fields and
  ships a decoder that accepts the new version. There is no downgrade path and no silent
  best-effort parse.
- **Version 2** adds `m` to the signed input. Version-1 cursors minted before this change are
  rejected fail-closed with `INVALID_INPUT`; there is no migration path. A client holding one
  restarts at the first page, which is the same recovery as a secret rotation.

### Secret

- Read from the dedicated `CURSOR_HMAC_SECRET` (minimum 32 characters), validated by the Zod
  env schema at boot. It is deliberately **not** shared with `JWT_SECRET`, so rotating one does
  not invalidate the other.
- In production, a missing or short secret throws instead of falling back to a hard-coded
  value; the development/test fallback exists only so unit tests can exercise the codec without
  booting env.
- Rotation invalidates outstanding cursors; clients recover by requesting the first page again.

### Deliberate non-features

- **No TTL or expiry.** A cursor authorizes nothing; it only names a position inside a result
  set the caller can already read. Expiry would break long-lived open tabs and add clock
  handling without a security gain.
- **No user, organization or filter binding.** Sort mode for task cursors is signed (above), but
  the filter that produced the result set is not. RLS scopes every query, so a replayed cursor
  from another tenant returns that tenant's rows never; at worst it starts the caller's own page
  at an odd position. Binding would add fields and a membership lookup per page.
- **No encryption.** The payload is readable base64url. It contains a sort value and a UUID the
  caller already received in the previous page; it contains no secret or PII.
- **Truncated signature.** 16 base64url characters is 96 bits of HMAC. Forgery is infeasible
  online, and the truncation keeps cursors short. The full digest is not needed because a
  cursor is not a capability.

## Consequences

- **Good:** tampering, a wrong kind and a stale version all fail closed with `INVALID_INPUT`;
  no existence information is revealed by the error.
- **Good:** the envelope is URL- and header-safe; the version field makes format changes
  explicit and testable (`tests/cursor.test.ts` covers round-trip, flipped signature, version,
  kind, malformed input and cross-tenant replay).
- **Cost:** rotating the HMAC secret invalidates every open page. Acceptable: the client
  restarts at page 1.
- **Cost:** the signature covers the version, kind, position, id and task sort mode, but not the
  whole filter. Replaying a task cursor under a different sort mode is rejected with
  `INVALID_INPUT`; replaying it with a different filter of the same sort mode yields a valid but
  arbitrary starting point, not an access-control bypass.

## When I would revisit this

- Cursors become capability-bearing (signed download links, shareable board views) → bind them
  to the user and an expiry, and use the full-length signature.
- Seamless secret rotation is required → support a key id in the envelope and verify against
  the current and previous key during a rotation window.
- Internal positions must be hidden from clients (competitive or privacy reason) → encrypt the
  payload; the version byte makes that a new `v`.
