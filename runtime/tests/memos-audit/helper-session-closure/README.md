# B24 native MemOS auxiliary transport closure
Candidate extends **owner-needs-closure**, not a pristine or skill-only package. Stage a NEW isolated package from verified pristine native beta.1:
```
python3 runtime/tests/memos-audit/helper-session-closure/stage-runtime.py --source-package <pristine-2.0.16-beta.1> --output <new-isolated-package>
```
Apply/pin the generated candidate's bridge and stage together; never mutate a running package. A deployment must verify package SHA, actual same-source rc.4 host, and retain rollback. Existing owner settings and stores are not migrated or changed. Native auxiliary requests retain the owning internal DSH session for route/budget attribution; only x-opencode-session is derived per owner session/provider/model so helper text does not join the vendor's main conversation. Explicit independent memory model remains independent; no automatic change of mode, endpoint, budget or credentials. New native-e2e.py is loopback-only. Full-mode setting validation uses the same final stage in memory-owner-controls-evidence/native-memory-admin-e2e.py.
