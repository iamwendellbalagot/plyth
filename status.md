# Status

## Current state — Updated `README.md` with badges & `fingerprintErrorOutput` docs (2026-12-07)

- **Updated `README.md`:** Added live `Fast Check` (`build.yml`), npm `plyth-core`, and MIT license badges, and documented `fingerprintErrorOutput` in the programmatic API section (shared with Rook's circuit breaker and self-healing error memory).
- **Validation:** Verified `npm run build`, `npm test` (`10/10` passed), and `git diff --check`.

## Previous state — Added fast `.github/workflows/build.yml` check (2026-12-07)

- **Added fast PR/`main` workflow (`.github/workflows/build.yml`):** Triggers on `push` to `main`, `pull_request` targeting `main`, and `workflow_dispatch`, running `npm ci`, `npm run build`, `npm test`, and `npm pack --dry-run` on `ubuntu-latest` (Node `22.19.0`).
- **Validation:** Verified YAML syntax (`YAML.load_file`), `npm run build`, `npm test` (`10/10` passed), `npm pack --dry-run`, and `git diff --check`.

## Previous state — PLYTH v0.2.0 standalone circuit breaker (2026-12-07)

- **Detached from Rook & pivoted to standalone circuit breaker:** Removed legacy v0.1 Rook-specific wrappers (`baseline.ts`, `change-review.ts`, `inference-flow.ts`, `statistics.ts`, `trace.ts`, `docs/rook.md`) and rebuilt `src/` from scratch as **"the deterministic circuit breaker for coding agents"** (`plyth-core@0.2.0`, exposing both `plyth` and `plyth-core` CLI bins).
- **Implemented zero-LLM deterministic auditors (`src/auditors/`):**
  - `diff-parser.ts`: Unified git diff parser with single-line hunk support and synthetic diff builder.
  - `test-integrity.ts`: Detects `.skip`/`.only`/`#[ignore]`/`@pytest.mark.skip`, tautology assertions, and net assertion removals.
  - `escape-hatches.ts`: Detects `as any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `biome-ignore`, `#[allow(...)]`, `# type: ignore`, `# noqa`, and empty `catch {}` blocks.
  - `blast-radius.ts`: Flags newly added manifest dependencies (`package.json`, `Cargo.toml`) and configurable file/line churn thresholds.
  - `reuse-hints.ts`: Bounded repo helper scanner surfacing concrete sibling utilities when similar local helpers are introduced.
- **Implemented stateful `CircuitBreaker`, adapters, and CLI (`src/breaker.ts`, `src/audit.ts`, `src/state-store.ts`, `src/adapters/{claude-code,generic}.ts`, `src/cli.ts`, `bin/plyth.mjs`):**
  - Trips on same-region edit churn (`maxRegionEdits`), `A -> B -> A` edit oscillation, repeated identical failures, `E1 -> E2 -> E1` error ping-pong, and post-failure integrity escapes, resetting cleanly on passing checks.
  - Supports `plyth check [--staged] [--base <ref>] [--strict] [--json]`, `plyth hook claude-code`, `plyth hook generic`, `plyth init claude-code`, `plyth status`, and `plyth reset`.
- **Historical archives preserved:** `evals/` remains untouched.
- **Validation:** `npm run build`, `npm test` (`tests/diff-auditors.test.mjs`, `tests/breaker.test.mjs`, `tests/adapters-cli.test.mjs` — 10/10 passed), compiled CLI smoke (`plyth --help`, `plyth init claude-code`, piped `hook generic`), `npm pack --dry-run` (`20.0 kB` gzipped / `74.8 kB` unpacked, 32 files), and `git diff --check`.

## Next

- Wire real-world Claude Code hook dogfooding and benchmark on multi-file failure-recovery tasks before cutting a `0.2.0` npm release (publish only when explicitly authorized).
