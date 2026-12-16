# Where the AI was wrong

Filled in as it happens: what was wrong, how it was found, the fix.

## 1. A crash test that could not fail
- **Wrong:** The AI wrote T3 with five exact crash points. It checked the offers after the crash and after the restart, but not whether the seats had become free for the public in between.
- **Found:** By breaking the code on purpose. With the offer split into two transactions (a real crash bug), all five crash tests still passed. Only the random-kill test failed.
- **Fix:** Right after the crash the test now also checks that no seat is free while people are waiting. The same broken code was run again to see the test fail.

## 2. Fast clicks on the seat map lost seats
- **Wrong:** The click handler read the selected seats from a value that is only renewed when React draws the page again. Several clicks before the next draw all started from the same old list, so only the last seat stayed selected.
- **Found:** In the browser check. Three seats were clicked by a script and the hold had only one of them.
- **Fix:** The handler now updates that value itself, at once.

## 3. "Your hold has expired" when it had not
- **Wrong:** The page showed "your hold has expired" every time a hold disappeared without a click on this page. A hold that was cancelled or confirmed in another tab also got this message.
- **Found:** In the browser check, when the same user cancelled the hold from outside the page.
- **Fix:** The page compares the expiry time with the server's time and shows a different message for the second case.

## 4. Two waitlist races that all tests missed
- **Wrong (a):** When a user with an overdue hold asked for new seats, the old seats were released in the same transaction, but without the lock of their section. A worker that was serving that section at this moment could put the seats on sale without checking them against the waitlist.
- **Wrong (b):** A waiting user was passed over because of their own hold, even when that hold was already past its time and only waited for a worker. Ten minutes after a rush this is normal.
- **Found:** All 60 tests had passed five times. A separate AI agent was asked to review the code without being told what to expect, and it described both cases step by step. Both were then reproduced with tests that failed.
- **Fix:** (a) The old hold now ends in its own transaction, through the same code and locks as every expiry. (b) The worker first expires the overdue hold of the next person in line, then makes the offer. Tests: `review-findings.test.ts`.

## 5. A lost database connection ended the whole process
- **Wrong:** The code listened for lost connections only while they were idle in the pool. A connection lost in the middle of a transaction made Node.js exit, with all other requests of that API.
- **Found:** By the same review, and then reproduced with a script that closed the connection from the database side: "Unhandled 'error' event".
- **Fix:** A listener for the time of the transaction. The one request fails, the process goes on.

## 6. A fix that made things worse
- **Wrong:** nginx answers a broken address such as `/events/%00` itself, with an HTML page. The AI added a rule to turn this into the JSON error shape. The rule could not handle such an address, and the answer changed from 400 to 500.
- **Found:** By calling the address right after the change.
- **Fix:** That rule was removed. Only this kind of address still gets nginx's own 400 page; every other error has the JSON shape.

## 7. A check that proved nothing
- **Wrong:** The AI stopped Redis to see how `/health` reports it and got 503 for everything. The APIs had been restarted one second before and were not ready, so this said nothing about Redis.
- **Found:** `/health` is written to answer 200 even without Redis, so a 503 could not come from it.
- **Fix:** The check was repeated with healthy APIs: 200 with `"redis":"down"`, holds 503, `/me` 200.
