# Unified, versioned Chen Zhiyao persona

Task: ZY-PERSONA-01. This is the host-side identity/persona/behavior
configuration shared by the Chat and Work surfaces. It adds no runtime and no
memory store; DSH supplies prompt assembly, sessions, tools and approvals, and
MemOS remains the single long-term memory.

## 1. Source of truth

| Item | Value |
|---|---|
| Registry | `runtime/bridge/dsh-go-bridge/persona/registry.json` |
| Version files | `runtime/bridge/dsh-go-bridge/persona/<version-id>.json` |
| Loader / selector | `persona/loader.js` · `node persona/select.js --list / --current / --use <id> / --show <id>` |
| Baseline version | `chen-zhiyao-v1.0` |
| Baseline source | `app/lib/companion/companion_state.dart#companionPersonaCore` |

The registry lists version candidates and their file + sha256. The
version file carries the identity, the Chat behavior additions, the approval
status, and the responsibility split. v1.0 equals the existing app baseline
byte for byte:

- `identity` = `companionPersonaDefault`;
- Chat prefix = `identity + "\n\n" + behavior.chat.rules + "\n" + behavior.chat.closing`
  = `companionPersonaCore` (`companionPersonaDefault` + `companionPersonaRules` + `_noToolsLine`).

`runtime/tests/persona-registry.test.mjs` reads the Dart source and enforces this
equality, so the host registry and the app baseline cannot drift silently.

## 2. DSH-native injection

The bridge host plugin loads the active version once at startup and provides
`dshGoPersona` for that generation.

| Surface | Preset | Injection | What the model sees |
|---|---|---|---|
| Chat | `dsh-go-companion` | native `@deepseek-ai/dsh-persona` row; `prefix` is resolved from `dshGoPersona.chatPrefix`; `complete: true`, `includeRuntimeContext: false` | only the persona prefix (plus MemOS's `memos_*` tools); no app/Work tools |
| Work | `standard` (the host default; used by bridge tasks and app Work sessions) | the bridge host registers the `dsh-go:identity` system section (order 1, immediately after `deployment:persona-prefix`) | standard DSH harness identity + standard agent prefix + the shared Chen Zhiyao identity + the unchanged standard tool/approval set |
| Companion full | `dsh-go-companion-full` | registry identity first, then restricted expression preferences | the full companion room's own rules + preferences |

The Work section is scoped by the session's recorded preset (`standard`, or the
argument of `dsh-go-bridge.identityPresets`); Chat is excluded because its
persona is complete. The same `system/message` log records the effective
sections, so both surfaces are verifiable in a real session.

No permission is changed: Chat still has no app tools; Work keeps the standard
tool rows, sandbox mode and approval policy. The identity text only adds
persona prose; it does not authorize anything, and owner authentication stays
with DSH's owner admission / approval flow.

## 3. Responsibilities

| Concern | Owner |
|---|---|
| Identity, persona wording, behavior additions | this versioned registry; a new active version requires the owner's confirmation |
| Owner authentication, sandbox, tool authorization, approvals | DSH permission presets, sandbox mode and approval flow; never the persona text |
| Preferences, experiences, recall | MemOS local plugin only; no second memory store and no separate persona memory |
| Per-owner naming (`callMe`), expression style | app settings / profile persona for the companion room; the host identity uses the existing `对方` wording |

These responsibilities are also written into each version file
(`responsibilities`).

## 4. Load, fallback and rollback

- The original owner card has not been verified. The exact shipped app text
  is marked `source-pending` and pinned by its full file digest in the loader.
  Every replacement requires owner confirmation and a registered digest.
  Keep registry files under trusted operator control. Checksums detect drift,
  but cannot authenticate an operator with write access to the registry.
- Full ignores custom self names and free-form identity prose. It accepts up
  to five predefined style tags, a short form of address and structured moves.
  Saved settings are retained. The app mirrors these preferences locally.
- If the active version fails, the loader falls back to the registry's
  `baseline` and reports `fallback: true` + `fallbackReason`. The baseline
  itself must pass the same checks or the host reports a persona registry
  error.
- Rollback: `node runtime/bridge/dsh-go-bridge/persona/select.js --show <id>` then
  `--use chen-zhiyao-v1.0`, followed by a host restart. The selector only
  accepts confirmed versions or the pinned compatibility rollback; the host picks the active version up at
  start. The registry's checksum + approval guard prevents a half-written or
  unapproved version from taking over the prompt.
- Existing sessions receive the new text at their next assembly; fresh Chat
  and Work sessions get the same identity. No MemOS data is touched.

## 5. Scope and non-goals

This change does not add a second runtime, agent, memory database or task
queue; does not change owner authentication or tool approvals; does not
perform a production migration, cut a build or change the fixed Build13
baseline. Personality adaptation and skill growth remain future work.

Verification here was performed on D's isolated Plan B host; D did not build
or ship an IPA. Real-device, real Cloudflare and migration acceptance remain
pending.
