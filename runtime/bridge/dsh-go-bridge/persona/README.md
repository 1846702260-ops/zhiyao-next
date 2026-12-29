# Persona registry (Chen Zhiyao, versioned)

One versioned identity/persona/behavior source for the Chat and Work surfaces.
This directory is configuration, not memory: preferences and experiences stay
in MemOS, and owner authentication, tools and approvals stay in DSH.

- `registry.json` — active/baseline pointers, version files and sha256 values.
- `chen-zhiyao-v1.0.json` — a source-pending compatibility baseline (same text as the
  app's `companionPersonaCore`; `identity`, Chat behavior, approval and
  responsibility split).
- `loader.js` — validates approval + checksum, composes the Chat prefix, and
  falls back to the baseline when the active version is unusable.
- `select.js` — list/show/switch versions:

```bash
node persona/select.js --list
node persona/select.js --current
node persona/select.js --use chen-zhiyao-v1.0
node persona/select.js --show chen-zhiyao-v1.0
```

Switching the active version is a persona change: except for the exact pinned app rollback, only a version whose file
carries `approval.status: "owner-confirmed"` can be selected, and a running
DSH host applies the choice on its next start. Switching back to
`chen-zhiyao-v1.0` is the rollback. The registry baseline is also the
last-resort fallback if the active entry fails validation.

The bridge host provides `dshGoPersona` as the live effective identity. The Chat
preset's complete persona and the Work (`standard`) shared identity
section both read it. See `docs/design/persona-core.md` for injection,
permissions/context isolation, responsibilities and verification scope.

## Live owner profile (SOUL / MEMORY candidate)

The compatibility registry remains an honest fallback; it does not claim that
the owner's formal source has been imported. The separate owner-authenticated
profile is private configuration under DSH_HOME, with CAS revisions and
immutable prior identity snapshots; it does not store long-term memories.
The current source is marked owner-confirmed only after explicit edit/confirm
or an offline source import with checked text digest, approval ref and expected
revision. The existing owner-policy rules remain a separate scope.

An approved host deploy can import a **separately provided private** owner
source bundle, never copied into the public repo or IPA. First verify exact
source digest and expected current revision; do not overwrite a later owner
edit. The install script is:

```sh
node persona/import-owner-soul.js --dsh-home <authorized-private-host-home> \
  --input <authorized-private-source-bundle> --confirm-owner-source \
  --expected-revision <actual-revision>
```

Import is idempotent for the same already-confirmed source; other confirmed
edits are not overwritten. A successful import/edit refreshes the complete
native Chat prompt at next admission; the dedicated pinned rc.4 prompt rebuild
retires superseded prompt nodes from the model-visible surface but preserves
the original event log. Standard Work reads the same current identity through
its original shared section, without changing its tool scope. The private
profile file and revision archives must be included in the owner-controlled
backup/restore set; they contain no agent execution authority.

Growth is opt-in: the native Chat model may propose evidenced interest/style
changes from owner-authored scoped native memory. Only low-risk descriptive
traits can auto-apply; core and important proposals remain pending. Each is
source/version-linked with a visible status, revision and review/withdrawal.
One already-authorized scheduled Ideas model run may additionally propose
growth (existing model, budget and scheduler, no extra request). On settlement,
the native source version and current enable state are rechecked. Growth is
descriptive model context, not permission. Native Chat tool returns a real
saved result for natural delivery; owner UI shows pending/recent growth events.

### Memory
Owner routes `GET/POST /dsh-go/v1/zy/persona` and
`GET/POST /dsh-go/v1/zy/memory` require existing native owner admission.
The latter lists the **single native MemOS** durable owner source projection
with keyset cursor/version/reliability; unclassified historical records are
not guessed to be facts. The normal full-memory summarizer may classify
future real owner assertions in its *existing* call. Markdown is only a read
projection. Precise confirmed update/forget is the same native transaction/
FTS/embedding path and returns verified old/new IDs, never bulk deletion or a
second file-backed memory. A locally configured embedder may do one native
embedding on edit; no automatic remote embedding or extra model calls.
The authoritative read/modify/forget returns 503 if native MemOS is unavailable.

Stage the new candidate only using
`runtime/tests/memos-audit/soul-selected-memory/stage-runtime.py` from pristine
MemOS 2.0.16-beta.1 (all six linked stages and hashes); keep prior data/engine
rollback. Also stage the updated pinned rc.4 `dsh-system-prompt.diff` and
`dsh-go-bridge/companion/live-persona` production overlay. Do not reuse the
five-stage package when the new owner UI expects these APIs.
