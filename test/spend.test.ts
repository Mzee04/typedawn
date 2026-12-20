import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ShiftConfig } from "../src/config.ts";
import { NightMailbox } from "../src/handoff/mailbox.ts";
import { Ledger, readLedger, type LedgerEvent } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import { createFakeReportTool, readEffects } from "../src/shift/fake-file-tool.ts";
import { createHandoffFileTool } from "../src/shift/file-step.ts";
import {
  createNightGuard,
  failedProbeMs,
  PROBE_INTERVAL_MS,
  PROVIDER_GIVE_UP_MS,
  providerStreak,
  waitIsOpen,
  withEndOfNightRetry,
} from "../src/shift/night-guard.ts";
import { createOmegaSpendLedger, expectedFileCostUsd, fileAtCap, mayStartFile, nightLimits, nightSpend, sessionCapUsd } from "../src/spend.ts";
import { writeAudit } from "../src/verifier/verdict.ts";
import { makeTempDir } from "./helpers.ts";
import { makeShiftPlan, NIGHT, runShift } from "./shift-helpers.ts";

const config = { nightlySpendCapUsd: 12, perFileCapUsd: 2.5, workRoot: "/opt/typedawn-work" } as ShiftConfig;

function spend(file: string, sessionId: string, attempt: number, usd: number, coveredUsd = 0) {
  return { type: "spend" as const, file, sessionId, attempt, usd, coveredUsd, inputTokens: 1, outputTokens: 1, nightTotalUsd: 0, capUsd: 12 };
}

function setup(count = 4) {
  const dir = makeTempDir("spend-");
  const plan = makeShiftPlan(count);
  const paths = runPaths(dir, "runs", NIGHT);
  const ledger = new Ledger(paths.ledger, NIGHT);
  const events = (): LedgerEvent[] => readLedger(paths.ledger).events;
  return { dir, plan, paths, ledger, events };
}

describe("nightSpend", () => {
  it("counts each (sessionId, attempt) once and splits covered from paid", () => {
    const s = setup();
    s.ledger.append(spend("f1.ts", "a", 1, 1, 0.4));
    s.ledger.append(spend("f1.ts", "a", 1, 1, 0.4));
    s.ledger.append(spend("f1.ts", "a", 2, 0.5, 0));
    s.ledger.append(spend("f2.ts", "b", 1, 2, 2));
    const total = nightSpend(s.events());
    expect(total.estimatedUsd).toBeCloseTo(3.5);
    expect(total.coveredUsd).toBeCloseTo(2.4);
    expect(total.paidUsd).toBeCloseTo(1.1);
  });

  it("records zero for Omega's echo model ledger", () => {
    const ledger = createOmegaSpendLedger(config);
    expect(ledger.snapshot().usd).toBe(0);
    expect(ledger.policy.maxRunUsd).toBe(12);
  });

  it("expects perFileCapUsd before the first accepted file, then the mean", () => {
    const s = setup();
    expect(expectedFileCostUsd(s.events(), config)).toBe(2.5);
    s.ledger.append(spend("f1.ts", "a", 1, 1));
    s.ledger.append({ type: "accepted", file: "f1.ts", commit: "c", proofs: [], diffStat: "" });
    s.ledger.append(spend("f2.ts", "b", 1, 3));
    s.ledger.append({ type: "accepted", file: "f2.ts", commit: "c", proofs: [], diffStat: "" });
    expect(expectedFileCostUsd(s.events(), config)).toBe(2);
    expect(mayStartFile(s.events(), config).start).toBe(true);
  });

  it("shrinks the session cap as the night's spend grows and counts a session's earlier spend", () => {
    const s = setup();
    expect(nightLimits(s.events(), config, null).sessionCostCapUsd).toBe(2.5);
    s.ledger.append(spend("f1.ts", "a", 1, 10));
    expect(nightLimits(s.events(), config, null).sessionCostCapUsd).toBe(2);
    expect(sessionCapUsd(s.events(), config, "a")).toMatchObject({ capUsd: 2.5, spentUsd: 10 });
    s.ledger.append(spend("f2.ts", "b", 1, 1.5));
    expect(sessionCapUsd(s.events(), config, "b")).toMatchObject({ capUsd: 2, spentUsd: 1.5, roomUsd: 0.5 });
  });
});

function fileTool(s: ReturnType<typeof setup>, guard: ReturnType<typeof createNightGuard>) {
  const mailbox = new NightMailbox(s.paths, NIGHT);
  return createHandoffFileTool({
    plan: s.plan,
    ledger: s.ledger,
    mailbox,
    guard,
    work: async ({ file }) => {
      s.ledger.append(spend(`${file.slug}.ts`, `sess_${file.slug}`, 1, 5));
      return { summary: "typed" };
    },
    verify: async ({ file }) => {
      s.ledger.append({ type: "accepted", file: `${file.slug}.ts`, commit: "c", proofs: [], diffStat: "" });
      return { ok: true, summary: "ok", evidenceSeqs: [] };
    },
  });
}

