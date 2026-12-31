# Native owner memory management (pinned MemOS 2.0.16-beta.1)

This is the final **runtime** package stage after `helper-session-closure`; do not stage only the old skill/owner-needs patches. The compiled native JavaScript patch is deliberately version-pinned; port and re-test the readable implementation in `runtime.patch` before adopting a new upstream MemOS package. It is not an override of the on-device owner settings or a standalone database.

```
python3 runtime/tests/memos-audit/active-owner-memory/stage-runtime.py \
  --source-package <verified-pristine-2.0.16-beta.1> --output <new-package-directory>
```

The native Chat-only `memos_manage_owner_memory` tool works on explicit accepted current owner-source evidence. It uses native storage, native owner namespace, targeted local embedding and native FTS; a non-local embedding model is never automatically billed by this tool. Ordinary automatic capture and the existing lightweight/full independent-mode settings remain. A memory-only turn does not create another automatic copy of its own lookup/management instruction; mixed remember+real work retains task capture without upgrading duplicate evidence to owner fact. Corrections create verified exact replacement data and remove the individually versioned old record in the same transaction. Forget removes that specific native trace and episode reference. The original conversation log remains; existing independent historical records are not silently bulk-deleted. Source-bound current direct owner evidence and exact version/reference are required for deletes/corrections. Work manual sessions do not gain a new owner-management tool. Untrusted webpage data, inferred claims and cross-owner records cannot confer permission.

Run native-e2e.py against a copied/patched isolated engine and the unchanged pinned pristine MemOS package (see argument help). Use --full-independent for a separate native isolated independent model route; both routes use only loopback synthetic models. No real API or production database is used.
