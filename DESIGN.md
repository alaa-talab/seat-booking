# Design

## The parts

```text
browser ── web :3000 (Next.js)
   └────── nginx :8080 ──┬── api1 ──┬── PostgreSQL   holds, seats, bookings, waitlist, idempotency keys
                         └── api2 ──┤
                  worker1, worker2 ─┘
                   api1, api2 ────────── Redis       rate limit only
```

PostgreSQL decides everything that must be right. APIs and workers keep no state, so any of them can die at any moment. All choices with their alternatives are in [DECISIONS.md](DECISIONS.md).

## How double booking is prevented

**One row in `hold_seats` means "this hold owns this seat", and a partial unique index allows one live row per seat:**

```sql
CREATE UNIQUE INDEX one_owner_per_seat ON hold_seats (event_id, seat_id) WHERE state <> 'released';
```

A booking is a confirmed hold and keeps its rows, so this one index covers holds and bookings. A hold inserts all its seats in one transaction with `ON CONFLICT DO NOTHING`. When two requests want the same seat, the second waits for the first inside PostgreSQL. If any seat is missing from the result, everything rolls back and the missing seats are the `unavailable` list.

**Why this way:** a lock protects the data only if every piece of code remembers to take it, now and after the next change. The index cannot be forgotten. It also needs no extra system, and there is no lock that can time out while its owner is still working.

**Confirm against expiry.** Both update the same row, with opposite conditions (`expires_at > clock_timestamp()` and `<=`), and a hold can leave `active` only once. The row lock puts them in order, so exactly one wins. The time is read *after* the lock is ours. `now()` would be the start of the transaction, and a confirm that waited could then succeed after the expiry.

**Released seats.** If somebody is waiting in the section, the seats first become `releasing`: still blocked for the public, free for the waitlist. One worker transaction takes the seats, creates the offer and marks the entry. If the worker dies inside it, PostgreSQL undoes all of it and the next worker finds the seats still `releasing`. The job is the state of the rows, so it cannot be lost or done twice. `UNIQUE (waitlist_entry_id)` also makes a second offer for one entry impossible.

## What breaks first: 50,000 seats, 200,000 people at the same moment

1. **The seat map.** Every open page reads the whole map each second. For 500 seats that is 45 KB; for 50,000 seats it is about 4.5 MB, 200,000 times a second. This fails before booking is even a problem. The load script already shows it: with 1,000 people in the same instant, reading the map is slower than holding (see `docs/load-output.txt`).
   *Fix:* one shared map per section, the same for everybody, built once per second and served from a cache or CDN. The page adds "mine" itself from `/me`. Then send only changes, over SSE, through a fan-out layer.
2. **The database connections.** There are 2 × 20. A wave of holds waits for a connection, and after 15 s requests fail.
   *Fix:* a waiting room in front that lets in a fixed number of people per second. With 200,000 people and 50,000 seats, most must wait or lose anyway, so let them wait cheaply. Also a quick "already taken" check in Redis that refuses obvious losers early. PostgreSQL still decides; Redis may only say no.
3. **Ten minutes later.** Most unconfirmed holds expire in the same few seconds. Releases in one section run one at a time, so a section with 10,000 seats would be slow.
   *Fix:* smaller lock areas (block instead of section), several expiries per transaction, more workers.
4. **One database.** After that, the write speed of one PostgreSQL server is the limit. Events do not share data, so split by event. One very large event can be split by section, if a hold must stay inside one section.

## What I would monitor

| Signal | Alert when | Why |
|---|---|---|
| Rule check in the database: seats with two owners, confirmed holds without a booking | more than 0: wake somebody up | The one thing that must never happen |
| Age of the oldest hold that is past its time but still active | over 5 s | Workers are dead or too slow |
| Age of the oldest `releasing` seat | over 5 s | The waitlist is stuck, seats are not on sale |
| 5xx rate, and 95th percentile time per endpoint | over 1 %, over 1 s | Users feel it |
| Requests waiting for a database connection | above 0 for 1 minute | The first sign of overload |
| Deadlocks, sessions idle in a transaction | any | A broken lock order, or a frozen process |
| Redis reachable | down for 10 s | Holds answer 503 without it |
| Share of 429, 409 and `HOLD_EXPIRED` on confirm | sudden change | Bots, or a confusing page |

## Considered and rejected: BullMQ with one delayed job per hold

It was suggested in the brief and it is the usual choice: when a hold is made, schedule an "expire" job for 10 minutes later. I rejected it because the hold is in PostgreSQL and the job is in Redis, and the two cannot be saved together. A crash between them leaves a hold that never expires, or a job without a hold. The repair is a regular check of the database for overdue holds, and that check alone already does the whole job. BullMQ can also deliver a job twice, so the "exactly once" work in PostgreSQL would be needed anyway. The price of my choice is 5 small queries per second and worker, and an expiry that is noticed up to 0.2 s late. The confirm rule itself is exact, because it checks the time and not the worker.

## Known limits

- PostgreSQL is a single point of failure. Without a replica, the service stops with it.
- If Redis restarts and loses its data, users get a fresh limit of 10 requests.
- `X-User-Id` is trusted, as the brief says. Anybody can act as anybody, and can avoid the rate limit with new names.