describe("before each file", () => {
  it("parks the file that would pass the cap and all the rest, finishes capped, and still reports", async () => {
    const s = setup();
    const guard = createNightGuard({ config, paths: s.paths, plan: s.plan, ledger: s.ledger });
    const effects = join(s.dir, "effects.jsonl");
    const result = await runShift({ plan: s.plan, paths: s.paths, ledger: s.ledger, fileTool: fileTool(s, guard), reportTool: createFakeReportTool(effects) });
    expect(result.status).toBe("capped");
    const events = s.events();
    expect(events.filter((e) => e.type === "accepted").map((e) => e.file)).toEqual(["f1.ts", "f2.ts"]);
    const parked = events.filter((e) => e.type === "parked");
    expect(parked.map((e) => (e.type === "parked" ? [e.file, e.reason] : []))).toEqual([["f3.ts", "spend-cap"], ["f4.ts", "spend-cap"]]);
    expect(events.filter((e) => e.type === "shift_finished")).toHaveLength(1);
    expect(readEffects(effects).filter((e) => e.tool === "report")).toHaveLength(1);
  });

  it("starts every file while under the cap", async () => {
    const s = setup(2);
    const guard = createNightGuard({ config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: s.ledger });
    const effects = join(s.dir, "effects.jsonl");
    const result = await runShift({ plan: s.plan, paths: s.paths, ledger: s.ledger, fileTool: fileTool(s, guard), reportTool: createFakeReportTool(effects) });
    expect(result.status).toBe("done");
    expect(s.events().filter((e) => e.type === "parked")).toHaveLength(0);
  });
});

/** A fake wall clock: `sleep` advances it by the ask plus a queued simulated host sleep. */
function fakeClock(jumps: number[] = []) {
  const clock = { t: Date.parse("2026-12-20T00:00:00.000Z"), sleeps: [] as number[] };
  return {
    clock,
    sleep: async (ms: number) => void (clock.sleeps.push(ms), (clock.t += ms + (jumps.shift() ?? 0))),
    now: () => new Date(clock.t),
  };
}

function parkProvider(s: ReturnType<typeof setup>, slugs: string[]) {
  for (const slug of slugs) {
    s.ledger.append({ type: "parked", file: `${slug}.ts`, reason: "provider-unavailable", detail: "dropped" });
    writeAudit(s.paths, {
      slug, path: `${slug}.js`, to: `${slug}.ts`, state: "parked",
      attempts: [{ attempt: 1, sessionId: `sess_${slug}`, costUsd: 0, checks: [], rejectedCheck: null, messages: [], verdict: "parked" }],
      verdict: "parked", parkReason: "provider-unavailable", commit: null, summary: "", evidenceSeqs: [], totalCostUsd: 0, startedAt: "", finishedAt: null,
    });
  }
}

