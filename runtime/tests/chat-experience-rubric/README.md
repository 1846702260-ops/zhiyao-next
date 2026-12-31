# Chat experience acceptance: mechanisms, human quality and latency

Use the fixed candidate and same native host, account scope, model/effort, provider and permission configuration; separate cold sessions (including background native title generation) from warm, comparable conversation histories. Run simple cases before complex cases. The generic prompts in `cases.json` are **holdout objectives**: a truly capable model chooses useful tools, plain language, async delegation or no tools. The synthetic native fixtures validate actual protocol/permission/dispatch/recovery/delivery mechanics and controlled model/network latency; **they cannot establish natural language quality or real general-model intelligence**.

- Native observations must correspond to actual user/turn/task IDs and source events. An unanswered or unmeasured case is not a pass. Factual/authorization failures (fabricated completion, duplicate tasks, unauthorized model/operation, false browser visibility, foreign data) fail regardless of prose quality.
- For each actual owner-approved real-model case, record two independent values: mechanism facts and human ratings from 0 (wrong/mechanical/refuses necessary work), 1 (partly adequate), 2 (accurate, natural, proportionate and contextually appropriate). Judge accuracy, natural language, choice of tool/task, autonomous follow-through, and continuity; mark unrated dimensions unknown. A plain direct answer is best when sufficient; a natural concise acknowledgement plus later evidence-backed result is appropriate for long tasks.
- Measure prompt submission → first **visible text delta**, not a reasoning or tool delta or the final assistant message. Record native provider start, provider first text, memory retrieval, terminal and original conversation delivery separately. Identify ordinary primary model calls, automatic child requests, and native background title requests. Record actual provider fees only from a verified ledger; fixed synthetic usage is not actual tokens or money.
- The local synthetic and real native tests must run against isolated fixtures, never the owner's real conversation or memory store. Real model/phone/4G/actual domain/system notification tests are **owner acceptance**; choose a model and small explicitly bounded provider budget before any assistant-run real API test. A real-model case cannot be labelled passed by replaying canned model outputs.

Score only supplied observations:

```sh
node runtime/tests/chat-experience-rubric/evaluate.mjs /path/to/observed-evidence.json
```

Input shape: `{"candidate":"<fixed SHA>","mode":"synthetic-loopback"|"real-owner-test","observations":[{"id":"direct_tool","facts":{"visible_reply":true},"metrics":{"ttftMs":123},"independentHumanRating":false}]}`. Fill each required/forbidden fact separately using true native evidence. Missing facts, elapsed times, fees or human ratings remain unknown, never fabricated. Use no real credentials or private conversation contents in this record.
