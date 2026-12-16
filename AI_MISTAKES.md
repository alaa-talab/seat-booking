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
