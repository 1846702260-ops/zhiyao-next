# Strict isolated native GO request contract
Run with Node 24, a pristine/private **B25 rc.4 runtime prefix** and the B25
source checkout (release 09e1e97c). This lab launches only a new temporary
DSH_HOME, a loopback mock provider and a fixed synthetic web source, then
restarts the same isolated data with the B26 bridge. No real provider credential,
owner history, or live host is read. External requests are forbidden inside
the native fixture.

    DSH_PREFIX=/path/to/installed-rc4 \
      ZY_B25_REPO=/path/to/b25-source \
      ZY_B26_EVIDENCE=/tmp/b26-go-wire.json \
      /path/to/node24 run.mjs

The fixture reproduces the required x-opencode-session transport header's
presence/absence using actual native HTTP requests. The B25 comparison
intentionally rejects an absent header with a synthetic 400; it is not a
replay of an actual provider response. Assertions cover real native manual
Work, canonical owner Chat binding, manual goal idempotency, actual Feed
plan/refine/compose with one synthetic source, Ideas, scheduled Goal wait,
non-retry diagnostics and automatic pause, explicit recovery, budget
accounting, restart/readback. The fixture-controlled due slot is advanced
only while the isolated host is stopped. Raw transport IDs and tokens
are omitted from evidence. The lab does not validate live provider billing,
real iPhone latency or production state.
