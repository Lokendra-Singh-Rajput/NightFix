# Local repair preview

Use Node 25.5.0 on macOS or Linux with Git and Python 3. From a clean clone run

~~~sh
npm ci --ignore-scripts
npm run setup
npm run dev
~~~

Use the printed 127.0.0.1 URL. Keep the server on loopback. Production builds expose only historical evidence. The development server adds **Local** and polls the active workspace every 2.5 seconds. Never serve your development checkout publicly.

## Your machine and model allowance

GitHub Pages shows recorded evidence. Clone NightFix on your own computer, run the setup above, and sign in to your own GitHub and Tirion accounts. Only share the public Pages URL or the repository link. Never forward the development server, share credentials or copy another user's home directory.

The dashboard starts in preview mode. To inspect a checkout, run `NIGHTFIX_ROOT=/absolute/checkout npm run dev` and paste its GitHub URL in **Local**. The URL must match the checkout origin and your account needs write access. Discovery reads GitHub metadata without invoking a model.

To allow a shift, verify the active Tirion profile and its billing account, then restart with `NIGHTFIX_ALLOW_MODEL=1 NIGHTFIX_ROOT=/absolute/checkout npm run dev`. Reconnect and approve the account checkbox before starting or resuming. Each job permits at most three requests. The model provider receives the function and examples. NightFix cannot verify who owns a shared account. This dashboard setting does not control standalone CLI commands.

## First repair

1. Run `node --test tests/external.test.ts` to try the offline fixtures first. Real Git repositories and Node assertions exercise failure, repair, patch application and recovery with simulated model answers.
2. Install Tirion using the [organizer guide](https://www.wemakedevs.org/hackathons/nightshift). Start `tirion` and select your own authorized provider. The local runner looks under ~/.local/bin, /opt/homebrew/bin and /usr/local/bin. Verify your allowance before starting. Use `gh auth login` for GitHub mode. No token belongs in the page.
3. Choose a trusted, clean Git checkout you may modify. The preview accepts one named export in a .js, .mjs or .ts file, in the root or src. For example, a file sum.mjs containing only `export function sum(a, b) { return a - b }` is a **fixture**. Both parameters must be single lowercase letters. Only binary arithmetic is eligible.
4. Store this local example in a private JSON file outside the checkout. Replace the path and cases to match your own project.

~~~json
{"file":"sum.mjs","examples":[{"args":[3,2],"expected":5},{"args":[-2,3],"expected":1}]}
~~~

5. Restart Vite from NightFix with **one** of these configurations.

~~~sh
NIGHTFIX_ROOT=/absolute/checkout NIGHTFIX_CASE=/absolute/example.json npm run dev
NIGHTFIX_ROOT=/absolute/checkout NIGHTFIX_REPO=owner/repository npm run dev
~~~

GitHub mode requires a matching origin, write access and the current default branch commit. It inspects up to 50 open bug-labelled issues and sorts accepted cases by number. Each body must be a JSON object like the example. Arbitrary issue prose never becomes a model prompt.

6. For model execution include NIGHTFIX_ALLOW_MODEL=1 as described above. Select **Local**, connect, verify the revision and examples, pick an issue, set 1–60 minutes and start. A job sends only the constrained function and examples to your selected model. Review the diff and download the patch separately. Use `git apply --check /absolute/candidate.patch` in the target repository before review. Check full project compatibility yourself. No external branch, PR or merge is created by this preview.

## What runs

```mermaid
flowchart TD
  A[Trusted checkout and examples] --> B[Validate revision and source grammar]
  B --> C[Omega supervises Tirion diagnosis]
  C --> D[Select a failing case]
  D --> E{Node assertion fails?}
  E -->|No| F[Stop for review]
  E -->|Yes| G[Tirion proposes an operator]
  G --> H{Same test and all examples pass?}
  H -->|Yes| I[Local diff and report]
  H -->|No| F
```

The model selects a case and an operator. NightFix renders the test and patch. Only constrained source runs in a temporary directory. This verifies the given examples, not project-wide correctness. SQLite under .data holds the original issue, stage receipts, deadline and call reservations. A run is limited to one issue and three single-request sessions. Cancel at a checkpoint and reconnect to the same revision to resume within the original deadline. A lost response, mid-dispatch crash or quota refusal requires review and blocks further dispatches. Keep the database intact. Monitor time includes waiting. The downloaded summary excludes source, patch and paths but includes revision, session identifiers and hashes. Treat it as private until reviewed.

There is no confirmed live balance or free reset interface. Simulated tests cover blocking below 10%, notification, reset and verified renewal. The live preview has no automatic renewal. No time estimate authorizes a live watch retry.

| Language | Tested here | Remaining |
| --- | --- | --- |
| TypeScript | Node assertion and patch fixtures, compiler on NightFix | External live repair, Vitest and Jest execution |
| JavaScript | Node Test before and after, patch fixtures | External live repair, Vitest and Jest execution |
| Python | unittest before and after | pytest execution and repair |
| Java | Maven and Gradle command and output fixtures | JUnit execution and repair |
| Go | Build and test plan fixtures | Go toolchain and repair |
| C++ | CMake and CTest plan fixtures | Native execution, GoogleTest and repair |

Language detection is advisory. The separate project verifier is for trusted disposable checkouts only. It does not sandbox build scripts. A plan or a missing tool is never counted as a repair. The existing NightFix-specific CLI retains the stronger full-suite and draft PR workflow.

## Troubleshooting and release

Use `bash scripts/mac-verify.sh` for authenticated project checks and a local server on port 5198. It never starts a model job. If connection fails check for untracked files, missing tools, mismatched origin, stale HEAD or an unsupported function. A zero-case response can mean no matching issues. No private evidence should be copied into src or dist.

Pages target after a verified main deployment is [the morning brief](https://lokendra-singh-rajput.github.io/NightFix/). Require the matching main Sonar analysis, successful workflow and a working URL before sharing it. Verify navigation at phone and desktop widths and confirm Local is absent.
