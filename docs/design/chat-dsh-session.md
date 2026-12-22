# Chat on the DSH session base

## 1. Scope

The three-page UI stays. Ordinary Chat now uses a dedicated DSH session with the
bridge's no-tool `dsh-go-companion` preset, so Chat and Work share the same DSH
core, model routing and profile memory hooks while remaining separate
conversations.

Work offers are still submitted through the existing `muse-tasks` bridge, which
creates/prompts a real DSH Work session and reads native state/events. No second
task engine, queue or scheduler is added.

Work shares the Chat identity from the versioned persona registry; the host
injects it as a native system-prompt section for the `standard` preset. The
permission and context boundaries stay separate; see
[`persona-core.md`](persona-core.md).

This change does not include MemOS configuration/migration, production
deployment, paid builds, release, or device acceptance.

## 2. Implementation

### 2.1 Ordinary Chat

- `app/lib/ui/companion/muse_chat_session.dart`:
  - probes `agentPresets/list` for `dsh-go-companion` (persona only, no tools);
    the preset must exist and not be broken.
  - persists one Chat session id per Host
    (`muse.chat.session.v1.<hostKey>`). On restore it checks
    `session/projections` and only reuses the session when it is still the
    `dsh-go-companion` preset, so a Work session is never adopted as Chat.
  - creates with `session/create(agentPreset: 'dsh-go-companion')` and tries to
    pin the title to `Chat · <UTC ISO>` for list filtering.
  - older Hosts without the preset keep the existing `companion/auxiliary` path
    as a fallback; Hosts with the preset use the new path.
- `muse_chat.dart`:
  - follows the Chat session through `chatProvider(chatSessionId)`
    (`session/prompt` + `session/follow`), showing user/assistant text. Streaming,
    errors and stop reuse `ChatController`.
  - an explicit Chat model preference is applied to the Chat session only via
    `session/selectModel`; it does not touch the Work session's model.
  - display removes persona stage marks (`companionWithoutMarks`), because the
    three-page Chat has no stage.
  - "new chat" detaches and clears the local Chat session id; the old session
    remains on the DSH Host and is not deleted.
- `SessionsController` filters `dsh-go-companion` / `dsh-go-companion-full` and
  the `Chat · ` title prefix out of the Work session list.

### 2.2 Work offers and natural-language confirmation

- The `muse-tasks` bridge remains the only dispatch path:
  `POST /dsh-go/v1/muse/tasks` → DSH `sessionController.create/prompt/state/events`.
  The client does not create task storage, schedule, or auto-approve.
- `muse_intent.dart`'s `museNaturalWorkIntent` is a conservative suggestion
  (action verbs, imperative starts, English imperatives; greetings, short
  replies and slash commands are ignored). It calls no model, parses no task and
  dispatches nothing.
- Explicit `工作：` / `work:` prefixes and the fixed progress query keep their
  existing path. A natural-language hit shows a confirmation first:
  - **Send to Work** → `muse-tasks` bridge. `chat.sessionId` prefers the Chat
    DSH session id; `chat.scope` is omitted for DSH Chat (the bridge uses the
    session id as scope). Older Hosts keep the previous Work-session reference
    and scope.
  - **Keep in Chat** → ordinary Chat send; no task is created.
- The confirmed `requestId` and goal are persisted together
  (`muse.work.pending.v1.<hostKey>`). Retrying the same goal, including after an
  app restart, reuses the same idempotency key. A successful bridge dispatch (or
  a successful legacy Work fallback) clears it.
- `MuseTaskCard` still reads only the bridge's live `status`, `pendingApproval`
  and `receipt`; it never approves or fabricates progress. "View Work" opens the
  real Work session returned by the bridge.
- The Chat session is created or attached only after the person confirms, so a
  cancelled offer leaves the Host untouched.

### 2.3 Which Hosts a Work offer may reach

