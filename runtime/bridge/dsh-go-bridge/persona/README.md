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

The bridge host provides `dshGoPersona` for that host generation. The Chat
preset's complete persona prefix and the Work (`standard`) `dsh-go:identity`
section both read it. See `docs/design/persona-core.md` for injection,
permissions/context isolation, responsibilities and verification scope.
