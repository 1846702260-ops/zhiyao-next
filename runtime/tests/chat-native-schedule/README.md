# Native Chat scheduling acceptance

This runner uses the actual rc.4 Web host, native schedule_create, schedule_list, schedule_view, schedule_edit tools and schedule service. It uses a fresh temporary HOME/DSH_HOME, ephemeral loopback host and synthetic Messages-protocol model. No production files, real provider credentials, or paid model requests. Timings are real wall-clock, not advanced clocks or direct schedule/run substitutions.

Run with Node 24 and a verified compatible isolated rc.4 prefix:

```sh
env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 DSH_PREFIX=/path/to/isolated-rc4-prefix ZY_SCHEDULE_EVIDENCE=/path/to/evidence.json ZY_EXPECT_SCHEDULE_AUTHORIZED=1 node runtime/tests/chat-native-schedule/run.mjs
```

Optional ZY_BRIDGE_DIR can point to a fixed archived bridge to compare versions. Omit the strict expectation flag when reproducing a legacy failure; the actual acceptance status of each due execution remains explicit in evidence.

The fixture checks creation with real native consent / rejection, listing, viewing, pause, resume, deletion, same-session delivery with no App socket connected, actual host process shutdown across the scheduled instant and cold restart, native message/receipt linkage, no duplicated due event, real tool output and matching natural reply in the original Chat. The only model is the synthetic localhost fixture and the scheduled task computes 2+3; a correct result does not establish general real-model quality.

Baseline 6f837135: native scheduler itself delivered on time without a connected App and recovered after restart, but the Chat compatibility tool rejected both real native schedule-source messages as unauthorized. This is the product defect, not a model quota or timer failure. In particular, a single RRULE occurrence can arrive as [SCHEDULE REMINDER BATCH], not just [SCHEDULE REMINDER]. The runner retains only a sanitized JSON evidence summary when requested and removes its own synthetic session directory on completion.

Optional ZY_SCHEDULE_COMPLEX_ONLY=1 runs a separate single actual occurrence (without repeating management scenarios), using the existing local synthetic budget fixture. It checks a native scheduled Chat request dispatches one independent standard Work, the exact occurrence/message identity and owner terms remain attached, native Work really reads its synthetic file once, and the result returns to the original Chat via a correlated assistant reply or durable native receipt. This is not a real-model reasoning or long-running device/push test.
