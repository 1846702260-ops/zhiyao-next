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