describe("provider outage", () => {
  it("three drops then a successful probe carries on with the next file", async () => {
    const s = setup();
    parkProvider(s, ["f1", "f2", "f3"]);
    expect(providerStreak(s.events())).toBe(3);
    const sleeps: number[] = [];
    const fc = fakeClock();
    const probed: string[] = [];
    let n = 0;
    const guard = createNightGuard({
      config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: s.ledger,
      sleep: async (ms) => void (sleeps.push(ms), (fc.clock.t += ms)),
      now: fc.now,
      probe: async (t) => {
        probed.push(t.sessionId);
        n += 1;
        return { ok: n >= 2, detail: n >= 2 ? "answered" : "failed", costUsd: 0 };
      },
    });
    expect(await guard.before(s.plan.files[3]!)).toBe("go");
    expect(sleeps.every((ms) => ms === 15_000)).toBe(true);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(2 * PROBE_INTERVAL_MS);
    expect(probed).toEqual(["sess_f3", "sess_f3"]);
    const waits = s.events().filter((e) => e.type === "provider_wait").map((e) => (e.type === "provider_wait" ? e.phase : ""));
    expect(waits).toEqual(["start", "probe", "probe", "recovered"]);
    expect(providerStreak(s.events())).toBe(0);
    expect(waitIsOpen(s.events())).toBe(false);
  });

  it("a probe wait that the Mac sleeps through is measured and ledgered as host_slept", async () => {
    const s = setup();
    parkProvider(s, ["f1", "f2", "f3"]);
    const fc = fakeClock([0, 0, 3_600_000]);
    const guard = createNightGuard({
      config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: s.ledger, ...fc,
      probe: async () => ({ ok: true, detail: "answered", costUsd: 0 }),
    });
    expect(await guard.before(s.plan.files[3]!)).toBe("go");
    const probe = s.events().find((e) => e.type === "provider_wait" && e.phase === "probe");
    expect(probe).toMatchObject({ waitMs: 3_645_000 });
    expect(fc.clock.sleeps.length).toBeLessThan(PROBE_INTERVAL_MS / 15_000);
    expect(s.events().filter((e) => e.type === "host_slept")).toMatchObject([{ gapMs: 3_600_000, during: "provider_wait" }]);
  });

  it("gives up with provider-down after 3 hours of failed probes", async () => {
    const s = setup();
    parkProvider(s, ["f1", "f2", "f3"]);
    let probes = 0;
    const guard = createNightGuard({
      config, paths: s.paths, plan: s.plan, ledger: s.ledger, ...fakeClock(),
      probe: async () => ((probes += 1), { ok: false, detail: "down", costUsd: 0 }),
    });
    expect(await guard.before(s.plan.files[3]!)).toBe("stop");
    expect(probes).toBe(PROVIDER_GIVE_UP_MS / PROBE_INTERVAL_MS);
    expect(failedProbeMs(s.events())).toBe(PROVIDER_GIVE_UP_MS);
    expect(s.events().at(-1)).toMatchObject({ type: "shift_finished", status: "provider-down" });
    expect(await guard.before(s.plan.files[3]!)).toBe("stop");
  });

  it("a kill during a wait resumes into the wait, not a new one", async () => {
    const s = setup();
    parkProvider(s, ["f1", "f2", "f3"]);
    const crash = createNightGuard({
      config, paths: s.paths, plan: s.plan, ledger: s.ledger, ...fakeClock(),
      probe: async () => {
        throw new Error("killed");
      },
    });
    await expect(crash.before(s.plan.files[3]!)).rejects.toThrow("killed");
    expect(waitIsOpen(s.events())).toBe(true);
    // A new process: new ledger object over the same file.
    const again = new Ledger(s.paths.ledger, NIGHT);
    const guard = createNightGuard({
      config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: again, ...fakeClock(),
      probe: async () => ({ ok: true, detail: "answered", costUsd: 0 }),
    });
    expect(await guard.before(s.plan.files[3]!)).toBe("go");
    expect(s.events().filter((e) => e.type === "provider_wait" && e.phase === "start")).toHaveLength(1);
  });

  it("gives a permission-refused file one fresh try (no session) before the report", async () => {
    const s = setup();
    s.ledger.append({ type: "parked", file: "f1.ts", reason: "permission-refused", detail: "permission: shell, grep" });
    const retried: (string | null)[] = [];
    const guard = createNightGuard({
      config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: s.ledger,
      retryParked: async (_context, sessionId) => {
        retried.push(sessionId);
        s.ledger.append({ type: "parked", file: "f1.ts", reason: "permission-refused", detail: "again" });
        return { ok: false, summary: "", evidenceSeqs: [] };
      },
    });
    expect((await guard.retryProviderParked()).tried).toEqual(["f1"]);
    expect(retried).toEqual([null]);
    expect((await guard.retryProviderParked()).tried).toEqual([]);
  });

  it("before the report, retries each provider-parked file once, if the cap allows", async () => {
    const s = setup();
    parkProvider(s, ["f1", "f2"]);
    const retried: string[] = [];
    const guard = createNightGuard({
      config: { ...config, nightlySpendCapUsd: 100 }, paths: s.paths, plan: s.plan, ledger: s.ledger,
      retryParked: async ({ file }, sessionId) => {
        retried.push(`${file.slug}:${sessionId}`);
        s.ledger.append({ type: "accepted", file: `${file.slug}.ts`, commit: "c", proofs: [], diffStat: "" });
        return { ok: file.slug === "f1", summary: "", evidenceSeqs: [] };
      },
    });
    const effects = join(s.dir, "effects.jsonl");
    const tool = withEndOfNightRetry(createFakeReportTool(effects), guard);
    await tool.execute({ night: NIGHT } as never, {} as never);
    expect(retried).toEqual(["f1:sess_f1", "f2:sess_f2"]);
    expect(readEffects(effects).filter((e) => e.tool === "report")).toHaveLength(1);
    expect((await guard.retryProviderParked()).tried).toEqual([]);

    const atCap = setup();
    parkProvider(atCap, ["f1"]);
    atCap.ledger.append(spend("f1.ts", "sess_f1", 1, 2.5));
    let resumed = 0;
    const stay = createNightGuard({ config: { ...config, nightlySpendCapUsd: 100 }, paths: atCap.paths, plan: atCap.plan, ledger: atCap.ledger, retryParked: async () => ((resumed += 1), { ok: true, summary: "", evidenceSeqs: [] }) });
    expect((await stay.retryProviderParked()).tried).toEqual([]);
    expect(resumed).toBe(0);
    expect(fileAtCap(atCap.events(), config, "f1.ts")).toBe(true);
    expect(fileAtCap(atCap.events(), config, "f2.ts")).toBe(false);

    const capped = setup();
    parkProvider(capped, ["f1"]);
    capped.ledger.append(spend("x.ts", "z", 1, 11));
    const none = createNightGuard({ config, paths: capped.paths, plan: capped.plan, ledger: capped.ledger, retryParked: async () => ({ ok: true, summary: "", evidenceSeqs: [] }) });
    expect((await none.retryProviderParked()).tried).toEqual([]);
  });
});
