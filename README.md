<h1 align="center">
  <img src="docs/brand/castores-logo.svg" width="64" alt="" valign="middle" /> Castores
</h1>

<p align="center">
  <a href="https://github.com/castores-dev/castores/actions/workflows/test.yml"><img src="https://github.com/castores-dev/castores/actions/workflows/test.yml/badge.svg" alt="Tests" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/node-24%2B-339933?logo=nodedotjs&logoColor=white" alt="Node 24+" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="Platforms: macOS, Linux" />
</p>

<p align="center">
  <sub>English · <a href="README.zh-CN.md">中文</a></sub>
</p>

<h2 align="center">You make the calls, the beavers build.</h2>

<p align="center">
  Max out your weekly AI quota with a team of coding agents that work together, within one vendor or across several. You handle the decisions, not the details.<br />
  Open source. Runs on your computer. No cloud, no account.
</p>

<h3 align="center"><a href="#install"><ins>Install Castores</ins></a></h3>

<p align="center">
  <img src="docs/images/team.jpg" width="880" alt="Castores dashboard with a director, three leads and an archivist" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Agent Team

A director turns requests into tasks. Leads plan and review. Workers write the code on their own branches. You talk to the director.

[Architecture →](#architecture)

</td>
<td width="50%">
<img src="docs/images/organization.jpg" alt="Team tree with a director, two leads and four group leads" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Decision Cards

Options, pros and cons, effort and a recommendation on one card. Pick an option, write your own answer, or send the card back for more detail.

</td>
<td width="50%">
<img src="docs/images/decision.jpg" alt="Decision card with two options and a recommendation" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Reviewed Releases

Commits, changed files, test results and rollback plan on one card. With Codex connected, a second vendor reviews the code. Approve the card to move `main` to that exact commit.

[Security →](#security)

</td>
<td width="50%">
<img src="docs/images/release.jpg" alt="Release card with test results, commits and a review by Codex" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Multiple Subscriptions

Connect Claude Code and Codex, with several accounts per vendor. Cap usage per 5-hour and 7-day window, or reserve a plan for reviews.

[Subscriptions →](#subscriptions)

</td>
<td width="50%">
<img src="docs/images/subscriptions.jpg" alt="Subscription settings with usage limits" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Project Import

Add a Git URL, a local folder or an empty project. Claude proposes a team based on folder names, sizes and commit history. Edit it before you start.

[Install →](#install)

</td>
<td width="50%">
<img src="docs/images/new-project.jpg" alt="Proposed team for an imported project" />
</td>
</tr>
</table>

**Also included:**

- **Ideas box:** Send requests with text, images or PDFs. The director answers, creates tasks or asks a question.
- **Org editor:** Add, remove and reassign agents, up to four levels deep. Preview the effects before you apply them.
- **Per-agent settings:** Choose subscription, model, effort and web access for each lead.
- **Shared memory:** Project knowledge in a Git repository, curated by an archivist and kept within a token budget.
- **Phone access:** Open the dashboard from your phone over [Tailscale](#remote-access).
- **Push notifications:** Bark, ntfy or Telegram.
- **Usage report:** Turns, cost at API prices and context size per agent over the last 7 days.
- **Pause:** Stop the whole team after the current turns.
- **English and Chinese:** For the dashboard and for the team.

## Supported Agents

| Agent | Director, leads, archivist | Workers | Release review |
|---|:---:|:---:|:---:|
| [Claude Code](https://code.claude.com) (required) | ✓ | ✓ | |
| [Codex](https://developers.openai.com/codex) (optional) | | ✓ | ✓ |

## Install

**Requirements:** macOS or Linux, [Node](https://nodejs.org) 24+, [Git](https://git-scm.com), [Docker](https://docker.com), and Claude Code signed in with a paid plan. The main branch of your project must be named `main`.

```bash
git clone https://github.com/castores-dev/castores.git
cd castores
npm install
npm run setup    # checks requirements, writes .env
npm run db:up    # starts PostgreSQL in Docker
npm start
```

Open the printed address (default: http://127.0.0.1:7788) and add your first project. The director reads the repository and publishes a first report. No code changes until you make a request.

Agents follow the `CLAUDE.md` or `AGENTS.md` in your repository.

### Command line

Create a project with a ready-made team (`solo`, `standard` or `layered`):

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

### Start at login (macOS)

The computer must stay awake for agents to run.

```bash
npm run autostart:mac:install
npm run autostart:mac:remove
```

### Update

```bash
git pull
npm install
```

Then select **New version · restart gracefully** on the dashboard.

### Remote access

Install [Tailscale](https://tailscale.com) on both devices and set `REMOTE_ACCESS=tailscale` in `.env`. The dashboard address is printed at startup.

> [!WARNING]
> The dashboard has no login. Anyone in your Tailscale network can open it and approve releases.

For push notifications, set `NOTIFY` to `bark`, `ntfy` or `telegram`. See [.env.example](.env.example).

## Security

> [!WARNING]
> Agents run under your user account with a command allowlist, without a sandbox. An allowed test command can execute any code in the project. Use Castores only with projects you trust.

- **Isolation:** Agents work in separate clones under `workspaces/`. Your checkout changes only if you connect a local folder and approve a release.
- **Releases:** `git push` is denied for agents. The coordinator pushes `main` after your approval.
- **Secrets:** Reading `.env` files is denied, and the coordinator's own variables are not passed to agents. Keep secrets out of the repository and `projects/*.yaml`.
- **Commands:** The allowlist is `allowed_bash` in `projects/<name>.yaml`.
- **Suggested teams:** The proposal uses file and folder names, sizes and commit counts. File contents are not read.

Report vulnerabilities through [SECURITY.md](SECURITY.md).

## Subscriptions

- Castores runs the official, unmodified CLIs. You sign in with each vendor directly.
- Castores does not read, store or forward credentials. Additional accounts use separate sign-in folders under `~/.castores`.
- New projects stop at 80% of the 5-hour and 7-day limits. Change this in **Settings**.
- Check the terms of your plan before you run agents around the clock. Do not connect plans that prohibit automated use.

Castores is not affiliated with, endorsed by or supported by Anthropic or OpenAI.

## Architecture

- **Coordinator:** A single Node process with its state in PostgreSQL. It serves the dashboard at `/` and agent tools over MCP at `/mcp`, local only.
- **Turns:** Agents start when there is a message for them and exit after the turn. Long sessions restart from a handoff note.
- **Work packages:** Each task goes down with acceptance criteria, selected context and open questions. Only the result comes back. Agents from different vendors can share a team.
- **Branches:** One branch and worktree per lead, temporary branches for workers. Each level reviews before merging upward.
- **Memory:** Decisions are stored verbatim. The archivist reviews submissions and compresses the rest.

| Path | Contents |
|---|---|
| `src/` | Coordinator |
| `web/` | Dashboard |
| `templates/` | Role prompts and ready-made teams |
| `projects/<name>.yaml` | Team, rules, limits and allowed commands of a project |
| `workspaces/<name>/` | Clones, worktrees, shared memory and logs |

## Limitations

Castores 0.1 is an early release, used daily on macOS with one production project.

- Releases push to `main`. Pull requests are planned.
- Codex is limited to workers and release reviews.
- Work is not distributed by remaining quota.
- Role prompts and tool responses are in Chinese. Agents write in the project language.
- Linux is covered by automated tests only. Windows is untested.
- No installer or desktop app.

## Developing

```bash
npm run db:up
npm test
npm run typecheck
```

Tests use a mock agent runtime with real Git, PostgreSQL and MCP. They consume no quota. Dashboard strings are written in Chinese and translated in `web/i18n.js`.

[Issues](https://github.com/castores-dev/castores/issues) and pull requests are welcome.

## License

Castores is free and open source under the [MIT License](LICENSE).
