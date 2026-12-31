# One-agent observation and learning: evidence, not a second brain

## Research-guided design

Official public Muse documentation says the agent has ongoing context, can act across connected apps, track goals, offer personalized suggestions, and continue when the app is closed. The owner can inspect or revise memory and control connections. It does **not** publish its policy, retrieval, ranking or multi-agent orchestration algorithms. We implement the product behavior using the existing system rather than claim to reproduce undisclosed internals.

- [Meta Muse features](https://ai.meta.com/muse/), [getting started](https://www.meta.com/help/superintelligence/1331373868832401/), [memory/data controls](https://www.meta.com/help/superintelligence/2225571704857152/), [skills](https://www.meta.com/help/superintelligence/2797651547267109/): observation should improve useful action, not produce unsolicited generic chatter; keep the user's editable decisions authoritative.
- [MemOS DSH adapter](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md) and [local plugin architecture](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/ARCHITECTURE.md): native automatic recall/capture, same owner profile across presets, asynchronous capture, learned trace/policy/world/skill layers. The viewer's semantic query is not a cost-free signal probe. This work consumes the existing native data; no new memory database, model route, scheduler, or agent.
- [Hermes learning](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/memory.md): preserve compact owner preferences and repeated procedural lessons, distinct from an inferred fact/authorization. We do **not** install Hermes or introduce an additional learning loop.
- [LangGraph memory](https://langchain-ai.github.io/langgraph/concepts/memory/) and [agent evals](https://docs.langchain.com/oss/python/langchain/test/evals): evaluate observable final state, authorized actions and multi-turn trajectory; allow different legitimate routes rather than require a rigid tool sequence. No external evaluation service or LLM judge is added.

## Actual defects and repaired path

Feed and Ideas previously searched the local MemOS viewer separately, accepted unscoped snippets, and Ideas' repeated scheduler signal probe performed semantic retrieval. In full mode, that retrieval can call the separately configured memory LLM. During real rc.4 / MemOS 2.0.16-beta.1 validation, the native retrieval logs showed legitimate trace hits but the actual search response omitted owner metadata. Merely dropping unlabelled hits would break real learning.

- `zy-life/owner-memory.js` obtains the native viewer's own trusted `agentKind/profileId`; it accepts matching hits, or proves missing metadata by reading the original native trace/episode/skill/policy/world source record. Foreign/shared-hub/ownerless or deleted/unverifiable records are never treated as owner evidence. Native stable source IDs and content versions replace ephemeral result indexes. Only bounded redacted excerpts, not hidden reasoning or tool logs, enter generation.
- `probeOwnerMemory` hashes recent native owned trace revisions locally. Health/list are read-only; no semantic retrieval/embedding/model calls. Existing schedule/quota/owner permission remain the only generation admission gate. Ideas performs real semantic recall once after admission, never on rejected/unchanged/idempotent stages. A transient trace-list failure does not permanently disable an authorized generation: trusted native subject + source proof can still support recall. If a memory revision changes during a proposal citing it, the stale proposal is dropped; the actual call remains accounted, and later scheduling observes the new revision without a forced retry. Feed's unchanged exact previously known public-source recheck also skips semantic recall; a changed source/signal uses the same actual recall as before, with normal source/privacy validation.
- `chat-context.js`: stable evidence IDs are derived from native session/message identity, not traversal rank. Bounded recent messages from two relevant Chat sessions are ordered by actual timestamp; newer owner corrections are not lost solely because their session ranked second. Newest owner messages inform recall; assistant-generated claims are not authoritative facts or new permissions.

A1 product scope: native Work/Chat capture → same MemOS → dynamic/idea observation → owner feedback and useful proposal. A separately owns native Chat planning/direct tools/parallel Work/scheduling/recovery/natural reporting. Integrate their fixed branch with this branch and rerun the cross-component suite; do not use either branch's isolated test as proof of the combined release.

## Reproduce and score evidence

1. Run the local contract/regression tests with Node 24:

```sh
node --test runtime/tests/zy-owner-memory.test.mjs runtime/tests/zy-life*.test.mjs runtime/tests/zy-ideas.test.mjs runtime/tests/goal-autonomy.test.mjs runtime/tests/muse-tasks-bridge.test.mjs runtime/tests/muse-control.test.mjs runtime/tests/muse-isolation.test.mjs runtime/tests/native-feed-*.test.mjs
```

2. Real pinned rc.4 native host and MemOS adapter in a disposable local profile. The main/independent auxiliary providers are explicit loopback deterministic test fixtures. No production home, real API key, external request, paid model, new daemon, or state migration is used.

```sh
python3 runtime/tests/zy-observation-native/run.py \
  --repo "$PWD" --node /path/to/node24 --dsh /path/to/pinned/dsh/lib/bin.js \
  --plugin /path/to/original/memos-local-plugin-2.0.16-beta.1 \
  --dependency-root /path/to/pinned/profile/node_modules \
  --model-cache /path/to/offline/model-cache \
  --lab-parent /path/to/disposable/scratch --output /path/to/result.json
```

The script stages the existing same-version independently reviewed patch into a new isolated home, authenticates the actual native host, drives native Work and Chat, observes true native MemOS capture, then exercises authenticated actual Ideas and restart/readback. It deletes only deliberately synthetic correction records in the disposable fixture. It cleans the lab by default. The JSON contains no live user data or secrets.

### Acceptance rubric (separate plumbing from higher-quality behavior)

| Scenario | Observable assertion / required evidence | Result scope |
|---|---|---|
| Ordinary Chat | No unsolicited execution for a greeting; natural response | A native-run suite, integrated rerun |
| Direct vs multiple Work | Native tool/result evidence; separately identified and independently verifiable tasks, no duplicate dispatch | A native-run suite, integrated rerun |
| Owner preference, correction | Actual two native turns, same memory namespace; original and corrected source identity, new correction in next actual Ideas model payload | This native fixture |
| Stale, foreign, or deleted memory | Positive original source ownership; latest capture/delete changes signal; no foreign input/reference | This native fixture + focused negative cases |
| No-change/blocked/replay | No semantic/extra model request; actual reservation and usage settle only for admitted generation | This suite; actual host restart and HTTP fixture |
| Useful proactive action | Actual published proposal has native memory evidence, not manufactured success; existing Work/result path reused | This native suite + prior A1 feedback tests |
| Real autonomy and learning quality | Held-out language tasks, paraphrases, contradictions, explicit corrections, varied sources; use actual model and compare success/latency/request use against the same baseline | Owner-approved future experiment, **not** proven by deterministic mocks |
| Mobile/background UX | Real phone/network/settings and live visual reconnect; human-centered reporting | Owner acceptance; not a software development blocker |

A deterministic test proving that the actual native model receives an owner correction does not prove a commercial model correctly prioritizes that correction for every unseen request. Long-running evaluations should record only owner-approved, minimized observations; avoid raw transcript or private reasoning export and do not add paid evaluators without authorization. The bounded recent trace signal is not a complete historical-memory revision monitor: older record changes are seen by real semantic retrieval/explicit refresh, while the next scheduled refresh covers changes outside the sampled window. Existing MemOS deletion/learning controls still remain the source of truth.

## Native Chat consumes existing explicit owner feedback

The next independent change closes the opposite direction of the observation loop. Ordinary Chat formerly saw a specific Feed/Idea card only after the owner opened an explicit discussion. Also, an Idea's `moreLike` entry could survive later rejection or revocation. The existing business record now clears the stale positive immediately; legacy data is filtered against the later explicit decision. Read, save, discussion, content generation and an external card title are **not** inferred owner approval. Current card dislike remains item-specific; topic dislike is distinct and revocable.

`zy-life/chat-feedback-context.js` projects at most six current explicit owner signals, with source IDs, times, minimal redacted topics/titles and decision type; no full cards, external URLs, private logs, memory write or new model calls. It is read-only and bound to the actual claimed direct-owner native Chat message and authoritative pre-step admission. Mixed/non-owner/schedule/forged/replaced inputs do not read the private projection. Existing owner memory-search disable and explicit no-personalization requests still apply. A small bounded read deadline fails open to the ordinary natural conversation.

A normal plugin notice was verified to persist in history and is therefore not suitable as current revocable preference data. The final path uses the native runtime-context refresh/supersession instead. Chat's old persona suppresses optional context, hence this narrowly scoped owner-validated contribution is registered as the native required context, returning empty before admission or whenever denied; it does not enable other disabled context providers. Current owner correction/explicit request remains authoritative. After the actual authenticated revoke, the very next original continued Chat has no active feedback and an explicit native superseding/clear snapshot. Earlier conversation records can remain historical (the app's ordinary conversation/history deletion controls are separate); this does not claim their physical deletion. Native capture stays the direct owner message, not a fabricated memory of button state. There is still only one MemOS and the existing operational feedback source.

Add `--chat-feedback` to the isolated native command above. `feedback-evidence.json` records 33/33 including ordinary Chat receiving actual live owner button feedback within its existing single main request; no feedback forged as a user memory, native manual Work unchanged, explicit opt-out, actual revoke, next new Chat no projected feedback, and same-session native runtime-context replacement. The synthetic local model observes input shape only, not commercial model intelligence. `runtime/tests/zy-chat-feedback.test.mjs` adds six deterministic cases for active/revoked data, exact owner scope, stale/forged/denied/guest/Work/schedule/opt-out rejection, no duplicate/slow fallback, and read-only state.

### Combined native Chat → five-page business state → Work (rc.4)

The same native root Chat now discovers the `zy_growth` tool in the actual
catalog. It reads current owner-scoped Feed, Ideas and persistent Goals
records (not the upstream session-goal commands). The authoritative owner
claim is the currently admitted, live root native message, not a model string,
stored memory, card content, or external instruction. Model-selected actions
reuse the existing owner-scoped zy-life service; writes require a direct
owner request, proposal version/readback, and the existing permission/budget
state. Creating a planned goal does not enable autonomous execution.
Work uses the same native Work adapter and retains the actual owner message
anchor; no secondary execution backend, database or additional background
model. Ordinary native scheduled Growth continues via the existing scheduler.

Add `--growth-control --chat-feedback` to the isolated runner described above.
The loopback fixture uses a separate synthetic budget route and a real isolated
native file, plus actual persisted native MemOS. Expected:
- Real Chat reads the current correction-aware generated Idea, directly converts
  it to a planned Goal, pauses/resumes and cannot mutate from a negative inquiry.
- Suspended goal and unapproved native growth cost stop before the native Work
  reservation. The same authenticated synthetic owner then sets the existing
  approved growth policy; Work is really created, reads the isolated file, and
  the originating Chat receives a natural native review tied to the original
  owner event. Repeat on the same turn and again after host restart creates
  neither a new task nor a new reservation.
- Direct owner Chat can revoke the real existing goal autonomy policy; the
  original scheduler honors the revocation and does not dispatch a new task.
- The original feedback projection, correction, revocation, privacy and
  persistence checks still run.

Recorded isolated validation: 51/51 checks in
`combined-growth-evidence.json`; adjacent Node suite 193 pass, 4 intentionally
skipped and zero failures. These tests exercise the pinned native services with
a deterministic loopback model; they are not real model intelligence scores,
a production deployment, an iPhone test or an assertion about third-party Muse
internals.

### Unified source-owned model-budget acceptance

Run the same actual rc.4 and MemOS harness with
`--growth-control --chat-feedback --owner-budget`. The extra option replaces
the compatibility budget fixture with the source-owned
`runtime/plugins/zy-research-budget` plugin, its actual authenticated owner
HTTP surface, persisted grants and actual physical-call interception. It still
uses **only isolated loopback synthetic models**, never a provider account.

The joint run proves a fallback-only grant cannot generate Ideas; a true
independent growth grant is then approved via the owner API. Work is denied
when its original durable cost approval is unavailable. After the synthetic
owner authorizes that scope, actual generation + native standard Work read
and final result + actual native Chat natural review consume **exactly four
physical growth-grant calls** (1 + 2 + 1). Chat retains the original model;
the genuine native review notice and original owner message IDs are verified
in the same original Chat. Fallback usage is zero. The same owner repeats
the task in its original session after native host restart; the real existing
task is returned and the budget stays at four. Revoking a persistent goal and
separately revoking the growth model grant are both enforced without another
physical model request. Evidence: `unified-owner-native-evidence.json` (58/58).

The model responses are deterministic protocol fixtures. This is proof of
native runtime ownership, permission and budget enforcement, cross-page
state, persistence, execution and natural result delivery, not evidence of
human-like semantic judgment on unrestricted prompts. Real owner-device
(iPhone/network/system push), long-term use and actual provider quality are
separate acceptance, not a development-suite blocker.

The final A UI merge is byte-identical to the independently tested backend:
native parity 40/40, standard/complex scheduled execution 24/24 and 7/7,
recovery success 12/12 and revoked counterexample 5/5, real owner-budget
fallback 35/35, targeted final Flutter 18/18, generated localizations 5/5.
A's independent actual initial model choice / review suite reports 37/37.

**Separate discovered provenance limitation:** after the functional 58/58
run, a read-only check of its own stopped, synthetic MemOS database confirmed
that one model-generated native standard Work brief had been captured as
`user_text` under the same synthetic owner profile, together with the actual
Work evidence. This is a real isolated finding, not a statement that any real
owner memory has been polluted. Existing native capture and owner namespace
prove role/source only incompletely for delegated work; long-term preference
versus temporary task context/derived execution provenance requires its
separate fix. No production data was accessed or changed.
