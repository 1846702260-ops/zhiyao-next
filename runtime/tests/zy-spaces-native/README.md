# Private Spaces: isolated real native regression

This runner drives an **actual pinned DSH 0.3.0-rc.4 host**, not an HTTP stub. It uses two independently authenticated owner clients, the native WebSocket event stream, actual Chat/Work/tool records, a native schedule consent and wall-clock delivery, and disposable on-disk state. A small loopback synthetic Messages-protocol provider chooses deterministic tool calls from test markers. This verifies application and native runtime plumbing, not a real commercial model's linguistic intelligence, an actual iPhone, or external-provider responsiveness.

Run with Node 24 and a pre-existing read-only pinned rc.4 installation prefix (contains `node_modules/@deepseek-ai/dsh`, not a live DSH_HOME):

```sh
DSH_PREFIX=/path/to/pinned-rc4 \
ZY_SPACE_EVIDENCE=/path/to/report.json \
/path/to/node24 runtime/tests/zy-spaces-native/run.mjs
```

Modes: `ZY_SPACE_BOOT_ONLY=1` verifies native host and WS startup; `ZY_SPACE_HTTP_ONLY=1` validates authenticated storage/component lifecycle, version history, private export, live native Goal linking and other-host isolation without a single model request. Default mode includes real native Chat, independent Work, schedule authorization and wall-clock refresh. Failed assertions or incomplete native execution return nonzero; the JSON report is intentionally minimized to names/status/codes, counts and synthetic-tool proof. The full run waits for real scheduled occurrences and is not an instant unit test.

For a separate Flutter integration fixture, set `ZY_SPACE_HOLD_MANIFEST=/path/to/new/private-manifest.json` and optionally `ZY_SPACE_HOLD_MS=300000` (maximum ten minutes). The script seeds one actual space, creates the previously nonexistent manifest in mode 0600 containing only the disposable loopback address and synthetic owner cookie, and waits until the test creates the manifest path plus `.done` or the timeout expires. It then removes the manifest and marker and tears down its own host. Do not commit a manifest, reuse real credentials, or target a public host.

The fixture allocates a fresh protected temporary HOME/DSH_HOME/workspace, listens on random loopback ports, uses only the in-process synthetic provider and existing native budget fixture, and captures no real credentials or user data. Its subprocess environment is constructed from a minimal explicit allowlist, never inherited API secrets or production profile. The runner terminates only the child it launched, closes its own WebSocket and synthetic server, and deletes only the temporary root it created. It does not connect to, restart, publish, or mutate the production host. No real or paid model calls.

## Acceptance exercised

- Anonymous and forged principal headers rejected; cross-Origin request blocked even with synthetic owner cookie; private responses no-store.
- Typed text/checklist/table/metric/chart data, stable IDs, separate revisions, exact request replay and conflicting requestId refusal; independent client stale CAS refusal; malformed executable/duplicate/unknown identifiers refused; archive/restore and pin/order; monotonic undo/redo without restoring revoked permissions; owner-only export; live title projection from actual existing owner Goal; same record after real host restart; independent native host cannot read another host's space and identical request IDs remain distinct.
- Actual canonical native main Chat bound through owner endpoint, discovered `zy_space`, create/card/detail/update/checklist with authoritative state read by second client. Actual WS native records. Plan, noncanonical Chat, quoted external instructions, negative owner intent, wrong observed target and revoked permission cannot mutate space.
- Ungranted regular Work cannot read a private space. Native delegated Work has real separate session/task, owner explicitly grants that Work a single target/current revision, worker denied other space even when attempting to read it; one typed mutation and repeated submission leave one durable revision change; separate Chat list completes while the real Work remains running; scoped private read blocks a synthetic loopback egress attempt before the fixture receives any network request; native local file writes and readbacks match independent disk bytes; original Chat native review points at the real same-task delivery.
- Native schedule command prompts the real owner for authorization, uses existing native scheduler/catalog/occurrence and exact space binding. An unknown schedule cannot authorize refresh. At wall-clock occurrence with the UI event stream disconnected, actual due update is read from second client. Explicit space-specific revoke prevents a subsequent real native scheduled occurrence from changing its target; an authorized occurrence intentionally targeting a missing component records typed honest failure without changing private component data.
- Real host restart and client reconnection preserve final data and permission state. No public sharing, external network effects, actual paid model, phone interaction, provider-quality claim, or long-running real-world reliability claim is made by this fixture.
