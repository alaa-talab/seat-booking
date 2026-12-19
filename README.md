# Event seat booking service

Hold seats for 10 minutes, confirm them, or lose them to the waitlist. NestJS, PostgreSQL, Redis, Next.js. The brief is in [TASK.md](TASK.md).

- [DESIGN.md](DESIGN.md): how double booking is prevented, what breaks first at large scale, monitoring, a rejected approach
- [DECISIONS.md](DECISIONS.md): every choice with its alternatives, and who made it
- [AI_MISTAKES.md](AI_MISTAKES.md): what the AI got wrong, written down as it happened

## Run it

You need Docker. From a fresh clone:

```bash
docker compose up
```

This starts PostgreSQL, Redis, the migrations and the seed, 2 APIs behind nginx, 2 workers and the page. The first start takes some minutes, because the images are built.

| What | Where |
|---|---|
| Web page | http://localhost:3000 |
| API | http://localhost:8080 |
| Event id of "Summer Concert" | `summer-concert` |
| PostgreSQL from your computer | `postgres://seats:seats@localhost:5442/seats` (not 5432, which is often in use) |
| Redis from your computer | `localhost:6389` |

```bash
curl -H 'X-User-Id: sara' http://localhost:8080/events/summer-concert
curl -H 'X-User-Id: sara' -H 'Content-Type: application/json' -d '{"seatIds":["B-4-7","B-4-8"]}' http://localhost:8080/events/summer-concert/holds
```

Start again with an empty database: `docker compose down -v`, then `docker compose up`.
After a code change: `docker compose up -d --build`.

## Run the tests and the load script

Both use the services that `docker compose up` started. With Node.js 22 or newer:

```bash
npm ci
npm test
npm run load
```

Without Node.js:

```bash
docker compose run --rm tests
docker compose run --rm load
```

The tests make their own events and remove them, so they do not touch the Summer Concert.

| Test | File in `backend/test` |
|---|---|
| T1: 200 users, one seat | `t1-same-seat.test.ts` |
| T2: confirm against expiry, 50 races | `t2-confirm-vs-expiry.test.ts` |
| T3: a worker is killed in the middle of its work | `t3-worker-crash.test.ts` |
| T4: rate limit over both APIs | `t4-rate-limit.test.ts` |
| T5: idempotency | `t5-idempotency.test.ts` |
| The other rules and the API answers | `api.test.ts`, `waitlist.test.ts` |
| Problems found in a second review | `review-findings.test.ts` |

Last result, from a fresh clone on Windows 11 with Docker Desktop: 65 of 65 tests passed in 3 runs with Node.js and 1 run in a container. One run takes 1 to 2 minutes; most of it is T3, which starts and kills real worker processes.

The load script makes a new event with 500 free seats each time, so it can be repeated. Options: `npm run load -- --ramp 0` (everybody in the same instant; the default spreads the start over 30 seconds), `--users 2000`, `--event summer-concert`. A real output is in [docs/load-output.txt](docs/load-output.txt).

## Where things are

```text
backend/migrations        tables and the constraints that guarantee the rules
backend/src/config.ts     the numbers of the rules: 10 minutes, 6 seats, 10 requests
backend/src/holds         create, confirm, cancel
backend/src/releases      how a hold ends (expiry and cancel share this code)
backend/src/waitlist      join, leave, and the offers made by the worker
backend/src/worker        the loop of a worker process
backend/src/idempotency, rate-limit, db, http
web/                      the page
```

**Live updates:** the page asks for the seat map and for the user's own data every second. Polling works with two APIs without sticky sessions or a message channel between them, a lost request repairs itself one second later, and it stays inside the 2 seconds of the brief. It costs more traffic than server-sent events. For one venue of 500 seats that is fine; `DESIGN.md` explains why it is the first thing to change for a large one.

## Assumptions