- The bridge client accepts a loopback Host as before. A remote Host is accepted
  only over HTTPS with the owner login cookie; clear-text and anonymous remote
  Hosts are refused before any request.
- The capability probe is three-state: `available`, `absent` (the Host answered
  without `muse-tasks` / without the Chat preset, or does not export the preset
  endpoint) and `unknown` (the probe itself failed). `unknown` is never treated
  as an old Host: the offer shows an error instead of taking the legacy path,
  so a confirmed goal can never be reported as done when it never reached the
  bridge.

### 2.4 Reopen recovery

- After a restart the Chat reads the bridge's own task list for its Chat session
  and renders the cards again with the same `taskId`. This is read-only, so a
  task the Host already accepted is never dispatched twice.
- When the recovered list contains the persisted `requestId`, that key is
  cleared: the confirmed goal already landed, and a later confirmation of the
  same words is a new task.

## 3. Reversible migration

1. Candidate is isolated on a `zhiyao-next` branch; no main, release or paid
   build changes.
2. New Chat path is feature-detected from the Host's `dsh-go-companion` preset.
   Hosts without it automatically use the existing auxiliary path. No database
   schema change.
3. Local state adds only SharedPreferences keys (Chat session id, pending
   request id + goal, existing Work links). Clearing these keys returns the
   client to "no Chat session binding". Chat sessions remain on the Host.
4. Rollback is a source revert. Chat sessions on the Host can be archived or
   deleted with DSH's native tools; Work sessions, MemOS and other memory data
   are untouched.
5. Before enabling by default, verify on an isolated Host that the no-tool Chat
   preset exists and passes the intended memory hooks, and that Work
   approvals/receipts stay native.

## 4. nanoMuse reference (read-only, no code copied)

