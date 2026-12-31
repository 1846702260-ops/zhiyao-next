# Native SOUL / curated owner memory (sixth pinned stage)

Apply only to the exact version-pinned pristine package. This stage uses the
preceding active-owner-memory stage and validates all five modified native
files before and after patch application. No live deployment or alternate
memory database. Use the same source revision's rc.4 engine patch chain.

The native loopback-only E2E fixture tests prior owner memory behavior,
identity CAS, actual permanent Chat model request replacement, native scoped
curated list/edit/forget, true recall after restart, real model tool growth and
core review, no API model calls, and owner auth. `--full-independent` additionally
exercises the separately configured synthetic auxiliary model. The optional
`--flutter-command` receives a temporary test host URL/token in child
environment to allow a real Flutter UI run; never target production from this
harness. The test history cursor compares native event sequence rather than a
count of the truncated history page.

Manual release gate: import the owner's source as separate private approved
bundle only after code/host deployment is authorized, verify the actual source
hash/readback, and retain original owner edits. Synthetic fixture data only is
committable. Physical devices, real external models, and production rollout
remain separate acceptance.

### Owner-only second confirmation of Chat forget

Chat forget proposals select one actual owner trace and version, with current
owner-origin evidence. No fixed forget-keyword is required. The real native
approval card is memos_owner_forget; reason identifies the precise stored
memory, ID, version and scope. The owner client must send JSON
POST /dsh-go/v1/zy/memory-forget-confirm with the same-origin header,
{sessionId, approvalId, decision: "allow" | "deny"}; approvalId is the actual
native wire event ID, not the durable audit UUID. HTTP 200 only acknowledges
the explicit click (accepted:true); then answer the existing native approval
once. Both signals, durable approval log, same target/version and verified
native CAS deletion are required. Missing, stale, duplicate or cancelled grants
do not mutate records; process restart expires all in-flight click witnesses.
The approval deadline is 120 seconds. Native-only auto-allow is insufficient.
Direct owner identity-page confirmed edits and ordinary Work capabilities stay
unchanged. This is an app/tool authorization boundary, not a sandbox against
an arbitrary process with filesystem/DB access and owner credentials.

The isolated synthetic native harness now opens the actual remote event stream
and checks native approvals and persisted trace readback. For the real-time
120-second expiry test add --verify-forget-expiry (slow).

### Exact derived-source recall boundary

The retrieval adapter omits hydrated experience/policy rows whose native source
trace IDs match an owner-scoped forget witness. It also omits skills and world
model rows linked through those exact policy IDs (including skill→world→policy).
The stored derived rows remain inspectable by the owner; unrelated rows with
identical language are not removed by a text heuristic. A former trace ID that
is later reused can conservatively keep its older derivative hidden, because
the native policy provenance does not distinguish the two epochs. This does not
claim to erase derivations without exact provenance, raw conversation history,
or unrelated background learning consumers.

Run the isolated real SQLite/retrieval adapter test against the fully staged
package with its pinned dependencies: `node forgotten-derived-retrieval.mjs
/absolute/path/to/staged-package`.
