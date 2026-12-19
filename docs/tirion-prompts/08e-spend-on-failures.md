# Tirion prompt 08e: spend for failed attempts comes from `usage.session`

Read `src/converter/tirion.ts`, `test/fake-tirion.mjs` and `test/converter.test.ts`. Do not commit. Do
not run the real Tirion from this session.

Session 08d's guess (a missing session id) was not the cause. The operator produced a real
`permission_fail` with `--format result-json`: the session id is there, but `usage.turn` is `null`
and the cost is only in `usage.session` (the session's running total). Real output, trimmed:

    {"exit_code":1,"exit_classification":"permission_fail","session_id":"sess_e16922c2c7b68e58",
     "outcome":{"status":"failed"},
     "usage":{"turn":null,
              "session":{"input_tokens":19411,"output_tokens":50,"cached_input_tokens":10883,
                         "estimated_usd_micros":35696,"subscription_covered_usd_micros":35696}}}

Do: when `usage.turn` is missing, the attempt's spend is `usage.session` minus what the ledger already
holds for that session id (cost, covered cost and tokens alike; never below zero). For a fresh session
that is the whole session figure. Make the fake Tirion print exactly this shape for its failure cases
(and keep `usage.turn` on success), and test: a fresh failed attempt, a resumed failed attempt (only
the difference is logged), and a success after a failure in the same session (the turn figure, no
double count). Also make `type-one`'s printed cost the ledger's spend total for the file, so it can
never print $0 for a run that cost money.

Finish with typecheck, identity check (`npm run check:identity`) and tests passing (`src/` line
coverage above 90%), and a short summary.
