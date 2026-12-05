# Prompting strategy

How the AI was used on this assessment, and where its output was accepted, corrected or rejected.
The running detail is in [`PROMPT_LOG.md`](PROMPT_LOG.md); the raw session exports are in
[`raw/`](raw/), generated verbatim from the local OpenCode session store by
`scripts/export-opencode-transcript.mjs`.

## Phase gates instead of one giant prompt

Every phase had a written exit gate in `docs/PLAN.md` and `AGENTS.md`. A prompt asked for one
phase, named the gate, and required the agent to stop after printing a short summary. That kept the
review surface small: I could reject a schema decision in Phase 1 without untangling it from a
half-built web app. It also made "done" checkable — a phase ended only when the stated gate passed,
not when the model said it looked good.

## Evidence over claims

Prompts required proof attached to a number: the command, the artifact path, or the failing test.
Measurements carry MEASURED / REPORTED / PROPOSED labels, and an unlabelled number was treated as a
defect. Concrete examples where this changed the deliverable:

- Phase 2: EXPLAIN (ANALYZE, BUFFERS) output had to be saved as files, not paraphrased. The
  seq-scan on the summary aggregate was published as a known limitation.
- Phase 6: publishing benchmark numbers was blocked until two real cursor defects (signature
  precision and a microsecond skip/repeat) were fixed in production and the harness workaround was
  removed. A workaround would have made page 2 look healthy while it was broken.
- Phase 7: an independent review pass caught a false index claim, page-level ratios presented as
  board-level ones, and a "no field stricter" claim contradicted by the `first` default. All three
  were corrected in the RFC rather than argued around.

## Independence where it matters

For Part 1.3 the critique prompt excluded `ai-transcript/`, `docs/PROGRESS.md` and this commentary,
and allowed read-only probes in rolled-back transactions. The point was to get a critique that had
not read my own conclusions. The same pattern applied to review passes: a fresh reviewer with the
diff and the requirement, not my reasoning about the diff.

## Validation loops, not acceptance loops

The default instruction was "verify, then tell me what you verified". Several times that produced a
different answer than the first draft:

- `jsdom@31`, `graphql@17` and TypeScript 7 were each rejected after their engine/peer constraints
  were checked against the pinned toolchain — not because the newer version looked risky.
- The first resolver wiring had a real N+1; the per-request DataLoader cache fixed it, and a
  statement-count test now guards the fix.
- The Phase 4 services were consolidated from eleven prescribed files into three cohesive services
  plus authorization and loaders, because the split added files without adding boundaries.

## Where the model is not trusted

The model never writes the human analysis, never fabricates or hand-edits `ai-transcript/raw/`, and
does not commit to the repository on its own during packaging. Raw exports are generated from
session storage, not written by the model. Product constraints stayed explicit in
every prompt: parameterised SQL only, membership-derived tenancy, `NOT_FOUND` for cross-tenant
access, no tokens in `localStorage`, no `dangerouslySetInnerHTML`. Those are review criteria, not
suggestions.

## What I would change next time

Two gaps are visible in hindsight. First, the raw transcript export was deferred; the assignment
wants the complete session history, and capturing it phase-by-phase is cheaper than reconstructing
it at the end. The retrospective export works (every session for this project was still in local
storage), but it needed a custom reader because the CLI export could not see these sessions.
Second, earlier review passes should have been scheduled before publication points
(the RFC and the benchmark doc), not after — the corrections were good, but each cost a full pass.
