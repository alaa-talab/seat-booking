# Decisions

Every choice below was made by the AI (Claude Code), because Alaa asked it to choose and keep going.
Alaa can change any of them. If that happens, the entry will say so.

## Core: correctness

### D1. What makes a double booking impossible (R1)
- **Options.** (a) `SELECT ... FOR UPDATE` on seat rows. (b) A lock in Redis. (c) A unique index in PostgreSQL.
- **Trade-offs.** (a) works only if every code path remembers to lock. (b) can fail: a Redis lock can time out while its owner is still working, and Redis does not commit together with PostgreSQL. (c) cannot be forgotten: the database refuses the second row whatever the code does.
- **Choice: (c).** One row in `hold_seats` means "this hold owns this seat". A partial unique index on `(event_id, seat_id) WHERE state <> 'released'` allows one live owner per seat. A booking is a confirmed hold and keeps the same rows, so one index covers holds and bookings together.
- Holds use `INSERT ... ON CONFLICT DO NOTHING RETURNING seat_id`. The seats that do not come back are exactly the "unavailable" list. If any is missing, the whole hold rolls back (R3).

### D2. One active hold per user (R2)
- **Choice:** a partial unique index on `holds(event_id, user_id) WHERE status = 'active'`. Same reasoning as D1.

### D3. Clock (R4)
- **Choice:** only PostgreSQL's clock is used for expiry. API and worker clocks are never compared with `expires_at`.
- **Trap:** `now()` is the time the transaction *started*. A confirm that waits for a lock could pass an old `now()` check after the hold has expired. So the code takes the lock first and then compares with `clock_timestamp()` in a separate statement.

### D4. Confirm against expiry (R5)
- **Options.** (a) Check in code, then write. (b) A guarded update on one row.
- **Choice: (b).** Both sides lock the same `holds` row, then run one of these:
  - confirm: `... SET status='confirmed' WHERE status='active' AND expires_at > clock_timestamp()`
  - expire: `... SET status='expired' WHERE status='active' AND expires_at <= clock_timestamp()`
- The two conditions are opposites and the status can leave `active` only once, so exactly one can win. A trigger refuses any change away from a final status, as a second line of defence. The booking row or the seat release is written in the same transaction as the status.

### D5. The queue for background work (R10)
- **Options.** (a) BullMQ with a delayed job per hold. (b) PostgreSQL itself as the queue.
- **Trade-offs.** With (a) the job lives in Redis and the hold in PostgreSQL. A crash between the two writes loses a job or leaves a job with no hold, so a database sweep is needed anyway, and BullMQ can deliver a job twice. With (b) the "job" is the state of the rows: an active hold past its expiry, or a seat in state `releasing`. The work and its completion commit in one transaction.
- **Choice: (b)**, polled every 200 ms by each worker through small partial indexes. The cost is a little constant load on the database. Redis is used for the rate limit.

### D6. What happens to seats between "released" and "offered" (R6, R7)
- **Problem.** If a released seat became free at once, a normal user could take it before the waitlist was checked.
- **Choice.** `hold_seats.state` goes `taken` -> `releasing` -> `released`. A `releasing` seat still counts as occupied in the unique index, so the public cannot take it.
  - If nobody is waiting in that section, the seats go straight to `released` in the same transaction as the cancel or expiry, so they are free at once (R6).
  - If somebody is waiting, they stay `releasing` until a worker has offered them or found that no entry fits.

### D7. Crash in the middle of an offer (R7, R10)
- **Choice.** One offer is one transaction: take the seats, create the hold, mark the entry `offered`. If the worker dies, PostgreSQL rolls all of it back, the seats are still `releasing`, and any worker starts again.
- `holds.waitlist_entry_id` is UNIQUE, so one entry can never own two offers even if the code is wrong.
- If a worker's machine freezes instead of dying, `idle_in_transaction_session_timeout` (10 s) makes PostgreSQL end its transaction.

