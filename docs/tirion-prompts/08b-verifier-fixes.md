# Tirion prompt 08b: Verifier and Converter fixes from three real p5 files

Read `src/verifier/*`, `src/converter/prompt.ts`, `src/converter/night-rules.ts`,
`scripts/check-night-rules.ts` and the verifier tests. Do not commit. Do not run the real Tirion
from this session; the operator runs `scripts/type-one.ts` afterwards.

The operator ran `scripts/type-one.ts` on three real files. `consoleErrorDecoration.js` and
`Banner.jsx` were accepted first try. `completionPreview.js` was parked after 3 attempts. Its audit
file is `test/.tmp/dev-runs/dev-2026-12-19-f/files/client__modules__IDE__components__Editor__utils__completionPreview.json`
and its worktree is under `~/typedawn-work/dev-2026-12-19-f/`: read both.

## 1. Two false positives in the types-only proof

- **Comments are not code.** Attempt 2 was rejected partly because Tirion added a comment
  (`// eslint-disable-next-line ...`). The Converter's own rules ask for a comment when `any` is
  unavoidable, so comments must never cause a reject. Compare without comments (the syntax-tree
  comparison already ignores trivia; make the text comparison ignore comments too, or drop it as a
  pass/fail test and keep it only as the readable diff in a reject message).
- **Redundant parentheses are not code.** Stripping `(x as T)` leaves `(x)`, and the syntax trees
  differed at a `ParenthesizedExpression`. Parentheses that change meaning must still count: the one
  case that matters is an optional chain, `(a?.b).c` against `a?.b.c`. Compare the trees after
  Prettier has formatted both sides (Prettier keeps parentheses that change meaning and drops the
  rest), or skip parentheses except around an optional chain. Test both cases.

## 2. Class fields: a real catch, with a better message

Attempt 1 added a class field `text: string;`. That is a runtime change (a field initializes on
construction) and the reject was right. Make `findRuntimeConstructs` name it: a class property
declaration without `declare` is not a park (Tirion can fix it); it rejects with "class
field `<name>` at line N is a runtime change; declare it with `declare <name>: <type>;`". Add the same
rule to the Converter's task text. `declare` fields are blanked by ts-blank-space; check that.

## 3. Let Tirion check lint itself

Attempt 3 passed the proof and typecheck but failed ESLint (`no-redeclare` from declaration merging,
and `prettier/prettier` formatting). Allow, in the night rules, exactly `npx eslint <the file>` and
`npx prettier --write <the file>` (for the one file being typed; with a trailing `*` only if the
check script proves chained commands stay not-allowed), name both in the task text ("format with
Prettier, then run ESLint on your file before you finish"), and add the cases to
`scripts/check-night-rules.ts`: the allowed forms, ESLint or Prettier on another file (not allow),
`npx prettier --write .` (not allow), `npx eslint --fix` on another file (not allow).

## 4. An unchanged file is a valid conversion

`verdict.ts` rejects a file Tirion did not change ("add real types"). On the real
`client/browserHistory.js`, Tirion rightly changed nothing: `strict` is on in the target, so a `.ts`
file that typechecks has no implicit `any` left; inference types it. Run the normal checks on it
instead, and when they pass, accept it as a rename-only conversion: no second commit, ledger `accepted`
with the rename commit and a `renameOnly: true` detail, and the report counts it separately.

## Tests

Fixtures from the real files: the comment case, `(x as T).y`, the optional-chain parentheses case
(must reject), a non-`declare` class field (reject with the `declare` hint), a `declare` field (pass),
an unchanged file (accepted rename-only).

Run `scripts/check-night-rules.ts` again and update its output in `docs/ARCHITECTURE.md` section 8.
Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and a short
summary.
