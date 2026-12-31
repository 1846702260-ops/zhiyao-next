# Verified native skill evolution (tenth MemOS stage)
 
This replaces no DSH engine or memory store. It applies on the same pinned
MemOS 2.0.16-beta.1 package after the existing nine native fixes. Stage only
into a new directory:

    python3 stage-runtime.py --source-package PRISTINE_SAME_VERSION_PACKAGE --output NEW_ISOLATED_DIRECTORY

The chained stages check every exact upstream/preceding and resulting SHA.
Neither the source package nor any owner database/configuration is changed.
The existing installed dependency set is used read-only. Do not activate bare
upstream or the previous nine-stage package when issuing this candidate.

## Proof and admission boundaries

- Native authorization binds one actual owner prompt or one previously
  admitted, durable owner-originated Work to its exact native turn/end,
  workspace, and immutable source episode/trace IDs. A received result body,
  assistant text, tool name, or HTTP success is not proof.
- The currently implemented positive learning family is **file-delivery
  mechanics**: successful native write with exact SHA, read after that write
  (native read, or exact committed current-scope read-only digest job with
  producer success and matching digest), then native present of the same
  file and independent current readback/hash. Arbitrary shell output,
  successful exit without proof, mixed write commands, or a later read after
  presentation are not a qualifying readback witness.
  Planned tasks must have final native verification accepted. This does not
  establish arbitrary semantic correctness of file content. Other evidence
  families are unknown rather than inferred success. Parent Chat review,
  proactive preparation, model-generated memory instructions, old imported
  history and unbound delegated children cannot create task reward.
- Native episode/trace/SQLite reward/L2/L3/skill and skill trial tables remain
  authoritative. One claim per actual task/result; a separate sealed episode
  gives at most one representative trace to L2. Candidate induction and
  support require two distinct eligible tasks in the same owner/workspace.
  The reusable generation view strips owner/tool raw text, paths and secret
  material, keeping only structural native file-delivery evidence and source
  references. The initial generic skill family is deliberately bounded.
- A successful read of a skill changes use count, never trial success. A
  native skill get bound to current skill version/owner/workspace and a
  subsequent actual positive/negative action in the same task is a trial.
  Native trial resolution conditionally changes a pending row and its
  lifecycle counters in one existing SQLite transaction; deterministic
  pending recovery is idempotent if a crash occurs after reward persistence.
  Owner edits/archival/stale version/forgotten source cannot credit a new
  version. Learned guidance is not execution permission.
- Scoped, mechanically relevant verified skill candidates may reserve one
  of the existing semantic filter's bounded candidates. A learned procedure's
  generated language/embedding can differ from the language of its actual
  verified tasks. When direct Tier-1 retrieval finds none, follow a strong,
  already hydrated Tier-3 world → currently verified policy → exact
  owner/workspace skill edge to offer at most one short **optional discovery
  descriptor**. The actual model chooses whether it is useful and loads the
  procedure via native skill_get; a timeout may preserve only that descriptor
  within existing spare candidate capacity, never a full guide, verified
  current-task fact, policy decision guidance, authorization or claimed use.
  A completed semantic rejection/cancellation is never overridden. All
  normal current-version, tombstone and scope checks remain; personal fact
  queries opt out. No new model request or embedding model is added to recall.

## Explicit owner-controlled setup

Default mode remains whatever the owner had saved. Default autonomous
evolution is disabled, including for old full configurations without a
learning allowance. Complete mode + an explicitly independent and authorized
OpenAI-compatible endpoint/model, no host fallback and inherited dedicated
slots are required. Set the additional allowance only with actual owner
approval, through existing learning config CAS or native configuration:

    algorithm:
      lightweightMemory:
        enabled: false
      zyLearning:
        enabled: true
        maxCallsPerDay: 24
        maxTokensPerDay: 300000

Example values, not an instruction to change a live host or to spend money.
The allowance covers extra reflection and skill evolution only (actual
physical HTTP including retries; conservative serialized-byte plus requested
output-token reservation; actual reported usage separately). Basic native
summary/embedding/recall retain the existing memory configuration; provider
billing and any provider-specific hidden tokens are not estimated. Native
SQLite KV is the single durable allowance and uses UTC day with clock
high-water. Persist STOP, route change or reduction immediately prevents new
evolution requests; in-flight can settle, and increasing the boot limit or
changing the independent route requires applying the saved configuration.
One background model slot shares existing foreground resource scheduling.

Owner-only GET /dsh-go/v1/zy/skill-learning reads live native allowance and
bounded learned items (versions, source policy IDs, support/trials). The POST
requires explicit owner confirmation and current revision; edit and rollback
create a new probationary version and preserve old trial rows, archive stops
retrieval and permits explicit restore to candidate. There is no silent
collection or publication of owner secrets. Builtin DSH native SKILL.md
registry is separate and managed by owner policy; reading it is not learning.

## Verification

    MEMOS_PACKAGE=NEW_ISOLATED_DIRECTORY node --test native-budget.test.mjs

This exercises actual loopback HTTP dispatch/retry, actual MemOS SQLite KV
persistence, cold reload, UTC high-water, STOP, route change and unknown usage;
also tests native proof projection and the semantic-filter reservation. The
isolated full native multi-day test is separately recorded in private QA; its
model service is a loopback controlled fixture, not a real external model.
Formal owner data, production configuration and iPhone acceptance are not
changed or represented by these tests.