### D8. Section lock
- **Problem.** "Is anybody waiting?", "which seats are free?" and "join the waitlist" must not interleave, or a person could join just after the check and miss the release.
- **Options.** (a) Lock rows in a `sections` table. (b) PostgreSQL advisory locks, shared and exclusive. (c) No lock, and retry on conflict.
- **Choice: (b).** Creating a hold takes the section lock in *shared* mode, so holds do not block each other. Release, offer and waitlist changes take it in *exclusive* mode for a few milliseconds. Advisory locks queue fairly and write nothing to disk; shared row locks write to the row and can starve the exclusive side.

### D9. Lock order (no deadlocks)
1. idempotency key row
2. section locks, sorted by name
3. hold row / "one active hold" index entry
4. seats, sorted by id

Each worker transaction makes at most one offer, so it touches one user. No code changes a seat to `releasing` or `released` without the exclusive lock of its section. (The first version broke this rule in one place; see `AI_MISTAKES.md`, 4.) If PostgreSQL still reports a deadlock (`40P01`), the transaction is retried, at most 3 times.

### D10. Idempotency (R9)
- **Choice.** A table in PostgreSQL with primary key `(user_id, key)`. The key row is inserted in the *same transaction* as the work. A second identical request waits on that insert, then reads the stored response. If the first one crashed, its key row is gone too and the second does the work.
- Stored: the final answers 2xx, 400, 404 and 409. Not stored: 429 and 5xx, because nothing was decided and the client should be able to retry with the same key.
- The fingerprint covers method, path and body. Using a hold's key on a confirm, or on another hold's confirm, answers 422. One key means one request.
- The response is stored as text, not `jsonb`, because `jsonb` reorders the keys and the replay would not be identical.

### D11. Rate limit (R8)
- **Options.** (a) Fixed window counter. (b) Sliding window log.
- **Trade-offs.** (a) is simpler but allows 10 requests at 0:59 and 10 more at 1:01. (b) keeps at most 10 timestamps per user and is exact.
- **Choice: (b)**, as one Lua script in Redis, so the check and the write are atomic across both APIs. It uses the clock of Redis, so API clocks do not matter.
- Every hold request counts, even if it later gets 400 or 409. Requests refused with 429 do not count, otherwise a retrying client would never get back in. An idempotent replay does not count.
- If Redis is down, holds answer 503 (fail closed), because R8 has no exceptions. Confirm, cancel and reading still work.

### D12. Isolation level
- **Choice:** READ COMMITTED with explicit locks and constraints. SERIALIZABLE would also be correct, but under this contention it turns waiting into many retries.

## Product rules where the brief leaves a choice

- **D13.** An offer is triggered only by a release, as R7 says. Joining while seats are free gives `waiting`, not an instant offer. The page tells the user that seats are free.
- **D14.** A waiting user who already has an active hold cannot get an offer (R2). Their entry is skipped for that release and keeps its place. A hold past its time does not count as active here: the worker expires it first and then makes the offer.
- **D15.** When seats are released, all free seats in the section count, not only the ones just released. Entries are served one by one until the released seats are used up or nobody fits. What is left goes back on sale.
- **D16.** A hold past its expiry time that the worker has not processed yet is treated as expired everywhere: confirm gives `HOLD_EXPIRED`, cancel gives `HOLD_NOT_ACTIVE`, `/me` shows no active hold.

## Tools and structure

- **D17. Plain SQL with `pg`, no ORM.** Locks and partial indexes are the heart of this task, and SQL shows them directly. Migrations are SQL files run by `node-pg-migrate`.
- **D18. API and worker share one codebase and one image**, with two entry points, so a rule exists in one place.
- **D19. Live updates: polling every second.** It works with two APIs and no sticky sessions, and is at most about 1 s old. SSE would send less data but needs a fan-out between APIs. This is the first thing to change at larger scale (see `DESIGN.md`).
- **D20. Versions.** NestJS 11 and TypeScript 5.9 instead of the newest majors (12 and 7), because `ts-jest` does not support TypeScript 7 yet and the older pair is proven together.
- **D21. Tests.** T1, T4 and T5 go through nginx to both real APIs, each with its own temporary event. T3 must decide which worker does the work, so it runs real worker processes against a second database on the same PostgreSQL server, which the compose workers do not touch. The worker is really killed in the middle of its transaction.
