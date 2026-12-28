# Native Chat first-dispatch model authorization

This uses the actual rc.4 loopback Web host, native model catalog, real native Chat prompt/tool events, authenticated owner budget HTTP and native Work/Research sessions. The only model server is a local synthetic Anthropic-compatible SSE fixture. No actual provider credentials, service calls, paid models, production host state, personal files or deployment are used. The runner creates isolated temporary HOME, DSH_HOME and budget state, then deletes them.

Run with Node 24 and an existing rc.4 installation prefix:

```sh
env -i HOME="$HOME" PATH="$HOME/.local/node24/bin:/usr/bin:/bin" LANG=C.UTF-8 \
 DSH_PREFIX=/path/to/isolated-rc4-prefix \
 ZY_DISPATCH_EVIDENCE=/tmp/dispatch-model-evidence.json \
 "$HOME/.local/node24/bin/node" runtime/tests/chat-native-dispatch-model/run.mjs
```

For the observational baseline, use `ZY_DISPATCH_BASELINE=1` and overrides `ZY_BRIDGE_DIR` and `ZY_BUDGET_PLUGIN` from a fixed pre-change Git archive (d996e21e). Baseline intentionally checks the existing explicit-selection refusal and unselected flash execution rather than reporting a passing product feature. Final mode requires actual native exact selected pro route, native result/file read, original Chat natural result, independent unchanged manual default, separate purpose grants, duplicate request behavior, actual owner revoke between query and physical dispatch, absent route or effort denial, and STOP. Approve concurrent exact off and high effort grants separately, verify high as non-first route with independent physical calls and counters, revoke high without affecting off. Research uses provided synthetic descriptive data; it does not claim live public-source verification.

Evidence contains only synthetic observations and no credentials. Counters represent local SSE HTTP requests, not service-provider charges or claims of real-model intelligence.

Set `ZY_DISPATCH_REVIEW_ONLY=1` for the independent managed Work natural return check. It uses actual owner-only Chat model selection, native review notice and provider-call admission, exhausted and purpose-mismatched grants, actual queued review interrupted by owner revocation before the physical request, deterministic truthful receipt, and unchanged native Work/owner manual Chat models.
