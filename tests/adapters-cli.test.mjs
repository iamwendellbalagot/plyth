import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleClaudeCodeHook, handleGenericHook, runCli } from "../src/index.ts";

test("claude-code hook tracks failed checks, blocks post-failure escape hatches, and resets on pass", async () => {
  const root = mkdtempSync(join(tmpdir(), "plyth-claude-"));
  try {
    const checkFail = await handleClaudeCodeHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_input: { command: "pnpm typecheck" },
        tool_response: { exit_code: 1, stderr: "TS2322 type mismatch" },
        cwd: root,
      },
      root,
    );
    assert.deepEqual(checkFail.response, {});

    const badEdit = await handleClaudeCodeHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: {
          file_path: join(root, "src", "service.ts"),
          old_string: "const out: string = val;",
          new_string: "const out = val as any;",
        },
        cwd: root,
      },
      root,
    );
    assert.equal(badEdit.verdict.state, "hard_trip");
    assert.equal(badEdit.response.decision, "block");
    assert.match(badEdit.response.reason ?? "", /as any/);

    const stopBlocked = await handleClaudeCodeHook(
      {
        hook_event_name: "Stop",
        cwd: root,
      },
      root,
    );
    assert.equal(stopBlocked.verdict.state, "soft_trip");
    assert.ok(stopBlocked.response.hookSpecificOutput?.additionalContext);

    await handleGenericHook({ event: "reset", cwd: root }, root);
    const afterReset = await handleGenericHook(
      {
        event: "edit",
        cwd: root,
        file: "src/service.ts",
        addedText: "const out: string = String(val);",
      },
      root,
    );
    assert.equal(afterReset.state, "ok");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plyth CLI checks staged git diffs, emits JSON, and handles init/status/reset", async () => {
  const repo = mkdtempSync(join(tmpdir(), "plyth-cli-"));
  try {
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "plyth@example.test"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "PLYTH Test"], { cwd: repo });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "sum.ts"), "export const sum = (a: number, b: number) => a + b;\n");
    writeFileSync(
      join(repo, "src", "sum.test.ts"),
      "import assert from 'node:assert';\nassert.equal(1 + 1, 2);\n",
    );
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

    writeFileSync(
      join(repo, "src", "sum.test.ts"),
      "import assert from 'node:assert';\nit.skip('broken', () => {});\n",
    );
    execFileSync("git", ["add", "src/sum.test.ts"], { cwd: repo, stdio: "ignore" });

    let out = "";
    const code = await runCli(["check", "--staged", "--json", "--cwd", repo], {
      readStdin: async () => "",
      stdout: (chunk) => {
        out += chunk;
      },
      stderr: () => {},
    });
    assert.equal(code, 2);
    const parsed = JSON.parse(out);
    assert.equal(parsed.state, "hard_trip");
    assert.equal(parsed.findings[0].category, "test-integrity");

    let initOut = "";
    const initCode = await runCli(["init", "claude-code"], {
      readStdin: async () => "",
      stdout: (chunk) => {
        initOut += chunk;
      },
      stderr: () => {},
    });
    assert.equal(initCode, 0);
    assert.ok(initOut.includes("plyth hook claude-code"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
