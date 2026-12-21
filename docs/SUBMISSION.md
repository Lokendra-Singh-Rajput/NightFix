# NightFix · Night Shift reviewer guide

**Solo developer** — Lokendra Singh Rajput

[Repository](https://github.com/Lokendra-Singh-Rajput/NightFix) · [Start the dashboard](../README.md#open-the-morning-brief) · [Main quality gate](https://sonarcloud.io/summary/overall?id=Lokendra-Singh-Rajput_NightFix&branch=main)

NightFix prepares a bug fix for a maintainer to review. Omega coordinates five agents and supervises Tirion for diagnosis, regression testing and repair. The reviewer can check the original failure, inspect the patch and match the published change to a SonarQube verdict.

## 1. Verify a real repair

[Issue #20](https://github.com/Lokendra-Singh-Rajput/NightFix/issues/20) surfaced when PR #19 targeted another feature branch. Guardian rejected a passing analysis because it compared the wrong branch. In **Overview**, select Reproducer and Surgeon to see the failing case and repair. Open [PR #21](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/21/files) to review both files.

To compare the patch with the [recorded preview](../src/dashboard/issues.json), run this from a full Git clone with the original history and default Git diff settings.

```sh
git diff --no-ext-diff 1ab9952770b3309d91727340434be4659c3a41a3 c0e102f625e1c045a55f63ec06f048e4e0f61cdf -- scripts/guardian/pr.ts tests/issue-20.test.ts | shasum -a 256
```

Expected SHA-256 is `247e00c1077bb51e0e71625ebfc7bcce1fb7c82498eb28c290b91ba74eb5aa18`. The digest covers these two files only. The preview produced a local review candidate. [SonarQube analyzed the published PR](https://sonarcloud.io/dashboard?id=Lokendra-Singh-Rajput_NightFix&pullRequest=21) separately.

For comparison, the later [Scout #17](https://github.com/Lokendra-Singh-Rajput/NightFix/issues/17) preview used a different pagination implementation from [PR #18](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/18/files). The dashboard records `exact: false` for that case.

## 2. Check the six-hour watch

Open **Night runs** and compare the [overnight report](OVERNIGHT.md) with the [timestamped export](../runs/public/e4fb1274-31be-4154-a029-7190a635b96e.json).

- December 20–21, 2026, 21:34–03:44 IST. The longest continuous segment was 22,200,000 ms, or 6 h 10 min. The scheduler recorded zero gaps and zero restarts.
- Count 37 observations and five locally verified outcomes. Each outcome records five verified receipts and a patch digest.
- Local work totaled 22 min 18.4 s. After five repairs, Omega continued monitoring GitHub and SonarQube. The issue previews above occurred separately.

The export summarizes NightFix's own records. It excludes credentials, raw worker transcripts and private patches.

## 3. Inspect recovery after SIGKILL

Open **Recovery** or search the [December 18 timeline](../runs/public/8ee65954-a44a-4817-9605-960d7e922c1a.json) for sequences 24 and 25. The driver killed its dedicated child after the failing test was saved. Omega resumed at the fix stage 1.414 seconds later, with four stages already complete. Compare the red and green test hashes and count the single test-generation dispatch.

This was a separate fixture drill. To repeat it on a POSIX host with a signed-in Tirion CLI, run `npm run demo:recovery`. It uses model allowance. The dashboard and offline tests need no live worker.

## Integration checkpoint

[Dashboard PR #23](https://github.com/Lokendra-Singh-Rajput/NightFix/pull/23) merged as [41649f5](https://github.com/Lokendra-Singh-Rajput/NightFix/commit/41649f58d2b9b1f9ddfa2bd316cb2be3af9f5349). The identical source tree passed 195 tests, TypeScript and the Vite build. The SonarQube main analysis for that revision passed on December 21. The linked main dashboard tracks later revisions too.

## Three-minute recording guide

Use real recordings only. Mark time compression and separate executions on screen. Keep credentials and private receipts out of frame.

| Time | Show | Narration |
| --- | --- | --- |
| 0:00–0:20 | Morning brief, issue #20 | “A passing pull request was being rejected. NightFix traced that to the wrong comparison between the base and target branches. Here is the failing case and the change a maintainer can review.” |
| 0:20–0:50 | Authentic Tirion development session and Git diff | “I used Tirion to build the repair workflow. Omega coordinates the handoffs. Scout pins the issue. Detective examines the behavior. Reproducer writes a regression test before Surgeon changes the code.” |
| 0:50–1:20 | Red assertion, green rerun and PR #21 | “Guardian runs the same test after the edit. For this example the candidate matches the published two-file diff byte for byte. The Sonar verdict belongs to that published revision.” |
| 1:20–1:55 | Night runs timeline and sanitized export | “During a separate six-hour-ten-minute watch, Omega recorded 37 observations and five local repairs. Repairs finished in the first 45 minutes. The rest of the shift monitored GitHub and SonarQube.” |
| 1:55–2:35 | Actual interrupted run and restart | “Here the worker stops after saving the failing test. On restart the workflow uses the saved checkpoint. Compare the test hashes and the single generation event. The next task is the fix.” |
| 2:35–2:55 | Current main quality gate and review controls | “The maintainer checks the evidence and decides whether to merge. The dashboard separates historical verdicts from local candidates.” |

Before submission, confirm registration, public repository, matching main gate, the original watch log, real recorded recovery and Tirion development footage, video under three minutes and both tools’ feedback form. Check the [official deadline](https://www.wemakedevs.org/hackathons/nightshift) of December 23, 2026 at 11:59 PM IST. Leave recording and submission to the owner. The local preview was implemented with Codex and tested with offline answers. It is separate from the original Tirion evidence.