- **Offers come only from releases**, as R7 says. Joining a waitlist while seats are free gives `waiting`, and the page tells the user that seats are free.
- **All free seats of the section count** when seats are released, not only the ones just released. Entries are served in order until the released seats are used up or nobody fits.
- **A waiting user who already has an active hold is passed over** (R2) and keeps the place in the queue.
- **R6, "released at once":** if nobody waits in the section, the seats are free when the 204 arrives. If somebody waits, they show as `held` for a moment until a worker has given them out, so nobody can jump the queue.
- **Rate limit:** every hold request counts, also one that ends in 400 or 409. Requests refused with 429 do not count, and neither do idempotent replays. It is a sliding minute, not a clock minute.
- **Idempotency:** final answers (2xx, 400, 404, 409) are stored and repeated. 429 and 5xx are not, because nothing was decided and a retry should work. A key belongs to one request: the same key on another path also answers 422.
- **If Redis is down**, holds answer 503 because the limit cannot be checked. Confirm, cancel and reading still work.
- **`mine`** means held by me. A seat I booked is `booked`, and is in the list of my bookings.
- **X-User-Id may be percent-encoded**, because HTTP headers cannot carry Arabic letters. The page always encodes it and the API decodes it. Plain names work unchanged.
- **The event name is data**, so "Summer Concert" is not translated.
- **Errors from nginx itself** (both APIs down, body too large) use the same JSON shape. One exception: an address with a broken character such as `%00` gets nginx's own 400 page.
- **`/health`** does not need `X-User-Id`, so that Docker can call it. It answers 200 and names the part that is down.
- **Added to the API:** `GET /me?eventId=`, `serverTime` in `/me`, `retryAfterSeconds` in a 429, the header `X-Instance`, and the error codes `EVENT_NOT_FOUND`, `WAITLIST_ENTRY_NOT_FOUND`, `WAITLIST_ENTRY_NOT_WAITING`, `SERVICE_UNAVAILABLE`, `NOT_FOUND` and `INTERNAL_ERROR`.

## Skipped, and why

- **Browser tests that run by themselves.** The page was checked by hand in a real browser instead (hold, countdown, confirm, cancel, offer, expiry, every error message in both languages, right-to-left, phone width). The time went into the concurrency tests.
- **BullMQ.** A choice, not a gap: see `DESIGN.md`.
- **Cleaning up old rows.** Expired idempotency keys are ignored and replaced, but not deleted. Ended holds stay as history.
- **Monitoring.** `DESIGN.md` says what to watch; nothing is exported yet except `/health` and logs.

- **Not verified:** macOS, Linux without Docker Desktop, and browsers other than a Chromium one.

## With more time

1. Cache the shared seat map for a moment, then send only changes over SSE.
2. Automatic browser tests for the page.
3. Metrics for the signals in `DESIGN.md`, first the age of the oldest overdue hold.
4. A test that freezes a worker instead of killing it, and one that cuts the database connection during a commit.
5. A cleanup job for old idempotency keys.

## Where the AI was wrong

What went wrong in this session, and how it was found:

1. **A crash test that could not fail.** The first T3 checked the offers after a crash, but not whether seats had leaked to the public. Found by breaking the code on purpose: five crash tests still passed on broken code. The test now checks the moment right after the crash too.
2. **Two waitlist races that 60 passing tests missed.** Seats of an overdue hold could be released without the lock of their section, and a waiting user could be passed over because of their own overdue hold. Found by a second, independent AI review, then reproduced with failing tests, then fixed.
3. **A lost database connection ended the whole API process.** Found by the same review and reproduced with a script: `Unhandled 'error' event`. Now only the one request fails.
4. **Fast clicks lost seats on the map.** Found in the browser: three seats clicked, one held.
5. **"Your hold has expired" when it had not.** The page said so when the hold was cancelled in another tab. Found in the browser.
6. **A fix that made things worse.** A new nginx rule turned a 400 into a 500. Found by calling the address right after the change; the rule was removed.
7. **A check that proved nothing.** Redis was stopped while the APIs were still starting, so the 503 had another cause. The check was repeated properly.

What helped most: writing the tests first, breaking the code on purpose to see the tests fail, and a review by an agent that did not know what to expect.

The AI (Claude Code) wrote the code, the tests and the documents, and made the choices in `DECISIONS.md`. The session log, [docs/ai-session.md](docs/ai-session.md), shows the whole work. The same list, as it was written during the work, is in [AI_MISTAKES.md](AI_MISTAKES.md).
