# Native ordinary Work evidence

Actual loopback rc.4 Web host + native Chat/Work turns, real write/read/bash and separate later manual Work turn. The only model service is a local synthetic SSE endpoint. No production state, real API or provider costs. A temporary HOME/DSH_HOME/workspace is removed on exit.

The baseline mode intentionally demonstrates that native turn completion and worker self-report can disagree with actual effects. The final mode requires the native evidence projection, a real original-Chat review, exact turn/call/result IDs, truthful distinctions for absent/failed/partial evidence, native command exit status (not inferred tests passed), independent persisted bytes, and legitimate tool-free knowledge.

Run with an existing isolated rc.4 installation and Node 24:
```sh
env -i HOME="$HOME" PATH="$HOME/.local/node24/bin:/usr/bin:/bin" LANG=C.UTF-8 \
 DSH_PREFIX=/path/to/isolated-rc4-prefix ZY_PROOF_EVIDENCE=/tmp/work-evidence.json \
 "$HOME/.local/node24/bin/node" runtime/tests/chat-native-result-evidence/run.mjs
```

Set `ZY_PROOF_BASELINE=1` and path overrides `ZY_BRIDGE_DIR`, `ZY_BUDGET_PLUGIN` to a frozen pre-change source snapshot for baseline observations. Successful synthetic natural replies describe the structured native evidence actually provided in the prompt. They do not demonstrate real-model reasoning quality.
