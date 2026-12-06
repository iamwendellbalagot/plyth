# PLYTH — The Deterministic Circuit Breaker for Coding Agents

**Keep coding agents honest — in milliseconds, with zero extra LLM tokens.**

[![Fast Check](https://github.com/iamwendellbalagot/plyth/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/iamwendellbalagot/plyth/actions/workflows/build.yml)
[![npm](https://img.shields.io/npm/v/plyth-core?color=1f883d)](https://www.npmjs.com/package/plyth-core)
[![License: MIT](https://img.shields.io/github/license/iamwendellbalagot/plyth?color=222222)](LICENSE)

PLYTH is a zero-dependency, static-analysis guardrail and circuit breaker that runs inside agent loops (`PostToolUse` / `Stop` hooks), CI pipelines, or local git diffs. It does not call an LLM, never hallucinates, and fails fast when an agent starts thrashing or faking green checks.

## Why PLYTH Exists

Telling an agent *"write minimal code and don't break tests"* in a system prompt only goes so far. Under pressure after a failed build, agents routinely:

- **Weaken tests** (`.skip`, `.only`, `#[ignore]`, deleted assertions, `assert(true)`)
- **Drop silent escapes** (`as any`, `@ts-ignore`, `eslint-disable`, `#[allow(...)]`, empty `catch {}`)
- **Thrash in place** (editing the same 30 lines 3+ times or bouncing `A -> B -> A` without progress)
- **Ping-pong errors** (alternating between Error A and Error B while ignoring root cause)
- **Reimplement existing repo utilities** (writing a local helper when a sibling utility already exists)

PLYTH catches all of these **deterministically** from the live diff and tool/check history.

---

## Quick Start

### 1. Audit your current Git diff

```sh
npx plyth-core check
npx plyth-core check --staged --strict
npx plyth-core check --json
```

Exit codes for `plyth check`:
- `0` — Clean (or warnings only when `--strict` is omitted)
- `1` — Warnings/reuse hints detected (with `--strict`)
- `2` — Hard integrity trip (e.g., skipped tests or net assertion deletions)

### 2. Wire into Claude Code (2-minute setup)

Print a ready-to-paste `.claude/settings.json` hook configuration:

```sh
npx plyth-core init claude-code
```

Hook snippet:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|Bash",
        "hooks": [{ "type": "command", "command": "npx plyth hook claude-code" }]
      }
    ],
    "Stop": [
      {
        "hooks": [{ "type": "command", "command": "npx plyth hook claude-code" }]
      }
    ]
  }
}
```

Inspect or clear local circuit-breaker state (stored privately in `.plyth/state.json`):

```sh
plyth status
plyth reset
```

### 3. Generic JSON Hook (Any Agent / Custom Harness)

Pipe JSON events into `plyth hook generic`:

```json
{ "event": "check", "command": "pnpm test", "outcome": "fail", "output": "TS2322..." }
{ "event": "edit", "file": "src/auth.ts", "addedText": "return x as any;" }
{ "event": "stop", "diffText": "..." }
{ "event": "reset" }
```

Each call returns a structured `CircuitVerdict` (`"ok" | "soft_trip" | "hard_trip"`), `trips`, `findings`, `reuseHints`, and actionable `guidance`.

---

## Programmatic API

```ts
import {
  auditDiff,
  CircuitBreaker,
  fingerprintErrorOutput,
} from "plyth-core";

// Single-shot static audit (with optional repo root for sibling reuse hints)
const verdict = auditDiff(gitDiffText, process.cwd());

// Stateful loop breaker + normalized error fingerprinting (also used by Rook's self-healing memory)
const fp = fingerprintErrorOutput("src/app.ts:42:7 - error TS2322 (120ms)");
const breaker = new CircuitBreaker({ maxRegionEdits: 3, maxSameError: 2 });
breaker.recordCheck({ command: "pnpm test", outcome: "fail", output: "TS2322" });
const afterEdit = breaker.recordEdit({
  file: "src/client.ts",
  addedText: "const x = raw as any;",
});
// afterEdit.state === "hard_trip"
```

---

## Development

```sh
npm run build
npm test
```

Legacy v0.1 evaluation archives remain in `evals/` for historical reference.
