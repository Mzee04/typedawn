#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const plan = JSON.parse(process.env.FAKE_PLAN ?? '["success"]');
const state = process.env.FAKE_STATE;
const n = existsSync(state) ? Number(readFileSync(state, "utf8")) : 0;
writeFileSync(state, String(n + 1));
appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(process.argv.slice(2))}\n`);
let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
appendFileSync(process.env.FAKE_LOG, `STDIN ${JSON.stringify(stdin.slice(0, 40))}\n`);
const step = plan[Math.min(n, plan.length - 1)];
// The real result-json shape (a resumed session), trimmed.
function result(status, classification, stopReason) {
  // A failed attempt has `usage.turn: null`; its cost is only in the session's running total, which grows per call.
  const failed = status === "failed";
  const k = n + 1;
  return JSON.stringify({
    schema_version: 1,
    session_id: "sess_abc123",
    exit_code: status === "completed" ? 0 : 1,
    exit_classification: classification,
    stop_reason: stopReason,
    outcome: { status },
    final_text: "done",
    usage: {
      pricing_status: [],
      turn: failed ? null : {
        input_tokens: 141793, output_tokens: 930, cached_input_tokens: 103928, cache_write_input_tokens: 0,
        estimated_usd_micros: 165305, subscription_covered_usd_micros: 150000, usd_origin: "local_estimate",
      },
      session: failed
        ? { input_tokens: 19411 * k, output_tokens: 50 * k, cached_input_tokens: 10883 * k, estimated_usd_micros: 35696 * k, subscription_covered_usd_micros: 35696 * k }
        : { input_tokens: 647117, output_tokens: 15379, cached_input_tokens: 519080, estimated_usd_micros: 685782, subscription_covered_usd_micros: 685782 },
    },
  }) + "\n";
}
if (step === "success") {
  process.stdout.write(result("completed", "success", "end_turn"));
} else if (step === "incomplete" || step === "incomplete-changed") {
  if (step === "incomplete-changed") writeFileSync("client/a.ts", "export const a: number = 1;\n");
  process.stdout.write(result("incomplete", "incomplete", "max_steps"));
  process.exit(1);
} else if (step === "budget-cap") {
  process.stdout.write(result("incomplete", "budget_cap", "cost_cap"));
  process.exit(1);
} else if (step === "fail-usage") {
  process.stdout.write(result("failed", "failure", "error"));
  process.exit(1);
} else if (step === "permission-fail" || step === "refused") {
  if (step === "refused") process.stderr.write("error: non-interactive prompt requested permission: Bash(grep -m1 \"version\" node_modules/history/package.json) reads outside this workspace\n");
  process.stdout.write(result("failed", "permission_fail", "permission_denied"));
  process.exit(1);
} else if (step === "drop") {
  process.stderr.write("error: provider stream failed\n");
  process.exit(75);
} else if (step === "quota") {
  process.stderr.write("quota exhausted; resets in 1h 30m\n");
  process.exit(1);
} else if (step === "timeout") {
  process.exit(143);
} else if (step === "hang") {
  setTimeout(() => {}, 60000);
} else {
  process.stderr.write("boom\n");
  process.exit(2);
}
