# Tirion prompt 08c: follow the target's own compiler, and three small fixes

Read `src/verifier/*`, `src/converter/*`, `src/surveyor/baselines.ts`, `src/plan.ts`,
`scripts/check-night-rules.ts`, and the target's `.babelrc` and `package.json`. Do not commit. Do not
run the real Tirion from this session; the operator runs `scripts/type-one.ts` afterwards.

## What the operator found on `completionPreview.js`

The class `GhostTextWidget extends WidgetType` sets `this.text` in its constructor. The operator
compiled probes with the target's own Babel (`node_modules/@babel/core`, its `.babelrc`, envs `test`
and `production`, filename under `client/`):

- `text: string;` (type-only field) compiles to `_this.text = void 0;`: a real runtime change. The
  Verifier's reject was right.
- `declare text: string;` does not compile at all: "TypeScript 'declare' fields must first be
  transformed by @babel/plugin-transform-typescript" (the target does not set `allowDeclareFields`).
  The Verifier passed it, and only Jest caught it, as a confusing parse error.

So TypeDawn must not assume how fields compile; it must ask the target's compiler.

## 1. Probe the target's toolchain in the Surveyor

In the baselines, compile small probes with the target's own Babel (as above; skip cleanly when the
target has no Babel and say so) and record in the plan, e.g.
`toolchain: { compiler: "babel", declareFields: "breaks-build" | "ok", typeOnlyFields: "emitted" |
"erased" }`. A test with a fixture Babel config for each answer.

## 2. Verifier: a "compiles with the target's compiler" check

Right after the types-only proof, compile the typed file with the target's Babel in each env the
target defines (`test`, `production`). A compile error rejects with the first error line and, for the
`declare` case, the plain explanation ("this target's Babel cannot compile `declare` fields"). Name the
check `compile` in the ledger. The class-field message from session 08b must follow the plan's
`toolchain`: suggest `declare` only when `declareFields` is `ok`.

## 3. Converter: the matching rule, and a way to say "needs a person"

The task text states the target's rule from the plan. For this target: no class field declarations at
all, neither plain nor `declare`; to type properties assigned in a constructor, merge an interface of
the same name with the class (`interface GhostTextWidget { text: string }` above the class), with
`// eslint-disable-next-line` comments for the specific ESLint rules that complain (comments are not
code). If a file cannot be typed without changing runtime code, Tirion changes nothing and starts its
final answer with `NEEDS-HUMAN:` and the reason; the Converter parks it `needs-human` with that reason,
without spending retries.

## 4. Tirion may run the Verifier's own test command

On the second attempt Tirion tried `npx jest <test file> 2>&1 | head -40` to reproduce a failure; that
form is not allowed, so fail-on-ask ended the attempt. Put the exact Jest command the Verifier ran in
the retry message, tell Tirion to use exactly that form, and make sure the night rules allow it with a
trailing `2>&1 | head -N` / `| tail -N`. Check-script cases for both, plus chained forms still not
allowed.

## 5. Keep the real error in a park

A `tirion-failed` park kept only the start of stderr, which is Tirion's long `Read(**)` warning, so the
real error was lost. Drop Tirion's `warning:` blocks and keep the `error:` and `next:` lines plus the
last lines. Also find a `Read(...)` form that keeps the 30/30 results without the bare-wildcard
warning (for example the worktree's absolute path), and use it if the check script agrees.

## Tests

Toolchain probe with fixture configs; `compile` check on a `declare` field under a config without
`allowDeclareFields` (reject), and an interface-merged class (pass); the `NEEDS-HUMAN:` park; the retry
message carrying the Jest command; the park detail keeping `error:` lines. Run
`scripts/check-night-rules.ts` and update section 8. Finish with typecheck, identity check and tests
passing (`src/` line coverage above 90%), and a short summary.
