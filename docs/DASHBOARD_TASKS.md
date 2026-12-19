# NightFix dashboard assignment

**Owner** — dashboard teammate · **Branch** — `feature/dashboard` · **PR target** — `main`

Build a read-only dashboard that answers three questions when a developer opens NightFix in the morning. What did the agents finish? What went wrong? What needs my decision?

## Start here

Use your own clone. These commands work from a terminal with Git, Node 25.5.0, npm and Tirion installed. If you already have a clone, skip cloning, enter it, save your existing work first, then run `git fetch origin` and `git switch feature/dashboard`.

```sh
git clone --branch feature/dashboard https://github.com/Lokendra-Singh-Rajput/NightFix.git nightfix-dashboard
cd nightfix-dashboard
node -v
npm ci --ignore-scripts
npm run dev
```

Open the local URL Vite prints. The current page only checks service health. In a second terminal in the same folder, start `tirion` and paste the prompt below. No GitHub token or teammate's private files are needed to build the UI.

> Read docs/DASHBOARD_TASKS.md and docs/PROJECT_STATUS.md. Check that the current branch is feature/dashboard. Implement milestone 1 first using React, TypeScript, Tailwind and the existing sample snapshot. Preserve the health check. Keep sample data clearly labeled. Stay within the dashboard ownership boundaries. Add tests, run npm run check and git diff --check, then summarize the result. Do not commit, push, merge, create issues, run live agents or change backend files.

Use Tirion for later milestones too. Record a short clip of a real coding session for the demo. Hide account details.

## Ownership and coordination

- **You own** `src/main.tsx`, `src/style.css`, `src/dashboard/`, `index.html`, `tests/dashboard*.test.ts`, dashboard assets and this task file. Keep the existing health indicator available. Build UI components separately from data fetching.
- **Lokendra owns** the backend, agent orchestration, Sonar feedback, scheduler, dashboard endpoint, run evidence and final integration. Leave `scripts/`, `server/`, `vite.config.ts`, dependencies, lockfile, README and existing tests to him. Coordinate any contract changes before editing the shared type definitions.
- Start with [the sample snapshot](../src/dashboard/sample.ts) and [the proposed types](../src/dashboard/contract.ts). The only existing endpoint is `GET /api/health`. The proposed `GET /api/dashboard` is pending. No waiting on the backend is necessary.
- Keep sample mode explicit and persistent on screen, including in downloaded reports. Never relabel a sample as live. If a live request fails, display an unavailable or stale state with the last successful refresh time. Never silently substitute sample data.
- Do not fetch GitHub or Sonar directly, expose tokens, read `.data/` or `runs/`, or offer buttons that publish, merge, approve, resume or execute work. Use a fixed NightFix GitHub URL and validated positive issue/PR numbers for live links only.

## Milestone 1 — Run dashboard

- [ ] Replace the setup screen with a responsive run list and detail view. Default to the latest run needing attention. Show source, last refresh, local service status and an accessible run selector.
- [ ] Show all five stages in order with status, duration and actual Tirion dispatch count. Never infer a model call from the stage name. Show unknown values as unavailable.
- [ ] Present a timestamped timeline with checkpoints, interruptions and resumes. Keep a resumed job under its original run ID. Show passed, failed and skipped tests and distinguish local verification from remote Sonar status.
- [ ] Render the sample accurately. Two runs, one needing investigation and one recovered with 18 passing tests. Neither has remote approval. Switching runs must update every detail panel.

## Milestone 2 — Morning report

- [ ] Summarize a selected shift with start/end times, completed work, failures, recoveries, Tirion usage and decisions awaiting review. Count unique runs across restarts. Explain the next action in plain language.
- [ ] Include a read-only evidence section for test outcomes, explicit Sonar status and links when available. A passing gate alone does not mean a PR was merged.
- [ ] Add copyable Markdown and a print-friendly layout. Label the timezone. Sample exports must say “Sample data — not qualification evidence”.
- [ ] Add a concise demo walkthrough to this file, including the best first screen, a recovery example and one decision a human must make.

## Milestone 3 — Integration and QA

- [ ] Implement a replaceable data loader. Validate live JSON before rendering. Handle loading, empty, invalid, disconnected and stale states. Once the endpoint exists, refresh without overlapping requests, stop polling on unmount and offer manual retry.
- [ ] Test narrow mobile and wide desktop layouts, keyboard navigation, focus, contrast and reduced motion. Pair status colors with text. Ensure long IDs and error labels wrap.
- [ ] Add Node tests for summary counts, missing values, duplicate IDs, interrupted runs and stale data. Use synthetic fixtures. Check that a local success never appears as a remote pass.
- [ ] Compare the UI to a real sanitized run with Lokendra before recording the final demo. Use actual evidence for the submission.

## Share your work

Check off completed items as you go. Review the diff and stage only files you changed. Run from this branch after each milestone.

```sh
git branch --show-current
npm run check
git diff --check
git status --short
git add -p
```

Add new dashboard files explicitly, then review `git diff --cached` before committing. Push to `feature/dashboard` and open one PR into `main` for Lokendra. Include the test result, desktop and mobile screenshots, and which data source each screenshot uses. If you lack write access, ask Lokendra for collaborator access or submit the same branch from a fork. Do not push to main or force-push.
