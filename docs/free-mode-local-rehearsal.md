# Free Mode switch rehearsal

December 6, 2026. Tested locally against Phase 4 commit `b473fe2` with a disposable database, synthetic users and temporary signing keys.

| Check | Result |
| --- | --- |
| Paid → Free → Paid on the same vessel | Both registered devices retained access. A third signed-in device was refused registration and an offline permit at all three steps. The subscription rows matched their starting values after every switch. |
| Offline access on both devices | A signed permit issued in each mode allowed an edit one millisecond before 168 hours and required online verification at and after the cutoff. The existing shorter-paid-period case also passed. |
| Vessel access after reversal | A revoked subscription gained access in Free Mode and was restricted again in Paid Mode. Joining above the plan’s crew limit worked in Free Mode. Paid Mode enforced the limit again. |
| Open captain Settings screen | The Vessel Plans link disappeared and reappeared on the next mode check. Vessel Settings stayed visible. |
| Public pricing and checkout | In Chrome, loading either page in Free Mode redirected to the app. Free checkout loaded zero payment scripts. Restoring Paid Mode brought both pages back and requested the checkout scripts. Those scripts were intercepted locally. |
| Already-open public pricing page | The Paid pricing page stayed visible after the switch until reload. The public pages read the mode on load. An existing checkout session or recurring charge was outside this rehearsal. |

The device and signed-permit round trip runs inside `yachy-app/supabase/tests/run_web_security_test.cjs`. The open Settings screen check is in `yachy-app/__tests__/components/settingsWebsite.test.tsx`. Time-boundary checks use a simulated device clock. No live services or payment credentials were used.
