# Where the AI was wrong

Filled in as it happens: what was wrong, how it was found, the fix.

## 1. A crash test that could not fail
- **Wrong:** The AI wrote T3 with five exact crash points. It checked the offers after the crash and after the restart, but not whether the seats had become free for the public in between.
- **Found:** By breaking the code on purpose. With the offer split into two transactions (a real crash bug), all five crash tests still passed. Only the random-kill test failed.
- **Fix:** Right after the crash the test now also checks that no seat is free while people are waiting. The same broken code was run again to see the test fail.