Pinned reference:
[nano-muse/nanoMuse @ 85b5b789](https://github.com/nano-muse/nanoMuse/tree/85b5b789224bc308ec37446fdecffdcc2afab07e).
Read `harness/dsh-nanomuse/src/goal-follow-up.ts`, `feed-preparation.ts`,
`rooms.ts`, `hub.ts` and `docs/desktop-muse.md`.

### 4.1 Overlap with DSH native

- Sessions, agent loop, tools, approvals: nanoMuse is itself a DSH plugin and
  reuses DSH session/agent/tool/approval primitives; it is not a second runtime.
- Scheduling and proactive reminders: `schedule_create` / DSH Schedule; goal
  checks and feed routines live in DSH sessions.
- Deliverables: `present` and the Library reuse DSH delivery/file capabilities.
- Goals: DSH already has goals APIs/projections; nanoMuse adds its own Goals
  room and `rooms.json`.
- Session events, Host webserver, profile/presets, model catalogue and
  device/remote are DSH-native; nanoMuse's hub/relay is its own cross-device
  design.

### 4.2 Mechanisms worth borrowing (list only; not implemented here)

1. **Goal follow-up milestones** (`goal-follow-up.ts`): tomorrow/today/overdue
   milestones with one reminder per milestone, plus an attention signal;
   per-goal mute; no model required. Could map to DSH goals + native
   schedule/notification without a second goal store.
2. **Low-interruption reminder policy** (`nudges.ts`/docs): at most one per
   day, local daytime window (09:00–20:00), quiet hours, per-goal mute, ledger
   dedup. Could be a delivery policy over DSH schedule; no second scheduler.
3. **Commitment/chat check-in** (`chat-commitments.ts`/docs): dated commitments
   from conversation, correction withdraws/retains them, a delivered draft stops
   regeneration, due reminder returns to the original chat. Could inform the
   natural-language work-offer state machine; this change only does confirmation
   and dispatch.
4. **Feed preparation with provenance** (`feed-preparation.ts`): collect sources
   from goals/memory/files/conversations; terms/contextKey/fingerprint dedup;
   citation checks; preparation call without tools. If proactive briefings are
   added later, use DSH sessions + MemOS as the single memory source, not
   nanoMuse's memory structures.
5. **Hidden working session pattern** (`rooms.ts`): a separate DSH session for a
   background batch, excluded from the user's chat list while running and
   archived after parsing. DSH already has session archive/list controls; useful
   for future background briefs.
6. **Structured fence/card** (`fences.ts`/`rooms.ts`): the model writes
   `nanomuse-goal` / `nanomuse-goal-update` / `nanomuse-feed` fences and the Host
   parses them into cards. Could later become a model-proposed work-offer card;
   this change uses a deterministic heuristic plus human confirmation.
7. **Cross-device receipts/device hub** (`hub.ts`/docs): outbound WebSocket,
   device list, `working` frames, approval forwarding, reconnect backoff.
   Overlaps DSH Remote/Device Hub; do not import nanoMuse relay/hub. Use DSH
   native authorization/remote; evaluate the "working frame/receipt" expression
   only if a native gap is confirmed.
8. **Bounded export/redaction** (`rooms.ts`): skip sensitive entries, redact
   proxy userinfo, file/byte limits. Reference for DSH backup/export; out of
   scope here.

### 4.3 Not introduced

- No nanoMuse plugin package, independent Python agent, relay, second memory
  system, separate `rooms.json` goal/feed/library store, or second task
  scheduler.
- No nanoMuse code, styles or copy were copied. This change uses DSH native
  capabilities and the existing `muse-tasks` bridge only.

### 4.4 License check

- `harness/dsh-nanomuse/package.json` declares `GPL-3.0-or-later`; the repo root
  `LICENSE` is GPLv3.
- This project is AGPL-3.0 (`LICENSE`, README). AGPLv3 §13 allows combining with
  GPLv3 works, but **if code is copied later** the combined distribution still
  needs: nanoMuse's GPL-3.0-or-later license/copyright notices, modified-file
  marks, corresponding source for the combined work, `THIRD_PARTY_NOTICES.md`
  and the in-app license page updates, and a check that the distribution channel
  (especially iOS/App Store DRM/installation-information terms) satisfies
  GPLv3/AGPLv3.
- **No nanoMuse code was copied in this candidate**, so no new code-distribution
  obligation is created; the list is a mechanism reference only.

## 5. Verification and unverified

- Run with Flutter 3.47.7 / Dart 3.13.5, isolated test fonts:
  - `flutter test test/companion/muse_test.dart
    test/companion/muse_tasks_bridge_test.dart
    test/companion/muse_worklink_widget_test.dart
    test/companion/muse_chat_session_test.dart
    test/companion/muse_core_b_dispatch_test.dart`: **22/22 passed**.
  - `flutter test test/state/session_deletion_test.dart
    test/state/session_ready_refresh_test.dart
    test/state/session_titles_test.dart
    test/state/session_titles_reconnect_test.dart`: all passed.
  - `flutter analyze` on changed files: **No issues found**.
- Unverified:
  - A real DSH Host/profile: whether the `dsh-go-companion` no-tool session
    actually passes the intended memory hooks. Existing MemOS evidence used the
    full companion preset, not this preset.
  - Real-device/simulator Chat streaming, keyboard, orientation and weak-network
    reconnect; this change has widget/unit tests only.
  - Whether `session/selectModel` also writes the Chat selection into the Host's
    next-session default.
  - Work session list may briefly show a Chat session when `session/list` omits
    both `agentPreset` and a title.
  - Natural-language heuristic coverage/false positives; it is only a suggestion
    and every dispatch is confirmed.
  - Cross-device receipts, proactive briefings and nanoMuse mechanisms are not
    implemented.
  - The existing full companion preset and old companion memory endpoints
    remain for the legacy room/fallback. The new Chat tab avoids them on Hosts
    with `dsh-go-companion`, but a whole-app single-memory-source claim needs
    those legacy paths disabled/rerouted separately.
  - No build, release, production change or paid build was performed.
