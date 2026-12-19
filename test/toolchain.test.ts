import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { exec } from "../src/exec.ts";
import { computePlanHash, validatePlan } from "../src/plan.ts";
import { babelEnvs, probeToolchain } from "../src/toolchain.ts";
import { checkCompile } from "../src/verifier/compile.ts";
import { makeTempDir } from "./helpers.ts";
import { writeFakeBabel } from "./fake-babel.ts";
import { scratch } from "./verifier-helpers.ts";

const NODE_BIN = dirname(process.execPath);

async function probe(babelrc: Record<string, unknown> | null) {
  const dir = makeTempDir("tc-");
  writeFakeBabel(dir, babelrc ?? {});
  return probeToolchain({ exec, targetPath: dir, nodeBin: NODE_BIN, folder: "client" });
}

describe("toolchain probe", () => {
  it("reports declare fields that break the build and erased type-only fields", async () => {
    expect(await probe({})).toEqual({ compiler: "babel", declareFields: "breaks-build", typeOnlyFields: "erased" });
  });
  it("reports declare fields that are ok when the config allows them", async () => {
    expect(await probe({ allowDeclareFields: true })).toMatchObject({ declareFields: "ok" });
  });
  it("reports emitted type-only fields, and checks every env", async () => {
    expect(await probe({ allowDeclareFields: true, emitTypeOnlyFields: true })).toMatchObject({ typeOnlyFields: "emitted" });
    expect(await probe({ allowDeclareFields: true, env: { test: {}, production: { emitTypeOnlyFields: true } } })).toMatchObject({
      declareFields: "ok",
      typeOnlyFields: "emitted",
    });
  });
  it("skips cleanly when the target has no Babel", async () => {
    const dir = makeTempDir("tc-");
    expect(await probeToolchain({ exec, targetPath: dir, nodeBin: NODE_BIN, folder: "client" })).toEqual({ compiler: "none" });
  });
  it("lists the envs the .babelrc defines", () => {
    const dir = makeTempDir("tc-");
    expect(babelEnvs(dir)).toEqual([undefined]);
    writeFakeBabel(dir, { env: { test: {}, production: {} } });
    expect(babelEnvs(dir)).toEqual(["test", "production"]);
    writeFakeBabel(dir, { presets: [] });
    expect(babelEnvs(dir)).toEqual([undefined]);
  });
  it("round-trips through the plan, and an old plan reads as no toolchain", () => {
    const base = {
      jsFiles: 0, tsFiles: 0, anyCount: 0, suppressions: 0, typedFileShare: 0,
      tests: { passed: 0, failed: 0 }, typecheck: { errors: 0 }, sonar: null,
    };
    const raw = (toolchain?: unknown) => ({
      version: 1, night: "2026-12-19", target: { path: "/t", fork: "a/b", baseBranch: "d", headSha: "x" },
      createdAt: "now", planHash: computePlanHash([]), skipped: [], files: [],
      caps: { maxFiles: null, spendUsd: 1, retryCap: 1, fileTimeoutMs: 1 },
      baselines: { ...base, ...(toolchain === undefined ? {} : { toolchain }) },
    });
    const hash = (value: ReturnType<typeof raw>) => value;
    const empty = hash(raw());
    expect(validatePlan(empty).baselines.toolchain).toEqual({ compiler: "none" });
    const babel = { compiler: "babel", declareFields: "breaks-build", typeOnlyFields: "emitted" };
    expect(validatePlan(hash(raw(babel))).baselines.toolchain).toEqual(babel);
    expect(validatePlan(hash(raw({ compiler: "none" }))).baselines.toolchain).toEqual({ compiler: "none" });
    expect(() => validatePlan(hash(raw({ compiler: "babel", declareFields: "maybe", typeOnlyFields: "erased" })))).toThrow(/declareFields/);
  });
});

const TOOLCHAIN = { compiler: "babel", declareFields: "breaks-build", typeOnlyFields: "erased" } as const;

async function compile(typed: string, babelrc: Record<string, unknown>, toolchain: typeof TOOLCHAIN | null = TOOLCHAIN) {
  const s = await scratch({ typed });
  writeFakeBabel(s.dir, babelrc);
  return checkCompile({ ...s.context, config: { ...s.context.config, targetNodeBin: NODE_BIN }, ...(toolchain === null ? {} : { toolchain }) });
}

describe("compile check", () => {
  const withDeclare = "export class C {\n  declare text: string;\n}\n";
  const merged = "interface C {\n  text: string;\n}\nexport class C {}\n";

  it("rejects a declare field when the target's Babel cannot compile it", async () => {
    const result = await compile(withDeclare, { env: { test: {}, production: {} } });
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toContain("env test");
      expect(result.messages[0]).toContain("TypeScript 'declare' fields must first be transformed");
      expect(result.messages[0]).not.toContain("code frame");
      expect(result.messages[1]).toContain("this target's Babel cannot compile `declare` fields");
    }
  });
  it("passes an interface-merged class, in every env", async () => {
    const result = await compile(merged, { env: { test: {}, production: {} } });
    expect(result).toMatchObject({ status: "pass", detail: { envs: "test,production" } });
  });
  it("passes a declare field when the config allows it", async () => {
    expect((await compile(withDeclare, { allowDeclareFields: true })).status).toBe("pass");
  });
  it("is skipped without a Babel toolchain, or when the checkout has no Babel", async () => {
    expect(await compile(withDeclare, {}, null)).toMatchObject({ status: "skipped" });
    const s = await scratch({ typed: merged });
    expect(await checkCompile({ ...s.context, config: { ...s.context.config, targetNodeBin: NODE_BIN }, toolchain: TOOLCHAIN })).toMatchObject({
      status: "skipped",
    });
  });
});
