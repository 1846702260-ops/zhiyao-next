# Native Chat memory performance decomposition

This probe reuses the actual rc.4 + MemOS 2.0.16-beta.1 native host setup
(../zy-observation-native/run.py, verified source package staging, original
native HTTP driver and current control overlay). It does not replace retrieval
with a mock. Only deterministic loopback main and independent learning model
fixtures are used; model quality, commercial latency, billing, real account
data and iPhone networking are not tested.

Each mode gets a disposable HOME, DSH_HOME, database, owner profile, ports and
copied offline embedding model cache. It authenticates the local owner,
imports the identical synthetic preference into the actual native MemOS
store, stops the isolated host, then restarts to distinguish cold-host first
turn and warm-host fresh sessions. All modes use the same simple owner
question. Default 8 turns/mode (1 cold + 7 warm). The third mode uses
recallEnabled:false,captureEnabled:false solely as a contrast, with the
existing plugin and owner viewer still available. This is not a recommendation
to disable memory nor a change to the owner's settings.

The source-owned budget and actual native control overlay are loaded. Every
turn uses real native prompt/agent processing via the fixture driver, one
main synthetic HTTP model request, and the actual native reply. Native
MemOS retrieval durations come from its real [core.retrieval] done logger in
the isolated host console; a redacted UUID tail is only correlated in the
serial sample window with a long matching session ID prefix. A second
occurrence is counted, not averaged away. Auxiliary model operations use
actual HTTP request records. Actual per-session capture traces are read from
the authenticated synthetic owner scope. No session contents or raw
credentials are included in results.

Metrics:
- apiWallMs: outer HTTP request, including new-session creation and final
  polling. nativeTurnMs: actual driver prompt-through-turn-end duration.
- modelBeforeMs: outer submit to first actual main-model HTTP arrival;
  includes local session setup and pre-model recall, not external provider
  computation. nativeUserToModelMs uses the native user/message event
  timestamp if available; this event can be emitted after pre-step recall,
  so it is not a substitute for total pre-model delay.
- retrievalTotalMs lists every actual native recall completion in the sample;
  recallMarkerCount is only a raw prompt tag count (the native model
  instructions themselves mention the tag once, not two recalls).
- Physical main requests and native title calls are separate. Each mode
  waits the same 3 seconds after each completed native turn for asynchronous
  capture/learning, and another 3 seconds after its last sample. Later
  learning or explicit episode closure is outside this bounded observation
  window. Cold and warm percentiles use nearest rank; with eight observations
  p95 is the maximum. Warm results involve fresh sessions on a warm host,
  not a long continued conversation with a large real history.

Run using the fixed read-only rc.4 prefix / original MemOS package of
the project (no live production configuration):

    node runtime/tests/chat-experience-memory/run.mjs \
      --repo="$PWD" --node=/path/to/node24 \
      --dsh=/path/to/pinned/prefix/node_modules/@deepseek-ai/dsh/lib/bin.js \
      --plugin=/path/to/original/@memtensor/memos-local-plugin \
      --dependency-root=/path/to/pinned/profile/node_modules \
      --model-cache=/path/to/offline/models-cache \
      --lab-parent=/path/to/disposable/scratch \
      --samples=8 --output=/path/to/native-memory-summary.json

Optional --mode=light|full|capture-recall-off runs one mode with the same
configuration. The runner writes per-mode sanitized JSON plus combined
summary, removes its temporary data using the existing lab cleanup, and
returns nonzero on actual failed checks (including missing native retrieval
evidence when enabled). If the original fixture changes its source anchors,
the runner refuses to silently guess the replacement.

## Optional native local prewarm experiment

warmup-run.mjs runs an isolated experiment against the same verified package,
with identical explicitly offline local embedding configuration and identical
synthetic fact. It modifies only the disposable staged adapter after
stage-runtime verifies the original package. No product patch is changed.
The test uses an existing native probeLocalEmbedding fixed ping, not a
semantic memory recall or commercial provider API.

Run using the same command above with warmup-run.mjs instead of run.mjs and
--samples=5 (default). All five scenarios run unless --mode is given:
baseline, prewarm, stop, off, incomplete. Both performance arms wait the
same 3s after successful authenticated host startup before the first prompt.
The staged probe is detached and waits for native webServer.port binding
before deferring the CPU work a further 800ms. It uses a single bounded 5s
listener wait; it does not block startup. It checks actual recall enabled,
model explicitly local/offline and exact known model cache files regular,
nonempty; the existing budget service must be available and not stopped.
The native probe uses the same configured local settings to reuse its
process-global extractor; no user prompt, memory record or external-model
request is involved. STOP, recall/capture off, and a deliberately missing
model file in the disposable copied cache must skip the probe and never
call a provider. The experiment never installs a missing model.

The first draft, a 300ms timer relative to MemOS initialization, did speed
up the first recall but was observed completing before the authenticated
whole-Web-host ready check and could compete with startup. It is not
sufficient evidence of non-blocking host readiness. The later readiness-bound
variant tests that distinction directly. A passing isolated variant does not
authorize changing owner settings to force offline mode or enabling a
production optimization. Actual cold host start varies with shared CPU
load; compare the observed main/recall path, not a guaranteed latency.

### Result and release decision

The checked-in evidence.json contains sanitized results of the fixed baseline
and both prewarm experiments. The final readiness-bound A/B and all three
guards completed; the earlier timer's failed startup evidence remains
explicit. **No default prewarm product code is included in this release.**
Do not make it a release blocker. Reconsider only if actual owner device
cold start remains slow, preserving the owner's configured memory setting,
using the same native local-only route, and rerunning startup/CPU and
guard acceptance on the final integrated patch.
