# NightFix · NightCoders

Local environment for the WeMakeDevs Night Shift project. No agents are running.

## On this Mac

Run `npm run setup` from this directory in a network-enabled terminal. This starts Docker Desktop, installs the locked dependencies, adds the Omega CLI and libraries, Fastify, Drizzle and Octokit on first setup, then checks the build. It installs missing GitHub CLI via Homebrew and Tirion via the official installer. Review scripts/setup.sh before running if you have existing custom installations.

Open a fresh terminal if Tirion updated PATH. Use `gh auth login` if needed, run `tirion` for model setup and `npx --no-install omega --help` for Omega configuration. Link your chosen GitHub repository to SonarQube Cloud and set the Sonar values in the ignored .env file. No remote is created by setup. Keep tokens local.

Run `npm run doctor` to see pending items. It returns a nonzero status until all checks pass. Presence of variables does not establish live access.

## Local checks

- `npm run check` runs tests, type checking and the frontend build without credentials.
- `npm run dev` serves the setup page at http://127.0.0.1:5173 with a development-only /api/health route. The database is created under .data on first request.
- Node 25.5.0 was used locally. Its built-in SQLite module is experimental.

[Hackathon resources](https://www.wemakedevs.org/hackathons/nightshift/resources)
