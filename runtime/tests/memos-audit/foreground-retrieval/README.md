# Repeated foreground retrieval deadlines

Stage this package from the unmodified pinned MemOS `2.0.16-beta.1`; the
wrapper first invokes the complete eight-stage owner-memory chain. The ninth
stage retains the foreground filter and adds the in-process owner growth
projection plus its keyword-only native recall option. It needs no database
migration, viewer HTTP endpoint, new setting, or extra model. It does not enable full mode or spending. It also distinguishes a verified owner denial, cancellation, expiry, and an unconfirmed approval without ever relaxing the existing exact one-shot deletion fence.

* Foreground semantic filtering is optional refinement of native scoped recall,
  not the source of memory. An absolute retrieval deadline previously looked
  like owner cancellation and failed to remember route health. Concurrent cold
  attempts also bypassed the former cooldown. The same slow route could then
  spend a physical model call repeatedly, even within a burst of turns.
* The actual in-process client and selected native route generation now own a
  single in-flight admission token and an adaptive 60–600-second cooldown
  for timeouts/failures. A request-specific deadline reserves 120 ms of its
  existing budget for fallback; no larger deadline or new scheduler is added.
  A physically unresolved transport continues holding its slot even after a
  logical timeout. Genuine owner cancellation does not count as route failure.
  A normal eligible half-open query or successful existing unbounded call can
  recover precision; no periodic probe, extra paid call or result cache exists.
* On bounded failure/deferred refinement, the existing native safe cutoff runs
  on freshly ranked, owner-scoped evidence only. The bridge and explicit native
  search now distinguish semantic-verified from native/degraded retrieval;
  relevance and sufficiency are not claimed when the model did not complete.
  An eligible personal-fact query that already used its foreground semantic
  pass can widen using native recall without repeating optional model work.
  User cancellation suppresses delivery, and a concurrent forgotten-source
  witness change invalidates prepared results. Source citations, original
  owner/Work scope and tombstones remain authoritative; no old snippet cache,
  additional DB, new worker, hard candidate ceiling or update of owner mode.
* Explicit unbounded searches and existing authorized background learning keep
  their native semantic path. Cancellation cannot prove zero provider charge.
  The isolated measurement is not a promise about production latency or the
  semantic quality of an answer delivered by a particular real provider.
* Source of truth for L2/L3/skill eligibility is native MemOS configuration.
  Lightweight disables these learning stages; in full mode the model route,
  eligible experience, feedback and runtime settings still matter. A saved
  route is not evidence of production, an active credential, or a hard
  financial quota. Admin reports these distinctions without verifying a
  model by spending money.

## Reproducible isolated checks

1. Generate the old package from the eight-stage wrapper, then the candidate
   using this directory's `stage-runtime.py --source-package PRISTINE --output NEW`.
2. `node native-filter-test.mjs EIGHT_STAGE NINE_STAGE` exercises real native
   filter modules against synthetic slow/fast in-memory transports. The baseline
   three consecutive results took 28/26/26 ms (3 calls), vs 29/0/0 ms (1 call,
   1 abort) on the candidate; deliberately scaled deadlines. Run
   `ZY_MEMORY_FILTER_BASELINE=B28_NINE_STAGE ZY_MEMORY_FILTER_PACKAGE=NEW node --test native-admission.test.mjs`
   (4/4) for the actual old absolute-deadline/cold burst reproduction, route-key
   generation, bounded widening and unbounded recovery. Run
   `ZY_MEMORY_FILTER_PACKAGE=NEW node --test native-readback.test.mjs` (1/1)
   for actual isolated native SQLite, native owner records and actual MemOS host
   LLM client with synthetic transport: first slow recall 2018 ms, next 3 ms,
   exactly one physical slow call, 1 abort, fresh owner evidence retained,
   other owner excluded, exact forget during refinement and restart protected.
   External provider requests: zero. These times reflect the isolated run only.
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

## Growth access and scheduling (candidate, not a release)

* Feed, Ideas and proactive-preparation verification resolve the same
  `zyCuratedMemory` native service and selected owner namespace at the time
  of each read. No service or a revoked owner switch means unavailable; a
  legacy viewer URL never overrides that result. Cheap probes use only a
  hashed, bounded revision signal and do not fetch full transcripts, embed,
  contact a hub, or invoke an extraction/filter/Chat model.
* After the existing owner cost/purpose/single-flight grant, keyword recall
  uses native scoped FTS and mechanical rank. For a mixed topic/goal query
  with no strict hit, one bounded local OR lookup requires two actual terms
  in a durable owner's verified excerpt. Exact-identifier constraints are
  never broadened. Neither Work logs, other profiles, nor hub rows become
  owner preferences. Full learning still uses its own owner-selected settings;
  neither full mode nor access to a paid model is enabled by these changes.
