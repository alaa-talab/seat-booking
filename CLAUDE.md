# Seat booking service: working rules

`TASK.md` is the employer's brief and the source of truth. Read all of it before any work. If it is missing, stop and ask for it.

## How we work
- For each design decision, write the options, the trade-offs and the choice in `DECISIONS.md`, and say who made it. Alaa has asked you to choose and keep going; Alaa can change any choice. Never write that Alaa decided something the AI decided.
- Work in small steps. Explain each one in plain words in `WALKTHROUGH.md`, because Alaa must walk through this code in an interview and change a rule live.
- Write the test for a rule before the code for that rule.
- Commit after each working step with a clear message. Never squash or rewrite history; the reviewers read it.
- Never claim something passes without running it. Show the output.
- When you get something wrong, add it to `AI_MISTAKES.md` right away: what was wrong, how it was found, the fix. Only real mistakes, never invented ones.
- Record assumptions and skipped items in the README as they happen.

## Constraints
- TypeScript, NestJS, PostgreSQL, Redis, Next.js, React. Migrations only; the ORM must never create or change tables.
- `docker compose up` from a fresh clone must start everything.
- Port 5432 is already used on this PC. Keep PostgreSQL off host port 5432.
- The AI session log and this repository will be public. No personal details, secrets, salaries or other job applications in chat, code or commits.
