# Repeated foreground retrieval deadlines

Stage this package from the unmodified pinned MemOS `2.0.16-beta.1`; the
wrapper first invokes the complete eight-stage owner-memory chain. The ninth
stage changes only `dist/core/retrieval/llm-filter.js`. It needs no database
migration, setting or extra model. It does not enable full mode or spending.

* A bounded candidate filter that misses its deadline uses the existing safe
  cutoff on *current* ranked hits and aborts the outgoing call where the
  transport honors cancellation. A short exponential cooldown is scoped to
  the actual in-process LLM client. One half-open probe restores normal
  semantic ranking after recovery. There is no memoized result, memory text,
  identity, new provider call, or persistent queue. Cancellation is not a
  promise about an external provider's billing.
* Explicit no-deadline searches and background learning keep the original
  path. Same-model slowdown and semantic quality need separate real-device
  evaluation. Where deadlines still suffice the full filter remains eligible.
* Source of truth for L2/L3/skill eligibility is native MemOS configuration.
  Lightweight disables these learning stages; in full mode the model route,
  eligible experience, feedback and runtime settings still matter. A saved
  route is not evidence of production, an active credential, or a hard
  financial quota. Admin reports these distinctions without verifying a
  model by spending money.

## Reproducible isolated checks

1. Generate the old package from the eight-stage wrapper, then the candidate
   using this directory's `stage-runtime.py --source-package PRISTINE --output NEW`.
2. `node native-filter-test.mjs EIGHT_STAGE NINE_STAGE` exercises the real
   native filter against synthetic slow/fast in-memory transports. In the
   recorded cold/timeout case three consecutive results took 28/26/26 ms
   before and 28/0/0 ms after (three calls versus one); timeouts are
   intentionally scaled down in this fixture. Later fallback uses updated
   IDs, one probe resumes ranking, a separate client remains usable.
3. Run the older `skill-closure/skill-lifecycle-e2e.py` fixture against
   the nine-stage candidate, with its ordinary required isolated inputs
   and `--zy-bridge PATH_TO_REAL_DSH_GO_BRIDGE`. This loads the real
   provenance resolver; bypassing it is not equivalent. With the synthetic
   host and independently routed synthetic model, three native Work sessions
   resulted in six capture traces, three episodes, one learned policy, one
   derived world model, one skill and two observed skill trials. Native
   evidence records progression from candidate to active and restart without
   duplicate reward. No test inserted learning rows or used any paid model.
4. Optionally supply `--rollback-plugin OLD_STAGE6` to prove the B26 plugin's
   health and SQLite readback *only on the synthetic DB with zero forget
   tombstones*. Forward schema readability is not privacy-equivalent
   downgrade support. Preserve new user writes, snapshots, and tombstones;
   do not expose a pre-protection service or revive forgotten records.

The pre-existing rc.4 checkpoint policy, immutable session history and
hard context-capacity protection are not changed by this MemOS patch. No
improvement to the time of an individually necessary remote summary is
claimed.