* An authorized growth model can receive a bounded private owner excerpt
  as context; that is not permission to put it in a public search query.
  Before committing an output the actual selected IDs/versions are checked in
  the native store again. A changed/deleted source suppresses publication and
  acknowledges a physical model call already made, without implicit retry.
  Use the established owner switches to decline growth model/memory use.
* All existing run results/reasons remain compatible. On a terminal generation
  with no accepted result, optional `zeroOutputReason` distinguishes empty
  public scope/provider, no candidate, no grounded or editorial result,
  duplicates and publication limits. Signal-only, short-circuited schedule
  runs continue reporting their original native skip reason.
* Run `ZY_GROWTH_TEST_PACKAGE=... node --test native-growth.test.mjs` on an
  isolated writable home with the installed dependencies. Exercise integrated
  canonical rc.4 routes and real SQLite by setting the same optional package
  in `runtime/tests/b26-owner-growth-native/run.mjs`. Synthetic independent
  growth model, public RSS/page fixture only; no production access or spending.

## Native soft compaction: eligible idle rather than pre-step

Only the existing eligible soft threshold on the companion preset is deferred.
The native driver, maintenance lock, summarizer route, original journal,
pressure meter, selected span CAS and hard-overflow handling remain authoritative.
A new inbox event preempts this optional activity without cancelling its owner's
Chat or Work; late provider output cannot commit. Failed/cancelled attempts
have a short in-process cooldown, no periodic retry/job. Remote cancellation
cannot promise zero charge. With a busy owner, deferral can temporarily increase
input size until genuine idle or the original hard guard. Hard compaction can
still be slow. Short turns are not singled out to spend on summaries.

Owner deletion witnesses exclude their native source turns and prior checkpoints
with that source lineage when preparing a **new** Chat summary. A concurrent
change of the forgotten-source set invalidates the prepared summary; no raw
history is altered. This prevents those exact known sources from being
automatically recirculated in a new checkpoint, not deletion of the original
chat transcript, coarsely paraphrased independent material, or a promise that
an external model forgot text already sent. Owner-authorized exact old-history
lookup remains distinct from long-term memory.

Real rc.4 loopback WebSocket tests (local synthetic provider):
* `ZY_PERF_PRESSURE_ONLY=1 ZY_PERF_FORGET_WITNESS=1`: repeated checkpoints,
  omitted retired source and neighbouring sources retained, physical prompt
  size vs untouched Work, immutable journal, task IDs, owner rules, restart.
* `ZY_PERF_IDLE_CANCEL=1`: send ordinary owner input during a delayed summary,
  require the real new response before slow transport fencing, no late commit.
* Add `ZY_PERF_FORGET_RACE=1` to the latter to invalidate the actual checkpoint
  by changing the source witness during the physical call rather than by a new
  owner message. The witness adapter is synthetic (real SQLite deletion tested
  separately); the native surface transaction and provider request are real.
* `ZY_PERF_SOFT_FAILURE_TEST=1`: one physical failed summary, no per-step
  retry loop, continuing native direct execution and intact source journal.

## Capture quality: a real owner quote is not necessarily a durable statement

Capture uses the same native single summarization request, owner message ID,
source offset and digest. `owner_scope` now requires one unambiguous exact
owner span, just like a native need. A current preview/confirm-before-save
request applies to that owner message (not every spliced owner message).
Pure referential fragments, acknowledgment/remember-this commands and current
create/decline-goal/Work controls stay in native task history, not long-term
owner facts/standalone needs. Explicit enduring instructions and negative
preferences remain possible when they actually identify a lasting rule. A
refusal of one proposed mechanism does not close the underlying concern. A
referential resolution closes only a supplied existing native need source;
concrete unlinked historical closures retain their previous representation.
The original chat/trace is untouched. This narrow quality fence does not
replace semantic reasoning, edit previous rows, delete user data, add an LLM
call or change owner permission, explicit-confirm tools, or learning mode.

`ZY_CAPTURE_BASELINE_PACKAGE=OLD ZY_CAPTURE_TEST_PACKAGE=NEW node --test native-capture-quality.test.mjs`
uses actual native SQLite capture and native owner provenance, with synthetic
host LLM responses. The old three-turn regression really persisted two
additional meta/control records; the candidate's eighteen-turn readback
checks raw messages, genuine long-term preferences, positive concerns, exact
related closure, rejection of ambiguous/forged source and current preview,
scope/proactive output and restart. Also run the prior owner-needs/provenance
suite against the staged candidate. This is native behavior under deliberately
bad classification output, not a claim about actual provider semantics.
