# NightFix

[![CI](https://github.com/Lokendra-Singh-Rajput/NightFix/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lokendra-Singh-Rajput/NightFix/actions/workflows/ci.yml)
[![Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-green)](LICENSE)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Lokendra-Singh-Rajput_NightFix&metric=alert_status)](https://sonarcloud.io/summary/overall?id=Lokendra-Singh-Rajput_NightFix)

**Wake up to a reproduced bug, a proposed fix and a test you can run yourself.**

NightFix helps a maintainer investigate selected TypeScript bugs. Omega coordinates the work. Tirion diagnoses the problem, writes a failing test and proposes a patch. Guardian reruns the same test against the repair. A maintainer decides what to publish and merge.

[Reviewer guide](docs/SUBMISSION.md) · [Overnight report](docs/OVERNIGHT.md) · [Operator runbook](docs/RUNBOOK.md) · [SonarQube on main](https://sonarcloud.io/summary/overall?id=Lokendra-Singh-Rajput_NightFix&branch=main)

[Connected workspace and verified language matrix](docs/WORKSPACE.md) · [Demo storyboard](docs/SUBMISSION.md#three-minute-recording-guide)

The development server also offers a limited local preview for single-expression JavaScript and TypeScript functions. It uses your own model access. The static dashboard contains historical evidence only.

## A bug NightFix found in its own review process

A pull request targeting another feature branch passed SonarQube, but Guardian rejected it. The analysis listed `main` as the base and the feature branch as the target. Guardian checked the wrong field.

For [issue #20](https://github.com/Lokendra-Singh-Rajput/NightFix/issues/20), Tirion wrote a [regression test](tests/issue-20.test.ts) that reproduced the rejection. The [repair](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/21/files) uses the explicit target when present and falls back to the base otherwise. Guardian still checks the branch and commit. The preview took **49.2 seconds**. Its implementation and test diff match PR #21 byte for byte.

## Open the morning brief

Use Node.js 25.5.0, as pinned in `.nvmrc`. From the repository root, run

```sh
npm ci --ignore-scripts
npm run setup
npm run dev
```

Open the local URL printed by Vite. The dashboard reads saved, sanitized evidence. Browsing it requires no model login and starts no agents.

| View | What to inspect |
| --- | --- |
| Overview | Select an agent to see its contribution to issue #20. Open **Review patch** for the full diff. |
| Repairs | Compare the #20 match with the different Scout implementation in PR #18. |
| Night runs | Follow 37 observations over 6 hours 10 minutes, including five locally verified diagnostic repairs. |
| Recovery | Inspect the interruption, restart and unchanged regression test. |
| Quality gates | Check which PR revision each recorded SonarQube verdict covered. |

The [December 20–21 watch](docs/OVERNIGHT.md), the GitHub issue previews and the [recovery drill](runs/public/8ee65954-a44a-4817-9605-960d7e922c1a.json) were separate executions. The five local repairs finished within 45 minutes. Monitoring continued through the deadline with zero recorded gaps.

## How the agents work

```mermaid
flowchart LR
  A[Scout] --> B[Detective]
  B --> C[Reproducer]
  C -->|Expected failure| D[Surgeon]
  D --> E[Guardian]
```

| Agent | Responsibility |
| --- | --- |
| Scout | Select an eligible issue or local case and identify the source revision. |
| Detective | Use Tirion to trace the failure to a specific assumption in the code. |
| Reproducer | Ask Tirion for a regression test and verify that it fails for the expected reason. |
| Surgeon | Ask Tirion to repair the implementation while preserving the test. |
| Guardian | Independently verify the candidate. For a published PR, check SonarQube against its current head. |

Omega manages scheduling and checkpoints in the [night watch](scripts/orchestration/watch/scheduler.ts). The [issue preview](scripts/orchestration/issue/run.ts) prepares a local candidate for review. The [SonarQube feedback workflow](scripts/orchestration/github/feedback/workflow.ts) handles eligible draft PRs separately.

## Run the checks

```sh
node --test tests/dashboard.test.ts tests/issue-20.test.ts
npm run check
```

The first command checks the dashboard evidence and stacked-PR regression. The full check runs the offline suite, TypeScript and the production build. See the [runbook](docs/RUNBOOK.md) for live Tirion setup, recovery drills and bounded overnight scheduling.

**Scope.** The issue workflow accepts selected owner-authored bugs in NightFix and restricts the files a candidate may change. Use trusted inputs. A local pass does not establish a remote quality gate. Private receipts, prompts and credentials stay outside the public evidence.

Built by Lokendra Singh Rajput for Night Shift. Tirion was the primary coding agent. ChatGPT/Codex assisted with planning, implementation, dashboard design, review and verification.

## License

Copyright 2026 Lokendra Singh Rajput. NightFix is licensed under the [Apache License, Version 2.0](LICENSE).
