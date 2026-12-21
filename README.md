# NightFix · NightCoders

NightFix uses Omega to coordinate five agents that investigate bugs, generate regression tests with Tirion and verify isolated repairs. Start a watch explicitly to monitor GitHub and SonarQube unattended.

[Read the overnight report](docs/OVERNIGHT.md) · [Inspect the sanitized log](runs/public/e4fb1274-31be-4154-a029-7190a635b96e.json)

The December 20–21 watch recorded 6 hours 10 minutes of continuous monitoring, 37 observations and five locally verified repairs.

## Phase 1: Omega supervises Tirion

Use Node 25.5.0 (`.nvmrc`), `npm ci`, and a signed-in Tirion CLI. Tested with Omega SDK/Core 1.5.0 and Tirion 0.5.0.983+a793bae22837. The worker uses `~/.local/bin/tirion` if present, otherwise `tirion` on PATH. It needs access to its normal runtime storage and model provider from a temporary workspace. A sign-in scoped only to the NightFix checkout may not apply there. Do not copy tokens into the demo.

```sh
npm run demo:omega-tirion -- --probe-only  # optional: one live challenge, no fixture
npm run demo:omega-tirion                 # includes its own challenge, test and fix
npm run check                             # offline verifier tests, typecheck and build
```

The first two commands use real model requests and can consume existing provider quota. They do not use an Omega model key. A nonzero exit means the requested run failed; inspect its last event before retrying.

### What constitutes a pass

