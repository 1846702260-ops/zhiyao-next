# Native Chat autonomy, scoped dispatch and durable result recovery

The change reuses the existing DeepSeek Harness rc.4 native engine and MemOS 2.0.16-beta.1, not another Agent scheduler, memory database or tool permissions system. `summary.json` pins the tested source tree and verification counts.

## Verified defects and fixes

- The original pet/chat persona composition unconditionally ended by saying it had no use for tools. Native Chat now has a separate derived tool-capable prefix; the owner persona JSON, legacy pet prompt, identity and native permission/approval rules remain unchanged. Chat and Work share a short latest-owner-correction/old-history-is-not-current-authority rule; actual historical entries are retained.
- The former dispatch computed separate request IDs but gave each native worker the same full owner task text. Each native worker now receives a distinct authorized objective; the full relevant owner wording supplies constraints and authorization only. Older answered private questions are not forwarded. Independent ordinary tasks are not blocked by a separate browser request, and browser admission still needs its real native plan and policy. Status can select a task ID or inspect the same Chat's tasks; supplements cannot silently attach to a different task. Definite refusal does not consume the authorized browser target; uncertain effect still requires lookup before retry.
- Native review admission was persisted as `pending` before the budget/followup; a crash could leave a permanent stuck record. Pending/queued recovery now uses the original native log cut, known review notice IDs, native live queue/cursor, no duplicate model charge, and the existing durable native receipt fallback. The original attached Chat can resume recovery without a new owner message. Concurrent live admissions are not mistaken for a crash. Multiple known reviews in one native turn may share its actual completed final response; intervening owner or foreign notices remain boundaries.
- The mobile parser formerly rejected legal `standard-work` and `delivered` data; native fallback receipts were hidden in Chat. A presentation-only, plain original-result projection gives a verified/unverified/failure label in normal language with the Work link, never inserts fake assistant/user history or duplicates a real model answer. Scope, sequence and original Work ID are checked. Different Hosts with the same session ID now reset the device-local transcript/inputs/approval and invalidate old host async operations; reconnecting to the same Host keeps its own history.
- The old private-memory menu test expected two items even though the existing app already exposed the explicit manual private-cloud copy draft navigation. The test now checks the exact three owner choices; no product upload behavior was changed.

## Actual native and memory evidence

`actual-native-parity.json` contains the final source's **39/39** checks with sanitized booleans. The test starts a real isolated pinned DSH Host with localhost synthetic model, inspects actual system envelopes and native tool schemas, invokes native tools, verifies two original Work sessions each read only its own separate synthetic file, and matches each real original Chat answer via native deliveredMessageId. It actually kills only its own isolated process after a completed Work and durable `pending` review but before followup, restarts, and reattaches the exact original Chat without submitting a new owner message. It checks that the same task and Work IDs produce **one** native receipt with the original result, zero new user messages and no model replay. Old fixture marker truncation was fixed by extracting only complete markers actually present in native tool results; no expected evidence is fabricated.

`native-memory-priority-audit.json` records actual same-version MemOS and native Chat/Work **6/6** checks: Work captures a synthetic preference, new Chat retrieves it, Chat stores an explicit later correction, new Work request retrieves that correction, independent local model route and namespace are preserved. Both old/new values may be recalled. Actual production LLM semantic choice of the newer value is not established by this marker-driven local model, and history is not deleted automatically.

## Reproduce (only isolated inputs)

Use Node 24 and a prepared pinned rc.4 test runtime; do not point to a production profile or real API environment.

```sh
export DSH_PREFIX=/path/to/isolated/rc4/prefix
export DSH_TEST_PREFIX="$DSH_PREFIX"
node --test --test-concurrency=4 runtime/tests/chat-*.test.mjs runtime/tests/muse-*.test.mjs runtime/tests/owner-*.test.mjs runtime/tests/persona-registry.test.mjs runtime/tests/zy-life*.test.mjs runtime/tests/zy-ideas.test.mjs runtime/tests/plugin-config*.test.mjs runtime/tests/webserver-plugin-config-errors.test.mjs runtime/plugins/zy-host-admin/test/*.test.mjs
PARITY_ROOT=/path/to/new/disposable/scratch node runtime/tests/chat-native-parity/run.mjs
```

The parity fixture creates a fresh HOME/DSH_HOME and random localhost ports. Its test-only budget gate can hold the third review to exercise the crash window. Never use this fixture gate in production. Native memory fixture uses only same-version package source, pinned runtime, offline cache and an isolated temporary directory:

```sh
python3 runtime/tests/chat-native-autonomy-evidence/native-memory-prompt-audit.py \
  --repo "$PWD" --node /path/to/node24 --dsh /path/to/pinned/dsh/bin.js \
  --plugin /path/to/original/memos-local-plugin-2.0.16-beta.1 \
  --dependency-root /path/to/pinned/profile/node_modules --model-cache /path/to/offline/model-cache \
  --lab-parent /path/to/disposable/scratch --output /path/to/result.json
```

Flutter regression (prepare dependencies from the pinned offline cache and use the project's test font path; local tester must not be sent through a proxy):

```sh
cd app
flutter test --no-pub --concurrency=1 test/companion/muse*.dart test/companion/chat_recovery_test.dart test/companion/browser_host_test.dart test/companion/companion_memory_owner_test.dart test/chat/chat_host_approval_test.dart
```

No real provider, fee, production profile, app store, or distribution was used. iPhone/actual network and real model autonomous reasoning, task quality/performance, long-term memory benefit remain separate acceptance. Model capability is not claimed on the basis of a scripted synthetic model; evidence proves real dispatch/storage/recovery plumbing and actual system request contents. No migration or extra execution backend is introduced. Roll back these source commits to the pinned preceding candidate (source-only).
