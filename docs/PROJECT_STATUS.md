# NightFix project status

**20 December 2026 · Night Shift hackathon**  |  [Dashboard assignment](DASHBOARD_TASKS.md) · [Repository](https://github.com/Lokendra-Singh-Rajput/NightFix) · [Event rules](https://www.wemakedevs.org/hackathons/nightshift/rules)

NightFix investigates supported GitHub issues, asks Tirion for a regression and a repair, and uses Omega to coordinate the work. Guardian independently tests the change and checks SonarQube against the exact PR head. A person reviews the draft before merge.

## What works

| Milestone | Evidence and limits |
| --- | --- |
| Setup and recovery | React, TypeScript, Vite, SQLite, Omega and Tirion. [PR #1](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/1) added supervised workers and checkpoint recovery. A short recovery test is separate from overnight qualification. |
| Five stages | Scout selects work, Detective diagnoses, Reproducer writes a failing test, Surgeon repairs, Guardian verifies. PRs #2–6 merged. |
| Phase 4A | [PR #7](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/7) merged into main. One local command completed all stages. Offline recovery tests check that a restart skips completed work. |
| Phase 4B | [PR #9](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/9) passed analysis and remains open. [Issue #8](https://github.com/Lokendra-Singh-Rajput/NightFix/issues/8) exposed an incorrect authentication diagnosis. After a temporary-directory fix, Guardian rechecked the saved repair without repeating Tirion calls. [Draft #10](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/10) passed remote verification. |
| Phase 4C | [PR #11](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/11) includes #9 and passed analysis at `0cd4266`. A local preview at `48e05c1` used three real Tirion workers. The proposed patch passed 56 controls and 104 tests including the generated test. The workflow suite has 103 tests. Scope remains numeric and phrase-boundary errors in one diagnostic function. |
| Phase 4D | Work in progress on `feature/sonar-feedback`. A passing feedback loop has not yet been verified. |

The dashboard branch starts at `main` commit `d53a454`. It contains the Phase 4A baseline. Later open PRs are not dependencies for dashboard development. Do not merge #9 and #11 independently without reviewing their overlap.

## Parallel plan

| Owner | Next deliverable | Acceptance |
| --- | --- | --- |
| Lokendra · backend | Finish Phase 4D using Tirion and Omega | Inspect a real PR read-only. Test bounded correction of supported findings, refusal of stale results, preservation of tests, explicit approval of new hashes and verification of the exact new head. Distinguish offline simulations from live results. |
| Dashboard teammate | Build the read-only run dashboard and morning report | Follow [DASHBOARD_TASKS.md](DASHBOARD_TASKS.md). Start with labeled sample data and preserve the health check. |
| Lokendra · backend | Phase 5 scheduler and read-only dashboard API | Implement a sanitized snapshot matching [the proposed interface](../src/dashboard/contract.ts). Add bounded work, backoff, deduplication, crash recovery, timestamps and an unattended approval queue. No automatic merges. |
| Both | Integration and review | Compare one live run against the UI, test offline and stale states, inspect redacted logs, review open PRs and confirm the final main quality gate. |

## Submission checklist

- [ ] Agree on an open-source license and add it. Audit tracked files for secrets. Update the README with reproducible setup and honest tool attribution. Tirion is the primary coding tool. ChatGPT/Codex helped plan, verify and fix integration issues.
- [ ] Run a real unattended shift for at least six consecutive hours. Record timestamps, meaningful work, waits, errors and outcomes. Do not intervene or count sample data as evidence. Schedule a second attempt if needed.
- [ ] Separately record stopping a real job mid-run, restarting and resuming without repeating completed stages.
- [ ] Verify SonarQube on final main. Publish only reviewed, sanitized evidence. Keep raw prompts, credentials and private runs out of the repo.
- [ ] Record a demo of at most three minutes showing Tirion building, Omega running, recovery and the morning report. Complete the feedback form and submit the required links and log by **23 December 2026, 11:59 PM IST**.
