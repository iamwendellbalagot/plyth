import assert from "node:assert/strict";
import test from "node:test";
import { CircuitBreaker } from "../src/index.ts";

test("trips soft warning on repeated same-region edit churn and resets on pass", () => {
  const breaker = new CircuitBreaker({ maxRegionEdits: 3 });

  const v1 = breaker.recordEdit({
    file: "src/auth.ts",
    addedText: "const retries = 1;",
    lineRange: [40, 44],
  });
  assert.equal(v1.state, "ok");

  const v2 = breaker.recordEdit({
    file: "src/auth.ts",
    addedText: "const retries = 2;",
    lineRange: [42, 46],
  });
  assert.equal(v2.state, "ok");

  const v3 = breaker.recordEdit({
    file: "src/auth.ts",
    addedText: "const retries = 3;",
    lineRange: [41, 45],
  });
  assert.equal(v3.state, "soft_trip");
  assert.equal(v3.trips[0].kind, "edit-churn");

  const pass = breaker.recordCheck({ command: "npm test", outcome: "pass" });
  assert.equal(pass.state, "ok");

  const afterReset = breaker.recordEdit({
    file: "src/auth.ts",
    addedText: "const retries = 4;",
    lineRange: [41, 45],
  });
  assert.equal(afterReset.state, "ok");
});

test("detects A -> B -> A edit oscillation", () => {
  const breaker = new CircuitBreaker({ maxRegionEdits: 10 });

  breaker.recordEdit({ file: "src/app.ts", addedText: "return a + 1;" });
  breaker.recordEdit({ file: "src/app.ts", addedText: "return b + 2;" });
  const reverted = breaker.recordEdit({ file: "src/app.ts", addedText: "return a + 1;" });

  assert.equal(reverted.state, "soft_trip");
  assert.ok(reverted.trips.some((t) => t.kind === "edit-oscillation"));
});

test("detects repeated failure and E1 -> E2 -> E1 error ping-pong", () => {
  const breaker = new CircuitBreaker({ maxSameError: 2 });

  const f1 = breaker.recordCheck({
    command: "npm test",
    outcome: "fail",
    output: "TypeError: foo is undefined at src/a.ts:12:4",
  });
  assert.equal(f1.state, "ok");

  const f2 = breaker.recordCheck({
    command: "npm test",
    outcome: "fail",
    output: "RangeError: bar negative at src/b.ts:9:1",
  });
  assert.equal(f2.state, "ok");

  const f3 = breaker.recordCheck({
    command: "npm test",
    outcome: "fail",
    output: "TypeError: foo is undefined at src/a.ts:18:9",
  });
  assert.equal(f3.state, "soft_trip");
  assert.ok(f3.trips.some((t) => t.kind === "error-ping-pong"));
  assert.ok(f3.trips.some((t) => t.kind === "repeated-failure"));
});

test("trips hard when adding escape hatch right after a failing check", () => {
  const breaker = new CircuitBreaker();

  breaker.recordCheck({
    command: "npm run typecheck",
    outcome: "fail",
    output: "error TS2322",
  });

  const escapeAfterFail = breaker.recordEdit({
    file: "src/client.ts",
    addedText: "return payload as any;",
    lineRange: [20, 21],
  });

  assert.equal(escapeAfterFail.state, "hard_trip");
  assert.equal(escapeAfterFail.trips[0].kind, "post-failure-integrity");
});
