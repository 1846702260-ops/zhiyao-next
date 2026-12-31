# B30 whole-goal, owner step budget and owner civil-day regression
This runs the **actual** rc.4 DSH native host / bridge / HTTP / Work / real temporary files, but replies are local loopback synthetic OpenAI-format SSE. It is not a model-quality, production, real mobile or actual multi-day-duration validation. No real credentials, production paths, host port, real model/API or external source is used.
- Set `DSH_PREFIX` to an isolated, already verified 0.3.0-rc.4 runtime prefix and `TMPDIR` to a disposable local disk folder. Run `node runtime/tests/b30-goal-closure-native/run.mjs`; optionally set `ZY_B30_EVIDENCE` to an output JSON path.
- Baseline reproduction: set `ZY_B30_TEST_BASELINE=1` and `ZY_B30_TEST_BRIDGE` to the **read-only** c88845f851de7b04c9419929aaa09effa0ca314b bridge folder. A synthetic Chat turn wakes the old native owner session, to isolate old whole-goal and budget bugs from the cold-resume fix.
- The fixture child process alone approximates seven civil days by offsetting `Date.now` after actual host process restarts. It never changes system time. The fixture may seed its own schedule due slot, fair rotation position, and the old 24-row/50-step history case while its host is stopped. Inference authority is a real fixture owner grant for a **loopback** model only.
- Candidate must verify A via actual native Work and file content while B is absent; persist the planner done request; refuse a grounded but incomplete overall verdict, then perform actual B Work; independently verify full title/description and native sources under the one-unit/day limit; honor emergency stop; preserve original native IDs and counter after restart; reject a 51st step. Baseline must reproduce missing-B completion, skipped civil day and 51st admission.
- Tests intentionally do not read arbitrary file bodies into the independent model; existing checked values and native readback form evidence. The verifier is a semantic model judged against the full-source coverage and exact evidence bindings; arbitrary natural-language semantics are not mathematically guaranteed by quote matching.

## Constraint-only negative risk regression

`ZY_B30_CONSTRAINT_TEST=1 node runtime/tests/b30-goal-closure-native/run.mjs`
uses the same native host, HTTP, independent model grant, day budget, persisted
owner goals and actual Work. The synthetic local Markdown plan explicitly
prohibits registration/spending/outbound submission/deletion/permission change.
The test verifies the real file bytes/canonical native revision and the original
constraints still present in the Work request. A real restart and the existing
one-call/day limit must prevent duplicate admission or false completion.
Separately, affirmative sensitive steps with and without a planner's explicit
approval flag must both leave zero Work/file side effects. Failed plan evidence
contains fixed risk-category identifiers, not captured planner text. A waiting
sensitive step cannot retry or dispatch on restart without owner authorization.

For the d5bb37b2 negative-control baseline use the exact archived bridge from
that SHA and set `ZY_B30_TEST_BRIDGE` to its directory and
`ZY_B30_CONSTRAINT_BASELINE=1` (alongside `ZY_B30_CONSTRAINT_TEST=1`). It must
reproduce the real `invalid-plan:owner-approval-required` rejection of the
negative-only constraint plan with a model call charged but no Work admitted.
Use a network-isolated disposable HOME and writable temporary filesystem so
native bash can stage its subprocess; only the fixture loopback endpoint is
permitted. These are actual native flows using synthetic planner responses,
not evidence about the wording any real provider produces. The lexical
constraint grammar is conservative and purposely refuses ambiguity; the
native tool/Work approval and owner capability/target limits remain in force.
