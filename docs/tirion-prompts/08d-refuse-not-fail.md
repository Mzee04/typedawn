# Tirion prompt 08d: refuse harmless shell reads instead of failing the attempt; spend on failed runs

Read `src/converter/night-rules.ts`, `src/converter/prompt.ts`, `src/converter/tirion.ts`,
`scripts/check-night-rules.ts` and section 8 of `docs/ARCHITECTURE.md`. Do not commit. Do not run the
real Tirion from this session.

## What the operator found (19 Dec, real `completionPreview.js`, toolchain probe correct)

1. Tirion read its file with `sed -n 14,24p <file>; grep -n "preview" <file>`. That is not in the
   allow list, so it came back "ask", and under fail-on-ask the whole attempt failed after 38 s.
2. The operator tested Tirion's rules (real `tirion permissions check`, and a real run):
   - a `deny` refuses only that call and the run goes on: Tirion fell back to its read tool and
     finished `completed` (exit 0);
   - an "ask" ends the attempt (`permission_fail`);
   - a deny beats any allow: `deny = ["Bash(*)"]` denied even the allowed typecheck, so a blanket
     shell deny is not possible;
   - with named denies `Bash(sed *)`, `Bash(grep *)`, `Bash(cat *)`, `Bash(rg *)`, `Bash(find *)`,
     `Bash(ls *)`, `Bash(awk *)`, `Bash(wc *)`: the typecheck with `2>&1 | head -50` stays allow,
     the typecheck piped to `grep` is deny, `sed ...; grep ...` is deny, `cat ~/.ssh/id_rsa` is deny,
     `ls` is deny, and `rm -rf node_modules` and `node -e 1` stay ask (they should still end the
     attempt). Do not deny `head` or `tail`: the allowed typecheck forms pipe into them.
3. The failed run cost $0.07 by Tirion's own count, but the ledger recorded `$0.0000`: spend from a
   failed or parked attempt is not logged. Every attempt's `usage.turn` must reach a `spend` event
   (the result JSON has `usage` on failures too; check the fake Tirion prints it there as well),
   otherwise the nightly cap undercounts.

## Do

- Add those named denies (and `Bash(egrep *)`, `Bash(less *)`, `Bash(more *)`, `Bash(nl *)`,
  `Bash(od *)`, `Bash(xxd *)`, `Bash(stat *)`, `Bash(tree *)` if the check script shows they behave the
  same) to the night rules.
- Task text: "Read and search files with your read and search tools. The shell is only for the
  commands listed here; other shell commands are refused, and some end your attempt."
- Log spend for every attempt, failed ones included; a test for a failed attempt with usage.
- Check-script cases for every item in point 2 (expected values as found), and update section 8 of the
  plan with the rule "deny refuses one call and the run continues; ask ends the attempt; deny beats
  allow".

Finish with typecheck, identity check and tests passing (`src/` line coverage above 90%), and a short
summary.
