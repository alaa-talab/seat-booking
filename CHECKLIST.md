# Checklist (TASK.md is the source of truth)

Reviewers check R1, R5, R7, R8 and R10 first.

## Day 1: correct core
- [x] Design decisions 1-4 below
- [x] Docker Compose: PostgreSQL, Redis, 2 APIs behind a proxy (:8080), 2 workers, web (:3000)
- [x] Migrations with database constraints; seed with 500 seats
- [x] Holds, all or nothing (R1, R2, R3) + T1
- [x] Confirm, cancel, expiry by the database clock (R4, R5, R6) + T2
- [x] Idempotency keys (R9) + T5
- [x] Shared rate limit (R8) + T4

## Day 2: workers, page, proof
- [x] Waitlist offers, exactly once, crash-safe (R7, R10) + T3
- [x] Remaining endpoints and the error format
- [x] Web page: seat map, countdown, waitlist, errors, timezones, English/Arabic RTL
- [x] Load script for 1,000 users
- [x] DESIGN.md (max 2 pages), README, "Where the AI was wrong"
- [x] Fresh clone test: compose, tests, load script
- [ ] Session log exported and checked for private details
- [ ] Public repository, then the application form

## Decisions to make and be able to explain
1. What makes a double booking impossible: row locks, a unique or exclusion constraint, or both?
2. When a confirm and an expiry arrive together, what decides the winner?
3. If a worker dies halfway through an offer, what state is left, and who finishes the work?
4. Where does the rate limit count live, so that both API instances share it?
5. How does the seat map stay under 2 seconds old: polling, SSE or websockets?
