import { resolve } from "node:path";
import { auditDiff } from "./audit.ts";
import { handleClaudeCodeHook } from "./adapters/claude-code.ts";
import { handleGenericHook } from "./adapters/generic.ts";
import { readGitDiff } from "./git-diff.ts";
import { readBreakerSnapshot, resetBreaker } from "./state-store.ts";
import type { CircuitVerdict } from "./types.ts";

export interface CliIO {
  readStdin: () => Promise<string>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIO = {
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString("utf8");
  },
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export function printUsage(): string {
  return [
    "PLYTH — Deterministic circuit breaker and diff-integrity guardrails for coding agents",
    "",
    "Usage:",
    "  plyth check [--cwd DIR] [--staged] [--base REF] [--strict] [--json]",
    "  plyth hook claude-code [--cwd DIR]   (reads Claude Code hook JSON on stdin)",
    "  plyth hook generic [--cwd DIR]       (reads GenericHookPayload JSON on stdin)",
    "  plyth init claude-code               (prints .claude/settings.json hook config)",
    "  plyth status [--cwd DIR] [--json]",
    "  plyth reset [--cwd DIR]",
    "",
  ].join("\n");
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function formatVerdictHuman(verdict: CircuitVerdict): string {
  if (verdict.state === "ok") {
    return `${verdict.summary}\n`;
  }
  return `${verdict.guidance}\n`;
}

export async function runCli(
  argv = process.argv.slice(2),
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    io.stdout(printUsage());
    return 0;
  }

  const command = argv[0];
  const rest = argv.slice(1);
  const cwd = resolve(getFlagValue(rest, "--cwd") ?? process.cwd());
  const asJson = rest.includes("--json");

  if (command === "check") {
    const staged = rest.includes("--staged");
    const base = getFlagValue(rest, "--base");
    const strict = rest.includes("--strict");
    const diffText = readGitDiff(cwd, { staged, base });
    const verdict = auditDiff(diffText, cwd);
    io.stdout(
      asJson ? `${JSON.stringify(verdict, null, 2)}\n` : formatVerdictHuman(verdict),
    );
    if (verdict.state === "hard_trip") return 2;
    if (strict && verdict.state !== "ok") return 1;
    return 0;
  }

  if (command === "hook") {
    const adapter = rest[0];
    const raw = (await io.readStdin()).trim();
    const payload = raw ? (JSON.parse(raw) as unknown) : {};

    if (adapter === "claude-code") {
      const { response } = await handleClaudeCodeHook(
        payload as Parameters<typeof handleClaudeCodeHook>[0],
        cwd,
      );
      io.stdout(`${JSON.stringify(response)}\n`);
      return 0;
    }

    if (adapter === "generic") {
      const verdict = await handleGenericHook(
        payload as Parameters<typeof handleGenericHook>[0],
        cwd,
      );
      io.stdout(`${JSON.stringify(verdict)}\n`);
      return 0;
    }

    io.stderr(`Unknown hook adapter: ${adapter ?? "(missing)"}\n`);
    return 1;
  }

  if (command === "init" && rest[0] === "claude-code") {
    const snippet = {
      hooks: {
        PostToolUse: [
          {
            matcher: "Edit|Write|MultiEdit|Bash",
            hooks: [{ type: "command", command: "npx plyth hook claude-code" }],
          },
        ],
        Stop: [
          {
            hooks: [{ type: "command", command: "npx plyth hook claude-code" }],
          },
        ],
      },
    };
    io.stdout(`${JSON.stringify(snippet, null, 2)}\n`);
    return 0;
  }

  if (command === "status") {
    const snapshot = await readBreakerSnapshot(cwd);
    if (asJson) {
      io.stdout(`${JSON.stringify(snapshot ?? { version: 1, empty: true }, null, 2)}\n`);
      return 0;
    }
    if (!snapshot) {
      io.stdout(`PLYTH circuit breaker (${cwd}): idle (no active trip state)\n`);
      return 0;
    }
    io.stdout(
      [
        `PLYTH circuit breaker (${cwd}):`,
        `  edits since last pass: ${snapshot.totalEditsSincePass}`,
        `  recent failures: ${snapshot.recentFailures.length}`,
        `  tracked files: ${Object.keys(snapshot.fileEdits).length}`,
        `  total trips: ${snapshot.trippedCount}`,
        `  last check: ${snapshot.lastCheck ? `${snapshot.lastCheck.outcome} (${snapshot.lastCheck.command})` : "none"}`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  if (command === "reset") {
    await resetBreaker(cwd);
    io.stdout("PLYTH circuit breaker state cleared.\n");
    return 0;
  }

  io.stderr(`Unknown command: ${command}\n\n${printUsage()}`);
  return 1;
}
