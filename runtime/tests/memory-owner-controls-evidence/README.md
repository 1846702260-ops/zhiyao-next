# Native memory-learning owner controls verification

This result covers the existing MemOS learning configuration and trusted plugin provenance, not a new memory store or scheduling backend. All data, model names, credentials and screenshots are synthetic. No production host, actual external provider, release or paid request was used.

## Fixed source and results

- See `summary.json` for the tested source commit and file hashes. 341 passed, 4 conditional live tests skipped, 0 failed (345 related Node tests). No new client/Flutter code is changed. Admin syntax checks passed.
- `owner-learning-native-evidence.json`: **22/22** against actual pinned DeepSeek Harness rc.4 and same-version patched MemOS 2.0.16-beta.1; normal owner session, native package/config reads, save full/model and read back, no automatic restart, explicit isolated restart, two real requests to an independent local synthetic model, two to separate host synthetic model. Includes actual 390px Chromium UI, cancellation and confirmed light-mode native update.
- `provider-prepare-native-evidence.json`: **12/12** on another isolated native profile. With no credential, HTTPS `.invalid` endpoint/model can be prepared in lightweight mode only after quota confirmation. Readback is real; no restart or endpoint call. Full remains denied without credential.
- `memory-learning-ui.json`: **28/28** with actual Chromium 390×844 against a synthetic local host API applying the real configuration plan, including unsafe endpoint/model rejection before POST, 4 valid saves, no page JS errors or horizontal overflow. The two PNGs are screenshots of that fixture, **not iPhone or production**. `regression-summary.json` documents the earlier UI bug and regression, while `memory-learning-ui.json` is the final source result.
- `plugin-config-platform-core.test.mjs` covers 13 strict native optional-platform/source-boundary checks (included in the Node total). Missing unfamiliar core modules, live or malicious rows, unproven optional declaration/OS/version/lock remain denied. Absent names stay protected.

## Reproduce

Run in a disposable working directory with the pinned installed rc.4 runtime and Node 24; prefix must be a prepared test engine, not a production `DSH_HOME`.

```sh
export DSH_PREFIX=/path/to/pinned/rc4/test-prefix
export DSH_TEST_PREFIX="$DSH_PREFIX"
node --test runtime/tests/plugin-config*.test.mjs runtime/tests/webserver-plugin-config-errors.test.mjs runtime/tests/owner-policy.test.mjs runtime/tests/chat-browser-public.test.mjs runtime/tests/zy-life*.test.mjs runtime/tests/zy-ideas.test.mjs runtime/plugins/zy-host-admin/test/*.test.mjs
(cd runtime/plugins/zy-host-admin && npm run check)
```

Native end-to-end script (dependencies supplied as read-only inputs; it creates fresh isolated temporary storage/profile and local mock endpoints):

```sh
python3 runtime/tests/memory-owner-controls-evidence/native-memory-admin-e2e.py \
  --repo "$PWD" --node /path/to/node24 --dsh /path/to/pinned/dsh/bin.js \
  --plugin /path/to/original/memos-local-plugin-2.0.16-beta.1 \
  --dependency-root /path/to/pinned/profile/node_modules --model-cache /path/to/offline/model-cache \
  --lab-parent /path/to/disposable/scratch --output /path/to/result.json \
  --browser-script runtime/tests/memory-owner-controls-evidence/browser-memory-owner-check.mjs \
  --playwright /path/to/playwright-core --chromium /path/to/chromium
```

Use the same options without browser options and add `--prepare-only` for the independent endpoint preparation case. Isolated test stage applies the existing same-version skill closure patch. See script `--help` for exact path parameters. Never pass an active production database or profile dir as the writable lab parent.

Local UI-contract actual Chromium fixture:

```sh
ZY_PLAYWRIGHT_DIR=/path/to/runtime/browser \
node runtime/tests/memory-owner-controls-evidence/test-memory-learning-ui.mjs \
  runtime/plugins/zy-host-admin /path/to/output-directory
```

The native config version is a fingerprint, not atomic native CAS. Native saved config (and health's saved model name) is not proof of runtime applied. Restart, actual provider credential/quota, sustained real-model learning quality and iPhone are separate verification. The existing native owner config provides credential/bridge management; this admin does not expose or persist raw keys. Revert this isolated source change to the prior pinned baseline to roll back; no migration or extra database is introduced.
