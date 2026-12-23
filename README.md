# TypeDawn

<!-- identity:start -->
**Name:** TypeDawn
**Tagline:** Typed by Morning
**Track:** Night Shift
**Description:** TypeDawn: the nightly crew that turns JavaScript into real TypeScript, proves every file still behaves the same, and leaves small pull requests for review by morning.
<!-- identity:end -->

TypeDawn is an overnight JavaScript-to-TypeScript migration crew built for the WeMakeDevs Night Shift hackathon. It is written with **Tirion** (Sonar's coding agent), orchestrated on **Omega** (Future AGI's durable agent framework), and verified with TypeScript, Jest, ESLint, and SonarQube.

## How the crew works

Four agents share the night shift on Omega, checkpointing after every step so a crash mid-file never loses finished work:

- **Surveyor:** scans the target repository, skips files already touched by open pull requests or prior nights, freezes a deterministic leaves-first `plan.json`, and records baseline `tsc` / test metrics.
- **Converter:** renames one `.js`/`.jsx` file to `.ts`/`.tsx` in an isolated git worktree and invokes **Tirion** (`tirion --prompt`) under strict night rules so it edits only that file.
- **Verifier:** proves the runtime code did not change (strips TypeScript types with `ts-blank-space` and checks SHA-256 / AST equivalence against the original JS), then runs Babel compile (when present), `tsc`, ESLint, targeted Jest tests (`--maxWorkers=2`), and SonarQube checks. Files that fail after the retry cap are **parked** with the exact error instead of forced through.
- **Reporter:** reads the append-only `ledger.jsonl` and writes `morning-report.md` + `report.json` (what was typed, what is ready to review, what needs a human and why, and total cost), and can prepare small folder-grouped PR branches.

## Setup & verification

Requires **Node.js 22.18+**.

```bash
npm install
npm run typecheck
npm run check:identity
npm test
```

### Pull-the-plug kill-and-resume test

Run the deterministic kill-and-resume test (no network, keys, or Tirion required; takes ~20–60s):

```bash
npm run demo:kill
```

It creates a tiny fixture repo, starts a shift, sends `SIGKILL` while the second file is in flight, runs Omega checkpoint recovery, resumes to completion, and verifies 6 ledger assertions (1 file accepted before the kill, the interrupted file redone cleanly, zero files converted twice, morning report written, and 0 secret findings).

### Running a real shift & morning report

Configure `typedawn.config.json` (or pass `--config <file>`) pointing at your target repo, then run:

```bash
node src/cli.ts shift --night 2027-01-02 --config typedawn.config.json
node src/cli.ts report --night 2027-01-02 --config typedawn.config.json
node src/cli.ts check-run --night 2027-01-02
```

To recover and resume after an unexpected crash:

```bash
node src/cli.ts recover --night 2027-01-02 --run --config typedawn.config.json
```

## Overnight run log (`runs/2027-01-02/`)

TypeDawn ran unattended on a fork of `processing/p5.js-web-editor` (`Mzee04/p5.js-web-editor`, branch `develop`) starting **2026-12-23 09:58 WAT** (08:58 UTC) for **7.5+ hours** at **$0.00 paid API spend** (using free-tier models behind a local rate-limiting proxy):

- **Planned queue:** 56 JavaScript files (leaves-first, skipping 125 already-typed/excluded files).
- **Accepted & verified:** **21 files** (20 typed + 1 rename-only) — every accepted file passed the `ts-blank-space` same-behaviour proof, Babel compile, `tsc`, ESLint, and Jest tests.
- **Parked for human review:** **24 files** (retry cap, night-rule permission refusals, or free-tier quota exhaustion), with 11 remaining at snapshot time.
- **Honest operational notes:**
  - The ledger transparently logs **3 `host_slept` pauses** (~3.3 hours total) where the box paused mid-Tirion call before resuming.
  - Between 16:54 and 17:09 WAT, all free-tier models behind the proxy hit their daily quota limits (2–4h cooldowns), causing subsequent files to park as `tirion-failed`.
  - In-shift SonarQube checks were skipped (`no-sonar-token`); project-level SonarQube Cloud quality gate runs on this repository's `main` branch.
- Full artifacts are committed in `runs/2027-01-02/`: `ledger.jsonl`, `plan.json`, `checkpoint.json`, `checkpoints.jsonl`, `files/*.json`, `morning-report.md`, and `report.json` (verified clean by `check-run`: 0 secrets).

## Why not Vortex

Vortex is paid-only on our plan, so TypeDawn keeps the guide, verify, and fix loop open using Tirion, local deterministic checks, and SonarQube Cloud.

## How it was built (AI coding tools disclosure)

- **Tirion (by Sonar):** primary coding agent used to build TypeDawn's codebase across 22 incremental build prompts saved in `docs/tirion-prompts/`.
- **Claude Code (by Anthropic) & Grok Bot:** used alongside Tirion for architecture planning, prompt authoring, debugging, verification, and overnight shift operations.

## License

MIT