- `scripts/omega-tirion/demo.ts` starts an SDK `defineHarness` agent process. Following [Omega Cookbook Recipe 52](https://docs.futureagi.com/docs/omega/cookbook/52-supervise-cli-subagents/), `worker.ts` uses Core's `SubagentSupervisor` and `CommandSubagentRunner` for a real CLI rather than a stand-in. Tasks go over stdin to `tirion --prompt -`. The lead controls ordering, cancellation and verification; Tirion supplies the model and edits.
- A no-tools challenge requires a completed structured result with model activity and an exact random reply. Only then does `workflow.ts` seed a temporary `days.ts` with an inclusive-range bug inside the Omega workspace. A test-only Tirion session must leave the original unchanged. Node must report exactly one failed assertion (expected 1, actual 0). A second editing session can change only the implementation. The byte-identical test must then pass, along with three independent range checks. The harness removes the workspace at teardown.
- Worker calls use explicit arguments, ephemeral sessions, workspace access, fail-on-ask and no subagents. Only file read/edit tools are offered for editing. The local Omega sandbox limits the environment, working directory, output and time; it is not an OS isolation boundary. Tirion has 60 seconds for the probe and 150 per edit, with 10 seconds of additional supervisor headroom. Only a classified connection loss (exit 75) with unchanged files permits one retry per call. Authentication failures stop the run.
- `fixture.ts` deliberately accepts only a small arithmetic function and a single constrained test. It rejects extra files, links and unexpected code before running or exporting changes. Node runs with read access to the fixture, no shell interpolation, a 10-second timeout and bounded output. This verifier is not intended for arbitrary repositories.

### Local evidence and observed results

The original Phase 1 runs contain private `state.json`, `events.jsonl` and, for the completed demo, `test.diff` and `fix.diff`. They predate native checkpoints and persistent fixtures: they can be listed and inspected locally but are never migrated, resumed or exported. New executions use the Phase 2 format below.

Live demo `fce3a1b9-1609-43d0-9182-5e92eaea859b` passed on 2026-12-17 at 18:16:48 UTC in 24.857 s, with 24 events and zero retries. Tirion wrote `assert.equal(inclusiveDays(3, 3), 1)` and changed `end - start` to `end - start + 1`. Node returned 1 before the fix and 0 after. The test SHA-256 matched across both runs. `npm run check` passed all five tests, TypeScript and Vite. An earlier probe was blocked by the parent sandbox's runtime write restrictions; a separately approved invocation succeeded. No dashboard, merge step or SonarQube gate is part of this demo.

## Phase 2: durable execution and pull-the-plug drill

Use the Phase 1 prerequisites above, a persistent local filesystem and a POSIX host with `SIGKILL`. Run from the repository root. Only the live commands use Tirion. No command starts an overnight shift or publishes to GitHub.

| Command | Purpose |
| --- | --- |
| `npm run demo:omega-tirion` | Start a fresh six-stage run with a new UUID. |
| `npm run demo:omega-tirion -- --probe-only` | Test real model connectivity without editing a fixture. |
| `npm run runs:list` | List private local runs, including Phase 1. `running` means no terminal record, not necessarily a live process. |
| `npm run runs:inspect -- <UUID>` | Print a validated summary without dumping private checkpoints. |
| `npm run runs:resume -- <UUID>` | Continue an interrupted Phase 2 run in a new process. Supply the original NightFix UUID, not an Omega attempt ID. |
| `npm run runs:export -- <UUID>` | Explicitly write the selected terminal Phase 2 summary to `runs/public/<UUID>.json`. |
| `npm run demo:recovery` | Start a new live run, kill only the dedicated child after red, restart and check the proof. |
| `npm run check` | Run offline tests, type checking and the production build. |

Replace `<UUID>` with the printed ID, without angle brackets. A fresh checkout has no private checkpoints: a published summary is evidence, not a runnable backup.

### How recovery works

1. `demo.ts` opens a private SDK harness under `runs/<UUID>/omega/`. Its default root lock excludes concurrent writers and can reclaim a dead local owner. Never force takeover or remove a live lock. Each invocation starts a new lead agent; the logical run ID stays stable.
2. Following [Omega Recipe 39](https://docs.futureagi.com/docs/omega/cookbook/39-crash-safe-workflow/), `runner.ts` uses Core 1.5.0 `defineWorkflow`, `toolStep` and `AgentWorkflowRunner`. Each stage is a separate sequential step: **connectivity → fixture → generate-test → red → fix → green**. The runner awaits `onCheckpoint` with `durability: 'sync'` before advancing. Its input and final nodes are bookkeeping, not extra coding tasks.
3. The versioned `state.json` holds the last safe native checkpoint (including graph fingerprint and next nodes), NightFix UUID, Omega attempt ID, completed/pending stages, results, counters, UTC times and ordered events. A SHA-256 checksum covers the serialized state excluding the checksum itself. Writes flush a new file, rename it atomically and sync the directory. `events.jsonl` is a derived view; if interrupted between writes, the state is authoritative. Total duration is wall time including downtime. `gapMs` measures time since the observed kill or last saved event, not model latency. A resume is not a worker retry.
4. The authoritative fixture lives outside disposable worker directories. Only validated versions (`original.ts`, `days.test.ts`, `fixed.ts`) and corresponding diffs are saved as stages succeed. Each operation restores its inputs to a fresh isolated workspace. Recovery checks stage order, native outputs, journal identity, file hashes and diff contents. Omega rejects graph changes. `runner.resume()` continues from the original checkpoint, recording a new Omega workflow ID. No completed worker is dispatched again.
5. `FileOmegaDurableTaskJournalStore` records tool claims and results in `tools.jsonl`. A verified receipt saved before the next checkpoint can supply the result without executing the worker again. An unverified claim or unresolved external dispatch blocks recovery: it is unsafe to assume a model request or edit never happened. This is not a general exactly-once guarantee for third-party services.

### Drill and recorded proof

`recovery.ts` forks a dedicated child. It waits on IPC until the red assertion is verified, the checkpoint is durable and the next node is `fix`. No worker is active at the barrier. The parent validates the saved state, sends **SIGKILL to that child handle only**, checks the actual exit signal, saves `before.json` and `interruption.json`, and forks a new process with the same UUID. It checks the original event prefix, unchanged receipts, distinct Omega attempts, six stage starts in order and the identical test hash before declaring success. There is no catchable shutdown hook in the killed child.

[Recorded public proof](runs/public/8ee65954-a44a-4817-9605-960d7e922c1a.json) — 2026-12-18 UTC, Node 25.5.0. Started 13:08:50.530, killed 13:09:04.748 after four completed stages, resumed 13:09:06.162 at `fix`, finished 13:09:16.753. One recovery, 1,414 ms observed gap, zero worker retries, 26,223 ms total. Three Tirion dispatches: challenge, test, fix. The unchanged same-day test failed with expected 1 / actual 0 (exit 1), then passed (exit 0), as did three independent checks. `npm run check` passed 13 tests, TypeScript and Vite. This short drill is separate from the [six-hour requirement](https://www.wemakedevs.org/hackathons/nightshift/rules).

### Evidence boundary and limitations

Keep the whole private run directory on the same trusted host. `runs/` is denied by the Vite development file server. Git ignores private state, fixture versions, journals, traces and temporary files. Only UUID-shaped JSON filenames directly under `runs/public/` are eligible for tracking. Review each export before sharing; the filename rule alone cannot validate manually added contents. The exporter constructs a new allowlisted object of validated IDs, timestamps, counters, test outcomes, hashes and selected events. Event sequence numbers retain their private positions and may have gaps. No private checkpoint, path, free-form error, prompt, transcript, credential or environment value is copied.

Inspect on failure. If a writer is still active, wait for it. For a broken checksum, incompatible graph, changed file or uncertain side effect, keep the original evidence and investigate rather than deleting records or retrying blindly. A failed or passed run is terminal. An abrupt kill can leave disposable workspaces or staging files behind; recovery never trusts them. Checksums detect accidental corruption, not malicious rewriting by someone with access to all local files. This design targets a small, single-host demo, not distributed failover or a sandbox for arbitrary code.

## Phase 3A: local, read-only GitHub Scout

From the checkout with Node 25.5.0 and the locked dependencies installed:

```sh
npm run scout                     # open items only
npm run scout -- --include-closed # validate filtering against all states
npm run check                     # offline fixtures, TypeScript and Vite; no live Scout
```

Scout needs no token, sign-in, model, service or `.env` setup. A real Omega SDK 1.5.0 `defineHarness` starts one `defineAgentProcess`. Inside its `main`, anonymous Octokit makes only `GET /repos/Lokendra-Singh-Rajput/NightFix/issues` on `api.github.com`. No repository override, redirects, retries, writes, comments or issue creation. This is a single scan, not a scheduler, six-hour run or fix attempt. It never runs fetched code or sends issue text to a shell, model or coding worker. The API bundles bodies with the list; Scout ignores them and makes no detail requests.

- Requests use `state=open` or, for validation only, `state=all`, oldest creation first, explicit pages 1–5, 100 items per page and a 10-second timeout per request. A full page or a `rel="next"` hint advances the **page number**, never a supplied URL. `partial: true` means the cap was reached with possible additional results (even an exactly full last page). There is no snapshot guarantee if GitHub changes during pagination.
- `fetched` counts rows, `duplicates` counts repeated repository/number pairs. The other item counts are unique. A `pull_request` marker always excludes the item, even if closed; `closedIssues` counts non-PR closed issues. For conflicting duplicates, PR wins over closed, closed over open; otherwise keep the first observation. Closed items are never candidates in either mode.
- The JSON result lists open issues by numeric priority, then ascending issue number. Exact label names are trimmed and case-insensitive: **1** `bug`, **2** `enhancement`, **3** neither. First matching rule wins. Reasons are fixed text, URLs are built from the fixed repository and number. Titles are untrusted display data, not instructions: terminal escapes, controls and line breaks are stripped or replaced, whitespace collapsed and length limited to 160 Unicode code points.
- An empty list is success. Access, rate-limit, timeout, network and malformed-response failures exit nonzero with a safe diagnostic and no candidate list. Counts on failure cover only validated pages. Anonymous GitHub limits apply; a capped validation scan may not reach every open issue.
- Each completed scan writes a private `.data/scout/<UUID>.json` summary (run ID, UTC times, repository, scope, bounds, counts, status and partial flag or safe failure message). No titles, issue bodies, raw responses, credentials or candidate lists are saved. `.data/` is Git-ignored and denied by Vite. The harness is in memory, separate from `runs/` and the recovery proof.

**Tool attribution:** Tirion is the primary coding tool for Phase 3A. ChatGPT/Codex assisted with planning, initial setup, checks and Git operations. Omega runs the Scout process; Octokit reads GitHub. Neither Tirion nor ChatGPT/Codex is invoked by Scout.

## Phase 3B: read-only Detective (local demo only)

Run `npm run detective -- --local-demo` from the checkout. The only input is the owner's existing, ignored `.data/detective/issue.json`: one regular UTF-8 JSON file up to 16 KiB (no symlinks or hard links), with a positive issue number, state, title (at most 160 code points) and Scout-compatible labels. No input is bundled. Missing or invalid input exits nonzero; the command never falls back to a live scan.

An in-memory Omega SDK agent runs Scout's filtering and ranking with a local response instead of network access. Only an open, non-PR bug is eligible. The body is ignored. The title is data for exact, case-sensitive identifier matching, not instructions. There are no model, CLI worker or GitHub requests. `local:demo` identifies the single local slot, not a GitHub issue. The JSON report and its check counts are **local demo results only**, not GitHub evidence. Only the run and local IDs, mode, status/reason and counts go to a private `.data/detective/<UUID>.json`. No Scout summary or recovery run is created.

Detective inspects the trusted `days.ts` fixture in memory using the TypeScript AST. It supports one exported two-number function returning simple integer addition/subtraction. It compares static arithmetic with independent enumeration of equal, adjacent and wider inclusive ranges. Source locations and observed values are separate from the likely cause and proposed regression case. Detective reports no diagnosis if the match is missing or ambiguous, the syntax is unsupported, the checks pass or the failure pattern differs. These probes are not a general proof or runtime reproduction. Detective does not execute the source, generate tests or fixes, or modify the fixture. `npm run check` uses synthetic inputs only.

## Phase 3C: Reproducer (local demo only)

From an authenticated terminal with the Phase 1 prerequisites and the private Phase 3B input in place, run:

```sh
npm run reproduce -- --local-demo
```

This is a **live Tirion request** using the existing sign-in and provider quota. No new key is needed. The command calls Detective and its offline Scout ranking locally, not GitHub. Before dispatch it checks for a likely cause on the pinned original `days.ts`, the `inclusiveDays` identity and contract, and an observed counterexample with equal positive single-digit endpoints, expected 1 and predicted actual 0. Missing, unsupported and stale cases stop before model use.

An Omega SDK agent process uses the existing Core supervisor and headless worker for **one test-only dispatch**, without a connectivity probe or retry. The task uses fixed instructions and trusted identifiers plus the validated numbers, never issue fields, paths from input or the investigation report. The temporary workspace starts with only the original sample. Phase 1's file tools, workspace permissions, fail-on-ask behavior and 150-second edit timeout (plus 10 seconds of supervisor headroom) apply.

The supervisor checks the files, imports, single test and exact assertion before copying the validated bytes into a fresh workspace for the independent Node runner. `status: reproduced` means **Node exited 1** with exactly one failed assertion and the predicted expected/actual values; **the orchestrator exits 0**. A different case, extra file, link, source change, skipped test, setup error, unexpected pass or worker failure is not a reproduction and exits nonzero. Execution stops at the verified failure. There is no fix or publication step.

A successful handoff is `.data/reproducer/<UUID>/days.test.ts` and `receipt.json`. The private receipt records the run and Detective IDs, Omega process and worker session IDs, UTC times, source/test SHA-256 hashes, numeric case, test counts and both exit codes. Rejected attempts can leave a failure receipt, not a verified handoff. Detective still writes its own private summary. Keep the input and evidence local: `.data/` is Git-ignored, denied by Vite and separate from `runs/public/` and the recovery commands.

`npm run check` uses synthetic inputs and intercepts the worker command before spawning Tirion. It exercises the real local SDK, supervisor and Node verifier without proving live authentication or model output. Tirion is the primary coding tool for Phase 3C.

## Phase 3D: Surgeon (local demo only)

From the owner's authenticated terminal, supply the **Reproducer run ID** from a successful Phase 3C receipt, not a Detective ID or public proof. Replace `<UUID>` without the angle brackets:

```sh
npm run surgeon -- --local-demo --run-id <UUID>
```

This is a **live Tirion request** using the Phase 1 prerequisites and existing provider quota. There is no latest-run lookup, GitHub request, repository edit or publication. Surgeon reads only the named private Reproducer handoff, not the issue. It checks the compact receipt schema, IDs, timestamps, hashes and exact regression against the pinned in-memory `days.ts` and the proposal derived from it: `inclusiveDays(4, 4)` must return 1, not 0. The receipt must show orchestrator exit 0, test exit 1, one expected assertion failure and no skips. Missing, linked, oversized, unexpected or inconsistent artifacts stop the run before model use.

An in-memory Omega SDK agent runs the restricted Node verifier on a fresh copy to confirm that failure. It then gives the Core `TirionWorker` **one dispatch** in a separate scratch directory, with the validated fixture, fixed instructions and numeric case. No probe or retry. The Phase 3C file-tool restrictions and time limits apply. Only the return expression may change. Surgeon rejects extra files, any test byte change and unsupported arithmetic before executing the repair. In a third workspace the original regression must pass once with zero skips, and three independent inclusive ranges must also pass. A constant answer is not a fix.

`status: fixed` and exit 0 mean the private `.data/surgeon/<new UUID>/` contains `fixed.ts`, `fix.diff` and `receipt.json`. The receipt links the input run and receipt digest, original/fixed source, patch and test hashes, numeric case, red/green counts, timings and Omega/Tirion metadata. The Reproducer evidence stays untouched. Validation, cancellation, authentication, timeout or verification failures exit nonzero; a failed receipt is not a repair. As in earlier phases, hashes check consistency, not provenance against a writer who can replace local evidence. Keep `.data/` private.

Tirion is the primary coding tool for Phase 3D. `npm run check` uses synthetic inputs, the real local Omega and Node verification paths, and an intercepted worker command. It makes no API or model calls and does not establish live authentication.

## Phase 3E: read-only Guardian

Guardian has **two separate checks**. Neither edits a repository, opens an issue, dispatches a coding worker, requests a model, or has a merge action. Both use a real in-memory Omega SDK agent process. Run from the checkout with Node 25.5.0 and the locked dependencies.

### Offline replay

```sh
npm run guardian -- --local-demo --run-id <Surgeon-UUID>
```

Replace the placeholder with the explicit UUID of a successful Phase 3D run. There is no latest-run fallback. Guardian reads only the selected Surgeon artifacts and the Reproducer receipt and regression they link to, never the issue. It checks regular files and bounds, exact file sets and receipt schemas, IDs, chronology, worker and test results, hashes, the pinned source and numeric case, and a byte-exact regenerated patch. Only the constrained regression and a validated arithmetic return-expression change are eligible for replay. Stored paths are never executed.

The agent copies inspected bytes into two fresh isolated workspaces. The restricted Node runner must independently reproduce one assertion failure (expected 1, actual 0, exit 1) and one pass (exit 0) with the **same test**, no skips. Three original ranges and six additional zero, negative and cross-zero cases must pass. Guardian checks both workspaces and revalidates the saved inputs before reporting. Exit 0 and `local_verified` mean **only this local fixture passed**. Exit 1 means rejection or inability to verify. A new private `.data/guardian/<UUID>/receipt.json` records IDs, times and a typed rejection reason or verified hashes and independent counts. No raw test, source, transcript or host path is saved. Keep `.data/` private. Hashes check consistency on a trusted host, not authorship against a writer able to replace all evidence.

### Published pull request only

```sh
npm run guardian:pr -- --pr <positive-number>
```

This command does not read local evidence. It uses anonymous HTTPS GET only, without redirects or retries, with a 10-second deadline per request and a 1 MiB response bound. It reads the open `Lokendra-Singh-Rajput/NightFix` PR from `api.github.com`, queries [SonarQube Cloud's project PR list](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiproject_pull_requests/api_project_pull_requests_list) on `sonarcloud.io` scoped to `Lokendra-Singh-Rajput_NightFix`, then reads the GitHub head again. Both head SHAs and source/target branches must agree. The unique Sonar PR key, branch, base and full `commit.sha` must match; conflicting project metadata, partial results and unknown gates cannot pass.

| Exit | Status | Meaning |
| --- | --- | --- |
| 0 | `gate_ok` | `status.qualityGateStatus` is `OK` at the observed published head. |
| 1 | `gate_failed` | An exact current analysis reports `ERROR`. |
| 2 | `pending` / `blocked` | Missing, pending or stale analysis, inconsistent identity, changed head, partial data, malformed result, rate limit, timeout, unavailable service or invalid arguments. |

This is a point-in-time observation, **not** a check of unpublished changes, a merge decision or a guarantee the head will stay fixed. Anonymous API access and the expected response fields must be available. `npm run check` uses synthetic local evidence and injected HTTP responses, not live PR reads. Tirion is the primary coding tool for Phase 3E; Omega orchestrates verification, Node runs the inspected fixture, and the PR command uses native Fetch. No credentials or private data are sent to either service.

## Phase 4A: one resumable local workflow

From the checkout, use the locked dependencies, Node 25 and an authenticated Tirion CLI. The owner supplies the existing private `.data/detective/issue.json` described in Phase 3B. **Starting a new run can spend provider quota.**

```sh
npm run nightfix -- --local-demo
# After an interruption, substitute the printed workflow UUID (not a child ID):
npm run nightfix -- --resume <UUID>
```

The first command prints the workflow ID on stderr and a final JSON report on stdout. The second continues only an interrupted, consistent run. There is no latest-run lookup, automatic retry or force takeover. Do not start another new run to recover an interrupted one: a new UUID authorizes new work.

1. Omega Core 1.5.0 runs five sequential native tools. Scout ranks one offline response, passing only eligibility and a whole-identifier match for the trusted fixture. Detective investigates `inclusiveDays` and hands off the numeric same-day case. Neither the issue text nor its number goes into workflow state, prompts, arguments or reports. Once Scout is checkpointed, recovery does not require the issue.
2. Reproducer and Surgeon each use at most one restricted live Tirion dispatch, without probes or retries. Reproducer must observe the original assertion failure. Surgeon must preserve the test bytes, confirm red, repair only the allowed expression and pass green and three ranges. Worker limits remain 150 seconds in Tirion and 160 seconds in Omega; each restricted Node check has a 10-second limit. The workflow has a seven-minute deadline per invocation. SIGINT/SIGTERM request cancellation, not a pause; the CLI allows up to ten seconds for shutdown.
3. Only Guardian's independent replay of the same test hash (one red assertion, expected 1 vs actual 0, then one pass, no skips) and all nine range checks can yield exit 0 and `local_verified`. **`remoteSonar: unverified` always applies.** There is no GitHub or Sonar read, publication, repository repair, PR or merge in this mode.

### Private evidence and recovery limits

- `.data/orchestration/<UUID>/state.json` is the authoritative checksummed, atomically replaced state. It contains the sanitized UTC timeline, child IDs and receipt hashes, runtime/schema versions, native attempt ID and synchronous checkpoint. `scout.json` is the offline selection receipt; `tools.jsonl` is Omega's native tool journal. `omega/` holds the SDK's exclusive local root lock. The other children retain their normal private Phase 3 receipt locations. `report.json` summarizes the outcome, links and verification; it is not a public export.
- `runner.resume` uses the saved checkpoint and lineage under the same workflow UUID, with a new Omega attempt ID. Admission checks the graph, stage order, journal, receipts, links, exact regression, source and patch hashes. A validated receipt saved just before its checkpoint can supply a result without repeating a worker. Each external dispatch intent is flushed **before** the call. An unmatched claim or intent, missing or inconsistent evidence, version mismatch, competing owner or terminal run blocks resume. Preserve the directory for manual review; do not edit checkpoints, delete locks or retry uncertain side effects. Local hashes check consistency on a trusted host, not authorship or exactly-once delivery by a provider.
- Non-diagnosis, failed verification, cancellation and review are nonzero outcomes. A hard interruption may leave only the last durable state, without a final report. Keep all `.data/` private; this workflow never writes `runs/public/` or modifies Phase 2 proof.
- `node --test tests/orchestration.test.ts` uses temporary synthetic inputs, real Omega and Node, and intercepted Tirion commands. The recovery drill stops **only its dedicated test child** after checking the durable reproduced checkpoint and zero active workers. It resumes the same UUID with the issue removed and verifies no repeated stage or dispatch. It also exercises both receipt/checkpoint gaps, contention, tampering, uncertain dispatch and rejection. These checks do not prove live authentication or remote quality status.

## Phase 4B: GitHub repair

Only `Lokendra-Singh-Rajput/NightFix`, public `main`, Node 25.5.0. No background loop. Start with **read-only validation** (no model calls, GitHub login or GitHub writes):

```sh
export PATH="/opt/homebrew/bin:$PATH"
node -v
npm run repair
npm run repair -- scan --issue 15    # substitute a positive decimal issue number
```

Without a number Scout ranks the open queue (up to five pages of 100; duplicates and partial scans block). An empty or ineligible selection returns `idle`. Service or source failures are not empty queues. No automatic fetch: the current public main tree must already exist in the local Git object store. Use a trusted checkout with matching installed dependencies. A disposable Git repository uses those objects as read-only alternates and links installed `node_modules`; it never stages developer files. Trust main, project tests/build, dependencies, tools and the local host. This is not OS isolation for hostile repositories.

### Supported contract and opt-in

Require an open, owner-authored issue (`author_association: OWNER`, not a PR) with both exact labels `bug` and `nightfix:repair`. The whole body must be canonical JSON like this (256 UTF-8 bytes maximum, surrounding whitespace allowed, no fence, extra keys or prose):

```json
{"function":"diagnose","input":"build 1401","expected":"Tirion did not return a successful model result"}
```

The tracked pure classifier `diagnose` in `scripts/omega-tirion/worker.ts` can mistake longer decimal numbers for provider errors. Only `build 1401`, `build 4010`, `build 1403`, `build 4030`, `build 1429`, or `build 4290` with the exact fallback above are supported. One regex alternative may gain digit boundaries. The module and `tests/omega-tirion.test.ts` are fingerprinted; previously approved boundary edits for other codes can coexist. A changed anchor, existing regression path, satisfied contract or different observed result cannot be certified. Other targets need a reviewed oracle, edit grammar and tests. No commands or links from issues are used. No fallback to `days.ts`.

### Local preview and recovery

```sh
npm run repair -- preview --issue 15  # omit --issue 15 for Scout selection
npm run repair -- resume --run-id <UUID>
```

These commands **can spend provider quota**, but never write to GitHub. Omega runs Scout → Detective → Reproducer → Surgeon → Guardian with synchronous checkpoints, an exclusive lock and hash-linked receipts in `.data/github-repair/<UUID>/`. Resume only an interrupted run, not a terminal `review`. Each editing stage records intent before one restricted Tirion call. Workers see a disposable classifier excerpt, trusted task and (for Surgeon) the exact regression, not credentials, checkout or raw issue. Uncertain dispatch blocks replay. Checksums detect inconsistency, not malicious rewriting by a host owner.

Inspect `report.json`, child receipts, `regression.test.ts`, `diagnose.ts` and `repair.diff` privately. Only `local_verified` yields an approvable SHA-256 `patchHash`. Only the single source edit and one new `tests/diagnose-<code>.test.ts` are admitted. Guardian independently repeats the exact one-assertion failure and green on the same test, checks other boundaries and classifications, runs the project's complete Node test glob with TAP accounting (no skips, todos or cancellations) and `npm run build`, then checks the isolated index and tree. This is not remote verification.

### Recheck after a Guardian failure

If the journal records four completed stages and a failed Guardian attempt, fix the verification environment and run `npm run repair -- recheck --run-id <UUID>`. This validates the original journal, receipts, live issue and base commit before running Guardian again on the saved test and repair. It makes no model calls. The original review report stays intact. A successful `recheck.json` binds the new Guardian receipt to the patch hash for publication. Earlier failures and uncertain worker outcomes remain blocked.

### Explicit publication and remaining live acceptance

Only `publish` enables GitHub writes. After human review and authorization for the **exact** repair, not the orchestration PR:

```sh
npm run repair -- publish --run-id <UUID> --patch-hash <64-lowercase-hex>
npm run repair -- verify --run-id <UUID> --patch-hash <64-lowercase-hex>
```

The trusted publisher alone uses existing `gh` authentication for github.com (no refresh). It reconstructs the staged files and rechecks issue revision, labels and current main. It creates Git objects, a new `nightfix/repair-<UUID>` ref and one draft against `main`; no ref updates, force pushes, merges, closing or settings changes. Repeat the **identical** publish command after interruption: `publication.json` records intent before each POST. Reconcile via matching tree, single-parent commit, ref and all-state PR lookup. Uncertain writes without positive remote evidence stop for manual review; never delete journals or locks. Publication is not transactional with changes to main or labels.

`verify` is a separate anonymous Guardian action. It rechecks approved tree and parent, issue, branch, open draft, run marker, repositories and head. It requires Sonar's exact project/PR/branch/head `OK` and nonempty successful GitHub checks/statuses. Pending, failed, stale or ambiguous evidence is non-success. `remote.json` is a point-in-time report, never a GitHub review or merge. A standalone `guardian:pr` result cannot authorize a repair.

Offline tests (`node --test tests/github-repair.test.ts`, `npm run check`) use temporary Git trees, mocked transports and intercepted Tirion commands. **Live acceptance still required:** validate public selection and owner opt-in; run a quota-approved real preview; inspect the diff and hashes; obtain explicit publication authorization; exercise draft creation and reconciliation; wait for current checks and Sonar and run `verify` for that repair. Offline checks don't prove authentication, quota, permissions or remote quality.

## Phase 4C: supervised diagnostic repair (v2)

Phase 4B commands and its six exact cases keep their original meaning. This is a separate, explicit contract for **false positives in the tracked `diagnose` classifier**. It neither seeds a bug nor changes that function in this checkout. A repair is a separate proposed diff. No general-purpose issue-to-code mode or unattended shift is enabled.

### Owner: one authenticated local preview

Use a trusted, **clean Git checkout containing Phase 4C**, with the locked dependencies installed, Node 25.5.0 and Tirion already signed in for disposable workspaces. Uncommitted workflow edits, a moving HEAD, an unsupported source fingerprint or a previously satisfied example will block the run. From the repository root:

```sh
export PATH="/opt/homebrew/bin:$PATH"
node -v                         # must be v25.5.0
BASE=$(git rev-parse HEAD)
npm run repair -- scan --example 'corporate limit' --base "$BASE"
npm run repair -- preview --example 'corporate limit' --base "$BASE"
```

`scan` validates the pin and observes the failure with Node, without model calls. Only run `preview` if that scan returns `eligible` and you authorize provider quota. This is **one live preview**, up to three separate supervised Tirion dispatches. It needs no issue number, GitHub authentication, new key or GitHub access. Copy the printed UUID, not a latest-run guess:

```sh
ID='<printed UUID>'
D=".data/github-repair/$ID"
cat "$D/report.json" "$D/scout.json" "$D/detective.json" "$D/reproducer.json" "$D/surgeon.json" "$D/guardian.json"
cat "$D/regression.test.ts" "$D/repair.diff"
shasum -a 256 "$D/regression.test.ts" "$D/diagnose.ts" "$D/repair.diff"
```

Compare with `testHash`, `editHash` and `patchHash` in Guardian. A review can lack later artifacts; inspect the last completed stage and `worker-failure.json` if present. `local_verified` is neither a remote check nor approval. A local example has a local origin with no issue number. **Even with its exact hash, `publish` and `verify` reject it before credential lookup or remote access.**

### GitHub v2: explicit issue selection

Same fixed public repository and `main` pin as 4B. Require an open non-PR authored by `OWNER` with both exact `bug` and `nightfix:repair` labels. The entire body is canonical JSON in this key order (at most 256 UTF-8 bytes, surrounding whitespace allowed):

```json
{"version":2,"function":"diagnose","input":"corporate limit","expected":"Tirion did not return a successful model result"}
```

```sh
npm run repair -- scan --issue <positive-decimal-number> --v2
npm run repair -- preview --issue <positive-decimal-number> --v2
```

No implicit v2 queue selection. `expected` must agree with the reviewed oracle; it cannot select the verdict. GitHub preview reads public data only. The base tree must already be available locally. Recheck issue identity, revision, labels, base, tree and blobs before delegation and verification. Only an explicitly approved **GitHub** repair may proceed through the unchanged separate hash-bound `publish` and `verify` commands above. Open draft, exact head, successful GitHub checks and current Sonar `OK` remain mandatory. Nothing here creates an issue, merges a change or grants approval.

### Scope and evidence

- Input: at most 64 ASCII characters, alphanumeric tokens with single space, dot, underscore, hyphen or colon separators. One occurrence only. Numeric `401`, `403` or `429` must touch additional digits. `rate limit` (space, dot, underscore or hyphen) or `quota exceeded` (space) must touch additional letters or digits. Mixed case is preserved. Affixes total at most ten characters; up to four surrounding words come from the fixed diagnostic context vocabulary in `scripts/orchestration/github/diagnostic.ts`. Examples: `job-94031`, `REPORT moderate_limit now`, `rate-limitless`. Paths, arbitrary prose, multi-signal cases and wrong expectations are not supported. Genuine codes, `rate limit`, `rate limits`, `rate limited`, `rate limiting` and already-repaired boundaries are not repair requests.
- The typed `TargetAdapter` owns normalization, source/anchor fingerprints, excerpt, oracle, tasks, edit and regression validators and controls. The initial adapter admits the original module and reviewed guards, including the #10 401 boundary. Adding another target requires reviewed code, pins, controls and tests, not a path or program from an issue.
- Omega checks out the pinned Git tree in isolation. Detective sees only the classifier excerpt, trusted task and validated observation and proposes an alternative and cause ID. Reproducer writes a one-assertion Node regression; the TypeScript AST, imports, literals and tokens must match the permitted shape before execution. Surgeon chooses and writes a single small regex edit. Only fixed-width digit or ASCII alphanumeric guards around the implicated alternative are allowed, with one bounded literal suffix group for rate-limit inflections. No prewritten patch, fallback edit, test rewrite or arbitrary generated program is accepted.
- Guardian repeats exact assertion red and byte-identical green, exercises unseen embeddings, HTTP/provider positives and unaffected classes, runs the full Node suite and build, then checks the two-file Git diff, index, tree and hashes. Trusted project code and installed dependencies are required; this is not OS isolation for untrusted repositories. Worker prompts and CLI transcripts are not evidence. Private receipts record role, attempt, duration, status, verified content hashes and parent links. Keep this directory private; checksums are consistency checks, not signatures.
- New UUIDs use schema 2 and a distinct Omega graph, never an upgrade of 4B state. Use `npm run repair -- resume --run-id <UUID>` only after interruption. A saved intent without a verified outcome blocks redispatch. Only failed Guardian after four verified stages allows `npm run repair -- recheck --run-id <UUID>` without new workers. Preserve the original review and journal. Worker limits are 150 seconds plus ten seconds supervisor overhead per role; v2 preview has a 16-minute workflow deadline and bounded subprocesses. No automatic retry.

**Offline evidence only:** `node --test tests/generalized-repair.test.ts` and `npm run check` use temporary Git repositories, real Omega and Node, mocked HTTP and intercepted Tirion responses. They do not prove live model behavior, authentication, publication or remote gates. **Tool attribution:** Tirion is the primary coding tool. ChatGPT/Codex assisted with planning, review, verification and some fixes.

## On this Mac

Run `npm run setup` from this directory in a network-enabled terminal. This starts Docker Desktop, installs the locked dependencies, adds the Omega CLI and libraries, Fastify, Drizzle and Octokit on first setup, then checks the build. It installs missing GitHub CLI via Homebrew and Tirion via the official installer. Review scripts/setup.sh before running if you have existing custom installations.

Open a fresh terminal if Tirion updated PATH. Use `gh auth login` if needed, run `tirion` for model setup and `npx --no-install omega --help` for Omega configuration. Link your chosen GitHub repository to SonarQube Cloud and set the Sonar values in the ignored .env file. No remote is created by setup. Keep tokens local.

Run `npm run doctor` to see pending items. It returns a nonzero status until all checks pass. Presence of variables does not establish live access.

## Local checks

- `npm run check` runs tests, type checking and the frontend build without credentials.
- `npm run dev` serves the read-only NightFix dashboard at http://127.0.0.1:5173 with a development-only /api/health route. The database is created under .data on first request.
- Node 25.5.0 was used locally. Its built-in SQLite module is experimental.

[Hackathon resources](https://www.wemakedevs.org/hackathons/nightshift/resources)

## Phase 4D: Omega-supervised SonarQube feedback

### Inspect SonarQube feedback on a pull request

Run `npm run feedback -- inspect --pr 11` with the number of an open NightFix pull request. Guardian reads GitHub and SonarQube anonymously inside Omega. It compares the PR head, base and analysis before and after reading up to 500 unresolved findings. Output includes counts and rule IDs. Issue messages stay out of the report.

| Exit | Meaning |
| --- | --- |
| 0 | `gate_ok` for the reported PR head at inspection time |
| 1 | SonarQube returned ERROR. `gate_failed` includes potential candidates. `no_actionable_findings` still means the gate failed. |
| 2 | Pending, stale, blocked, invalid input or a service error. Check the reported reason before retrying. |

Inspection cannot call Tirion, publish changes or grant merge approval. A candidate count only identifies possible matches for the supported rule. A correction needs separate proof of the original repair, draft identity and exact edited span. A PR pass does not establish the quality gate on main.

### Correct a published v2 repair, not a development PR

Use Node 25.5.0, the locked dependencies, the original trusted checkout and private run directory. **PR 11 is an inspection example, not an approval.** Neither a PR number alone nor a local preview is eligible. Use the original GitHub v2 run UUID, its approved `patchHash` and the PR in its `publication.json`. The opt-in issue, revision, `main` base and tree, generated files, commit message and parent, branch ref, draft marker, repository and current SHA must still match. No fetching or checkout of PR code.

```sh
# Set PR, ID and ORIGINAL from that publication. Do not substitute the development PR.
npm run feedback -- correct --pr "$PR" --run-id "$ID" --original-hash "$ORIGINAL"
```

`correct` can spend model quota but cannot upload. An exact-head `ERROR` must have only one or two unresolved `typescript:S6353` findings, each on an exact `[0-9]` token of the newly added paired decimal guard for 401, 403 or 429. This relies on Sonar's PR new-code scope and independently proves introduction by the approved edit. Explicitly old, mixed, ambiguous, unsupported or misplaced findings require review. A pass, pending or stale analysis does not trigger a worker. If the approved guard already uses `\d`, this rule has nothing to fix.

Omega checkpoints Scout (binding and scan), Detective (attribution), Reproducer (original red), Surgeon and Guardian. Immediately before dispatch it rechecks the same analysis. Surgeon makes **one restricted headless Tirion call per attempt** with the isolated classifier excerpt, validated location and trusted rule guidance. It sees no remote prose, tests, checkout or credentials. Only the model's proposed edit is considered; no replacement fallback or shell tools. The v2 grammar requires identical classes on both sides of that alternative. Guardian reruns the byte-identical regression red on the base and green on the candidate, all controls, project tests and build. It reconstructs the parent and candidate Git trees in isolation and requires a one-source-file diff, no test changes. Trust the pinned project, installed tools and host as in 4C.

Review `.data/github-repair/$ID/feedback/1/` (or `2/` after an explicit retry). `local.json` records the decision; only `local_verified` yields a new `patchHash`. Compare `shasum -a 256 correction.diff` in that directory with the hash, review the actual diff, `guardian.json` and the original regression. **Local success is not remote approval.**

```sh
# Only after separately approving this exact correction, set NEW to its SHA-256.
npm run feedback -- update --pr "$PR" --run-id "$ID" --original-hash "$ORIGINAL" --patch-hash "$NEW"
# Read-only remote reconciliation / recheck. Never retries an upload.
npm run feedback -- verify --pr "$PR" --run-id "$ID" --original-hash "$ORIGINAL" --patch-hash "$NEW"
```

Only `update` can use the local GitHub CLI sign-in. It revalidates the journal, evidence, reconstructed diff, draft and failed analysis before journaling a single GitHub GraphQL `createCommitOnBranch` with `expectedHeadOid`, the fixed repair branch and just the reviewed source. It cannot open a PR, force-push, amend, merge or override protections. The compare-and-swap protects the branch tip, not a simultaneous issue or PR metadata change; verification rechecks those separately. If `intent.json` exists, even another `update` only reconciles. On `mutation_uncertain` use `verify`; only an exact commit message, parent, tree, ref and bound draft can resolve the intent. An unchanged or conflicting ref is **not** permission to resend. Preserve all records and investigate.

Omega polls immediately and after 5, 10 and 20 seconds (four observations per invocation; 4-minute update/verification deadline). `remote_verified` requires a newer exact-SHA Guardian `OK`, successful nonempty GitHub checks/statuses, a stable repeat observation and revalidated draft. Pending, stale, incomplete, rate-limited or failing results are not verification. Anonymous read limits apply. `report.json` is the latest remote view; `remote-<hash>.json` preserves each transition. Before/after evidence includes SHA, gate, analysis time, counts, rule IDs and hashes when available; `mode` distinguishes `live` from `simulated`. Only the specified corrected SHA is covered. No polling daemon or automatic second model request.

### Recovery and offline proof

- Use `resume` instead of `correct` with the same arguments only for an interrupted running attempt. The original run lock, private sync checkpoints, linked receipts, timeline and tool journal guard replay. A verified Surgeon receipt can resume into Guardian without redispatch. Unresolved dispatch, corruption, cancellation or expiration stops the run. The correction budget is 16 minutes including downtime; Tirion has 150 seconds plus 10 seconds supervisor headroom. Synchronous project checks have their own subprocess timeouts and may delay cancellation.
- Use `retry` instead of `correct` only for a first `review` with `retryable: true` (confirmed worker completion but invalid files). There are at most two correction attempts per original run, no automatic model retries. A successful shorthand change exhausts this edit grammar; a further gate failure needs review, not a reversal. Checksums detect inconsistency, not deliberate rewriting by a trusted host owner. Keep all evidence private.
- `npm run check` exercises `tests/feedback.test.ts` and `tests/generalized-repair.test.ts` with synthetic Git data, injected HTTP, intercepted Tirion, real Omega and Node. Coverage includes rejected bindings, spans and worker edits, checkpoint recovery, retry limits, explicit digest approval, lost mutation response, duplicate prevention, failed checks and verified corrected head. This is **offline proof only**, not evidence of live authentication, model behavior, GraphQL acceptance or Sonar rule emission.

## Phase 5A — Bounded local repair queue

Guardian allows up to six minutes for the full project test suite in each isolated checkout. It still requires all tests and the build to pass. The shift deadline includes setup and verification, so allow enough time for both the worker and Guardian.

Use Node **25.5.0**, the locked dependencies and a clean, trusted checkout including this implementation. Start with the no-model plan. Commands accept exactly the flag order below. `BASE` is a full lowercase 40-hex HEAD SHA; `ID` is the printed **shift** UUID, not a child ID.

```sh
export PATH="/opt/homebrew/bin:$PATH"
npm run shift                         # usage only
npm run shift -- plan                 # current clean HEAD; no worker, no saved run
BASE=$(git rev-parse HEAD)
npm run shift -- plan --base "$BASE"  # optional explicit pin

# Only when ready to spend model quota. All four flags are mandatory.
npm run shift -- start --local --base "$BASE" --max-jobs 2 --max-minutes 30
# Set ID to the shift UUID before using these commands.
npm run shift -- status --run-id "$ID"
npm run shift -- report --run-id "$ID"
npm run shift -- resume --run-id "$ID"  # interrupted/paused shifts only; may spend quota
```

- `--max-jobs` is 1–5 and `--max-minutes` is 1–420, both decimal integers. The fixed v2 witnesses in order are `build 1401`, `release 4032`, `job 14290`, `corporate limit`, `quota exceededx`. Plan checks local eligibility using disposable checkouts. Already corrected rules and previously attempted base/rule pairs in this private store are excluded. An outstanding shift must be resolved first. An empty start is blocked. The scheduler stops when drained; these are ceilings, **not** a target runtime or an overnight result.
- One Omega SDK scheduler process owns the shared `shifts/omega` lock. Each selected rule gets its own v2 preview on the **same unchanged base**: Scout → Detective → Reproducer → Surgeon → Guardian. Standalone shifts make up to three restricted Tirion calls per job, with no model retry. Only the owning watch can reserve a quota retry (below). Patches are independent, not combined or applied. No GitHub transport, publication, PR, merge, remote verification or public export. `actual` denotes the normal worker path, not proof of a completed call. `simulated` is reserved for offline tests and cannot be resumed by the CLI.
- `.data/shifts/<ID>/state.json` holds the private atomic checksummed event log. Inspect individual diffs and native evidence under `github-repair/<child UUID>/` **inside that shift**, separate from ordinary repair runs. Keep the entire directory private and intact. Status and report read the validated parent snapshot without taking a lock; report includes the timeline. Neither re-runs verification. Timestamps are Unix milliseconds. `elapsedMs` includes downtime; `activeMs` counts observed job intervals through the last saved event, not provider time or unobserved time after a crash. `running` is the last saved state, not a process liveness check. Only `local_verified` has a verified patch hash; pending, in-progress, rejected and review jobs are not successes. Remote Sonar remains unverified.
- SIGINT/SIGTERM requests cancellation. A safe pause or interrupted writer can resume with the same ID and deadline, including downtime. The local Guardian suite and build are cancellable; synchronous Git and individual diagnostic probes can still delay shutdown. Expiration prevents new jobs. On recovery the parent checks native checkpoints, journal and linked artifacts, reconstructing completed diffs instead of trusting a report. A validated Guardian rejection is isolated; ambiguous dispatch, missing child identity or invalid recovery evidence stops for manual review. Never remove a live lock or edit state to force a retry. Corruption or a dirty/stale checkout can block admission. Local hashes detect inconsistency, not deliberate rewriting or loss of the store.
- Offline checks: `node --test tests/shift.test.ts` and `npm run check`. The integration uses real Omega, temporary synthetic Git repositories, isolated private storage, intercepted workers and a small Guardian fixture that cannot recursively launch this suite. It does not establish model availability, remote quality or sustained operation.

## Phase 5B — Night watch

One Omega SDK scheduler watches `Lokendra-Singh-Rajput/NightFix` and its SonarQube PR gates. **Remote triage is read-only. Local repair proposals use only the five Phase 5A witnesses above.** A proposal is not a fix for an observed issue or proof of a remote gate. Nothing publishes, comments, corrects a PR, merges, exports automatically or changes the dashboard.

Use Node **25.5.0**, installed locked dependencies and a clean, trusted checkout containing this implementation. Commands take exactly the flags shown. Start and resume are foreground operations; keep the machine awake. No arguments prints help. `plan` checks the current clean HEAD and local eligibility/claims only; it creates no watch and makes no network or model calls.

```sh
export PATH="/opt/homebrew/bin:$PATH"
npm run watch:night
npm run watch:night -- plan
BASE=$(git rev-parse HEAD)
npm run watch:night -- plan --base "$BASE"

# Later, choose a live start explicitly. Short trial: public GETs, zero models.
npm run watch:night -- start --base "$BASE" --minutes 12 --max-repairs 0
# Separate 370-minute example for later; permits up to 5 local jobs (15 Tirion calls).
npm run watch:night -- start --base "$BASE" --minutes 370 --max-repairs 5

# Set ID to the printed watch UUID, not a shift or preview ID.
npm run watch:night -- status --run-id "$ID"
npm run watch:night -- report --run-id "$ID"
npm run watch:night -- resume --run-id "$ID"  # interrupted/paused only; original caps apply
npm run watch:night -- export --run-id "$ID"  # optional, only after completion
```

- Start requires a lowercase 40-hex HEAD pin, **1–420** whole minutes and **0–5** repairs. Zero bypasses the local queue entirely. No repository, clock, worker, simulation or credential options. Start/resume use an exclusive shared `night-watch/omega` lock. A pending watch must be resumed by its original UUID. SIGINT/SIGTERM request cancellation, with a ten-second CLI shutdown guard. Never remove a live lock.
- Poll immediately, then at least **10 minutes** between poll starts. Persist the reservation before reading; a missed slot is never replayed. A long job may delay the next observation. Monitoring continues after drain, cap or a local block. Only anonymous GETs, no redirects or retries; 10 seconds per request, 90 seconds per observation, 1 MiB decoded per response. Scout and open PR discovery each allow two pages of 100. A full last page, duplicates, incomplete or malformed data cannot establish an empty queue. One Phase 4D `inspect` per cycle at most: two GitHub head reads, two SonarQube analyses and up to five finding pages (500 findings). At most **6 GitHub and 7 SonarQube GETs per cycle**, nominally 36 GitHub reads/hour against the shared anonymous 60/hour limit. HTTP 403/429 or exhausted remaining quota backs off for at least an hour, longer for reset/Retry-After hints up to the run budget. Other outages wait for the next cycle.
- Scout excludes PRs and ranks bugs, enhancements, then other issues by number. The timeline records new/updated issues, priority or draft coverage changes and departures, not repeated triage of unchanged items. Coverage is a hint from the exact NightFix repair marker and same-repository draft branch. No remote prose enters a model or command. Changed heads get priority with alternate turns reserved for least-recently tried PRs. Only complete, stable Phase 4D evidence matching the discovered SHA can report `OK` or `ERROR`; an explicit current `OK` may have zero findings. Missing analysis, stale heads and partial scans are not passes. A gate says nothing about other checks, future commits or local patches.
- With **at least 17 minutes left**, each observation can admit one `runShift` job (`maxJobs: 1`, 16-minute child limit). Under the shift lock the planned rule must still match. Prior Phase 5A claims are skipped. Intent consumes a slot even on failure. A known Guardian rejection can yield to the next rule; no second admission of a base/rule pair. Local work uses only the existing Omega/Tirion preview and Guardian path. An unresolved intent, invalid proof or ambiguous dispatch stops repairs for review, not monitoring. Inspect the referenced shift and preview privately. After interruption, terminal child evidence is reconciled before any resume; only the same bound, validated running/paused shift can continue. Keep both private stores intact. An unresolved claim can block future starts with repairs on that base.

- During local v2 verification, Guardian waits asynchronously for the isolated Node suite (six-minute limit) and `npm run build` (two-minute limit), in order. These are supervised child commands, not additional model calls. Cancellation requests termination of the active command, escalating after two seconds if needed. A failed command, missing or incomplete TAP evidence, cancellation or expiry cannot authorize a new patch. The parent still checks the pin before and after verification and owns the diff, receipts and checkpoints. Git operations, individual red/green checks and filesystem writes remain synchronous and can delay callbacks or shutdown.

### Model quota recovery (watch only)

A watch can defer **one pending role** (Detective, Reproducer or Surgeon) on a proven pre-edit quota refusal. This is not a general retry switch. There is no new command, provider lookup, account change, purchase or budget increase. Standalone shifts, ordinary repair previews, feedback and older evidence retain their existing rules. The fingerprinted `scripts/omega-tirion/worker.ts` and its test anchor are unchanged.

**What counts.** The observer reads only that worker's in-memory Omega supervisor result. Tirion 0.5.0.983's bundled *Headless internals*, *CLI exit codes* and *Provider troubleshooting* describe aggregate fields and refusal wording, not a guaranteed structured reset field. NightFix requires one failed, non-cancelled, non-timeout session, process exit 1 and a complete `--format result-json` aggregate (schema 1, `provider: openai_codex`, `exit_code: 1`, `exit_classification: failure`, `outcome.status: failed`, no conflicting reason). `model_steps` must be explicitly zero, `tools` a nonempty object of zero counters, and any permission counters zero. No answer, tool successes, unfinished work, command outcomes or other conflicting effects are accepted. The isolated directory must still contain only the original regular files, unchanged in bytes and file identity/metadata. Nothing in GitHub, Sonar, the checkout, tests, stderr, `diagnose()` or a 429 authorizes a retry.

The only accepted `error` is the **whole** ASCII message `ChatGPT quota exhausted; resets in 1h 2m 3s` or `ChatGPT quota exhausted; resets at 2026-01-01T01:02:03Z` (examples, not captured responses). `ChatGPT ` and a final period are optional; words and units are case-insensitive. Use ordered integer `h`, `m`, `s` units, with optional single spaces and omitted components, e.g. `35m` or `1h2m`; no fractional or unitless waits. Absolute time must be a valid UTC ISO timestamp with seconds, optionally three fractional digits. Relative waits start at receipt. Require a positive wait of at most 24 hours; never clamp or guess. The parser limits the aggregate to 32 KiB and the verdict to 160 characters, and rejects non-round-tripping JSON, including duplicate keys. **Other real CLI shapes can go to review**, including a nonzero count for a failed request, missing counters, decorated error messages, combined local-time hints or an unknown provider. Hard account, credit, billing, authentication, budget, permission, transport, cancellation, ambiguous and partial-edit failures do not qualify. Only fixed reasons such as `provider_failure`, `no_reset`, `unsafe_effects` or `unconfirmed` are recorded, never the raw diagnostic.

**While waiting.** The shift releases its worker and locks. No other model job is admitted by this watch. The original ten-minute polling cursor, network backoff, actual 30-second timer and absolute watch deadline continue independently; waiting is not reported as local execution. Resume the **watch UUID**, not the shift or preview. A retry requires at least 17 minutes left and gets a separate bounded 16-minute attempt within the original watch, even if the first child has expired. Downtime counts. The logical repair still consumes one slot. Every intent reserves three invocations and a retry reserves one more, including refusals and lost responses. The total never exceeds `3 × --max-repairs`: cap 1 cannot retry, cap 2 can finish one repair with four calls but cannot then admit a second. Zero still bypasses the entire queue. A repeated denial, exhausted capacity, reset outside the window or too little time stops model work for review, **not** monitoring.

**Recovery evidence.** The private shift and watch event logs bind the watch, original pin, claim and deadline to `deferred.json` inside the original preview. The receipt binds the pending dispatch, task/input hashes, prior receipt chain, state, checkpoint and failed native journal. Before retry the scheduler persists a unique intent, then validates the same shift and preview under their Omega locks. `retry/<preview UUID>/` inside that preview contains the linked attempt, copied verified predecessor artifacts, a new task journal and only the remaining work from the original checkpoint. The failed attempt is not rewritten. The normal red/green checks, byte-identical regression, Guardian suite, build and diff reconstruction still apply. An interrupted retry intent may reconcile an already validated terminal result; it cannot dispatch again. Missing or inconsistent evidence is for manual review. Keep both stores intact; checksums are not protection against deliberate rewriting.

`status` and `report` show a private `quota` list with UTC refusal, reset and retry-intent times, outcome and skip reason, plus `unreservedInvocations`. `retry_intent` describes a reservation, not proof that a call ran. Only `recovered` means the repair passed Guardian. `deferred_for_review` can indicate `invocation_cap`, `outside_window` or `insufficient_time`. A second refusal is `quota_repeated`. These records and reasons are not added to public export; simulations remain unexportable.

### Reading the morning report

`status` and `report` use the last validated private snapshot, not a liveness probe or a new verification. `report` prints review guidance to stderr and JSON with the UTC timeline to stdout. Look for newly failing or recovered gates, changed heads, uncovered issue numbers, missing observations and local patch hashes. `active` means observed change, `unchanged` means a nonempty stable queue, `idle` means a complete empty scan without changes and `unavailable` means incomplete evidence. An outage is not a pass. `finished` means the deadline was reached, not that checks passed.

The atomic checksummed event log is `.data/night-watch/<ID>/state.json`; the linked Phase 5A evidence stays in `.data/shifts/<shift ID>/`. Process IDs, intents, receipts and the poll cursor survive restart. Local checksums detect corruption, not deliberate rewriting. The absolute deadline includes downtime. `elapsedMs` spans saved timestamps. `monitoredMs` separates scheduler wait, planning, request attempts (including failures) and local supervision, **not model time or successful work**. One timer targets a heartbeat every 30 seconds, including during local verification. Only actual callback times are recorded; missed ticks are never filled in. Intervals over 65 seconds or wall/monotonic disagreement over one second break continuity and count as gaps, including long synchronous stalls. A backward wall clock stops the watch. Manual resume always begins a new segment. Use `longestContinuousMs`, segment timestamps and actual observation outcomes, never add restarts together or infer six hours from the configured limit. Short interruptions below sampling resolution cannot be ruled out.

`export` creates only `runs/public/<ID>.json` for a finished `actual` watch. It refuses collisions and projects allowlisted facts, including numeric Sonar rule codes, without private records, free text, titles, paths, prompts, code or transcripts. Review before sharing. This file is intentionally not ignored and can dirty the checkout. `simulated` runs cannot be resumed by the CLI or exported.

Offline proof: `node --test tests/watch.test.ts tests/shift.test.ts`, `npm run check`, `git diff --check`. Tests use real Omega, temporary Git and storage fixtures, injected time and anonymous responses, injected children or intercepted workers. A temporary test waits for a real callback in the supervising process. Separate simulated-clock tests cover 370 minutes with five 216-second jobs and verify that a blocked event loop still records a gap. Tests also check rotation, outages, cancellation, recovery, duplicate prevention, privacy and the real ignore policy. They do **not** demonstrate live service availability, live model success or an unattended overnight run.

Quota recovery verification on Node 25.5.0, with `npm_config_offline=true` in a temporary source copy and a `node_modules` symlink: focused watch/shift tests and the extra crash-before-intent case passed; `npm run check` passed all **152 tests** plus TypeScript and Vite. The synthetic 370-minute recovery case had 37 observations, 736 simulated timer callbacks and two minutes of downtime. A 35-minute refusal produced exactly Detective → Reproducer → Surgeon (denied) → Surgeon, followed by normal Guardian verification. The original failed journal and regression stayed byte-identical. These are intercepted CLI fixtures, **not** a live quota sample or evidence that a provider will return a qualifying aggregate.

## Issue-driven repair preview

This manual preview reads one owner-authored, open NightFix GitHub issue labeled `bug`. It works from ordinary issue text. No issue-specific script, diagnostic case ID, file path or fixed answer is required.

1. Run `npm run issue:repair -- plan --issue NUMBER`. This reads GitHub and the local HEAD commit without starting a model. Check the issue, commit and ranked candidates before proceeding.
2. Run `npm run issue:repair -- preview --issue NUMBER --pin HASH` with the returned pin. This sends the issue and selected committed source to the signed-in Tirion provider. Use only reviewed public code and trusted owner-authored issues. Unsaved edits are excluded.
3. Review the returned candidate locally with `git apply --check .data/issue-repair/RUN_ID/candidate.diff` and inspect the diff. This command only checks applicability. Before any publication, review the new test and change, run the full repository checks in a separate checkout and verify SonarQube on the actual PR head.

The pin covers the issue revision, local commit and ranked shortlist. Scout ranks up to five regular TypeScript files from scripts, server and src using filename and term matches. Omega supervises three separate Tirion calls. Detective selects a file, Reproducer writes a test for an exported behavior and Surgeon proposes exact replacements in that file. Guardian requires an assertion failure before dispatching Surgeon, then checks TypeScript and runs the identical test again. The issue and local revision must still match before a review patch is written.

The first version supports one TypeScript source file and a single deterministic node:test regression. It excludes TSX, new imports, dependency changes and unsupported runtime capabilities. Tests use a disposable source copy, a restricted Node subprocess and local dependencies. The Node permission model provides limited isolation. Run only with trusted inputs. A passing candidate proves only the targeted check. No automatic checkout edits, GitHub writes, retries, watch integration or merge occur. Preview runs are independent. Interrupted runs need review before another attempt.

Private stage receipts live in `.data/issue-repair/RUN_ID/receipt.json`. A blocked run may have only a receipt. Synthetic tests and replays are marked simulated and must not count as live worker evidence. The dashboard snapshot continues to describe the original overnight watch.

## Overnight issue previews

Use this mode to prepare local review patches for one to five trusted, owner-authored NightFix bugs. Work from a clean branch. First run `npm run issue:repair -- plan --issue NUMBER` for each bug and review its text, commit and candidate files. Check for existing fixes before starting. Use only pins from that same commit.

```sh
npm run watch:night -- start --base "$(git rev-parse HEAD)" --minutes 60 --issues NUMBER:PIN
npm run watch:night -- report --run-id UUID
```

Replace NUMBER and PIN with the reviewed values. Append more space-separated pairs for a batch. Use 18–420 minutes and allow at least 17 minutes of remaining time per dispatch. This mode replaces the example queue for the duration of the watch. Omit `--issues` and use `--max-repairs 0` instead for monitoring without model calls.

Each ten-minute poll can start one eligible preview. The watch requires complete issue and PR lists, skips absent issues and recognizes NightFix draft markers and leading owner-authored closing references such as “Fixes #20” on same-repository PRs. This heuristic may miss other references. Each attempt reserves three Tirion roles. NightFix rechecks the issue and commit against the pin before sending content. Issue previews make up to two additional GitHub issue reads per attempt.

A review result points to a private `.data/issue-repair/UUID/candidate.diff`. Each candidate starts from the same commit. Review and test patches together before combining them. No automatic application, push or merge occurs. The watch report distinguishes local previews from remote PR gates.

On a blocked or interrupted attempt, including provider refusal, remaining issue dispatches stop and monitoring continues. Resume with `npm run watch:night -- resume --run-id UUID`. An unresolved intent is recorded as interrupted and never reissued. The watch refuses previously attempted pins in the same local watch store. Review the private evidence before any manual recovery. The example queue's quota retry policy does not apply to issue previews.


## Dashboard evidence

Run `npm run dev` and open the printed URL. The morning brief combines the 370-minute watch summary with a separate repair preview for issue #20. Select an agent to inspect its work or open Review patch for the full PR diff. The overview shows only the changed expressions.

- **Repairs** compares the two issue previews, timings and patch identities.
- **Night runs** shows observation intervals, local work and event history.
- **Recovery** shows the separate December 18 fixture interruption and restart.
- **Quality gates** lists the PR revisions observed during the watch.

The export icon downloads sanitized JSON. The pages use recorded snapshots and never start a repair or contact GitHub on load.

The two issue summaries are recorded snapshots. To refresh them in the original worktree with the private receipts available, run `node scripts/orchestration/issue/dashboard.ts`. The exporter checks actual run identity, stage order, test and patch digests, then checks each linked PR analysis against its pinned head. It exports only selected metadata. Exact matching compares the repair and test diff to those files in the published commit. The earlier Scout PR has different changes. The exporter stops if either analysis is unavailable or the head has moved.
