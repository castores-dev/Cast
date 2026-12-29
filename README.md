<p align="center"><img src="docs/brand/castores-logo.svg" width="112" alt=""></p>

<h1 align="center">Castores</h1>

<p align="center">You make the calls, the beavers build.<br>
One AI team that plugs into all your AI subscriptions, maxes them out, and brings you decisions, not diffs.</p>

<p align="center">English · <a href="README.zh-CN.md">中文</a></p>

<p align="center"><img src="docs/images/team.jpg" width="820" alt="The dashboard: a director and three leads"></p>

Castores runs a small software company of AI agents on your own computer. You talk to one of them, the **director**. The director turns what you say into tasks, the **leads** plan and review, and short-lived **workers** write the code. What comes back to you is short: where things stand, and cards with a decision that is ready to be made — the options, what speaks for and against each, and a recommendation.

It uses the command-line programs you already have, [Claude Code](https://code.claude.com) and optionally [Codex](https://developers.openai.com/codex), signed in with your own subscriptions. There is no cloud, no account and nothing to pay for here.

> **Early version.** It has worked on one real project around the clock, on one Mac. Expect rough edges, and read [What the agents can do on your computer](#what-the-agents-can-do-on-your-computer) first.

## Install

You need a Mac or Linux computer, a project in a Git repository with a `main` branch (GitHub, for example), [Node](https://nodejs.org) 24 or newer, [Git](https://git-scm.com), [Docker](https://docker.com) and Claude Code with a paid plan.

```bash
git clone https://github.com/castores-dev/castores.git
```

```bash
cd castores && npm install
```

Check the computer. This also writes a `.env` with a random database password, and tells you what is missing:

```bash
npm run setup
```

Start the database, then Castores itself:

```bash
npm run db:up
```

```bash
npm start
```

Open the address it prints (usually http://127.0.0.1:7788). The page asks for your first project:

1. **Where it is**: an address on GitHub or elsewhere, a folder on this computer, or nothing yet.
2. **Three questions** that you can skip: what the team should do, what must never go wrong, and whether to save quota or be fast.
3. **The team.** Castores looks at the names and sizes of your folders and at how often they change, never at what is in the files, and Claude suggests a small team from that. Use it as it is, or change it right there.

The director then reads the project and writes a first report. It changes nothing until you say what you want. If your project has a `CLAUDE.md` or `AGENTS.md`, the agents keep to it. More projects: the menu with the project's name, at the top left.

The main branch of a project has to be called `main` for now.

The same from a terminal, with a ready-made team (`solo`, `standard` or `layered`): `npm run new-project -- my-app https://github.com/you/my-app.git standard`

## Every day

- **Say what you want** in the ideas box. The director answers, turns it into tasks or asks back.
- **Decide** when a card comes: pick an option, add a word if you like.

<p align="center"><img src="docs/images/decision.jpg" width="720" alt="A decision card with two options and a recommendation"></p>

- **Release**: finished work comes as a card with a review by another vendor's agent, if you have one connected. Approving it moves `main` of your repository to exactly the commit you approved. Only you can do that. If your project deploys from `main`, this is the deployment.
- **Pause** everything with one button. Turns that are running finish first.

**Team** shows who does what. There you can add people, let them go, change who reports to whom, and choose subscription, model and effort for each. Before anything changes you see what will happen. **Settings** has the subscriptions: how much of each the team may use, whether it is on, for reviews only or off, and further accounts at the same vendor.

### From your phone

Install [Tailscale](https://tailscale.com) on the computer and the phone, and put `REMOTE_ACCESS=tailscale` in `.env`. The dashboard is then also served on the computer's Tailscale address, which it prints at the start. **It has no login of its own: everybody in your Tailscale network can open it and approve releases.** Leave this off if you share that network.

Push messages about cards that wait for you: set `NOTIFY` in `.env` to `bark`, `ntfy` or `telegram` (see `.env.example`).

### In the background

`npm run autostart:mac:install` starts Castores whenever you log on to the Mac (`autostart:mac:remove` undoes it). The computer has to stay awake for the team to work.

To update: `git pull`, `npm install`, then "New version · restart" at the bottom of the dashboard.

## What the agents can do on your computer

- Agents run **as you**, held back by a list of allowed commands and not by a sandbox. Being allowed to run your tests means being allowed to run whatever code is in the project. **Use it for projects you trust.**
- They work in their own clone below `workspaces/`, never in your checkout. They cannot push to `main`; the coordinator does that after you approve.
- They are not given `.env` files, and the coordinator keeps its own variables from them. Do not put secrets into the repository or into `projects/*.yaml`.
- What they may run is under `allowed_bash` in `projects/<name>.yaml`, and only there. Which people may look things up online is set for each of them.

Reporting a security problem: [SECURITY.md](SECURITY.md).

## Your subscriptions

- Castores starts the vendors' own programs, unmodified, and you sign in there yourself. It never sees, stores or passes on your sign-in, except that further accounts get a sign-in folder of their own, `~/.castores`.
- A team that works all day uses a lot. New projects stop at 80 % of the 5-hour and the 7-day window, so that something is left for you; the settings page changes that.
- Vendors set their limits with ordinary use by one person in mind. Whether a team that works around the clock still counts as that is for you to judge: read the terms of your plan, and do not connect plans that forbid automated use.

Castores is an independent project. It is not made, endorsed or supported by Anthropic or OpenAI.

## How it works

- **The coordinator** (`npm start`) is one process: all state is in PostgreSQL, the agents reach their tools over MCP at `/mcp` (this computer only), and `/` is the dashboard.
- **Agents are not running while they wait.** When there is news for one, it is woken for a turn and stops again. A session that has grown too long starts over from a handoff note.
- **Work goes down as a package**: the task, what counts as done, context picked by the superior, and the questions that need an answer. Only the result comes back up. That is why the agents of one team can come from different vendors.
- **Code goes up level by level**: each lead has a branch and a worktree of its own, workers get throwaway branches, and nobody's work moves on before it has been reviewed.
- **Shared memory**: an archivist keeps what the team has learned in a small Git repository. Your decisions are kept there word for word, and the core has a fixed budget so that it stays cheap to read.

| Path | What is there |
|---|---|
| `projects/<name>.yaml` | a project: team, rules, limits, allowed commands |
| `src/` | the coordinator |
| `templates/prompts/`, `templates/orgs/` | role instructions, ready-made teams |
| `web/` | the dashboard |
| `workspaces/<name>/` | clones, worktrees, shared memory, logs of every turn |

## Not there yet

- The role instructions and the tools' answers are in Chinese. Agents still write in English when the project says so, but the headings in the shared memory are Chinese.
- Director, leads and archivist run on Claude Code. Codex works for them and reviews releases.
- Work is not yet spread by how much of each subscription is left; the team only stops at the limits you set.
- A release always moves `main`, and only projects whose main branch has that name work. Opening a pull request instead is planned.
- No installer: you need a terminal and Docker.
- Linux is only covered by the automatic tests. Windows has scripts (`npm run autostart:install`) but nobody tests it at the moment.

This is a spare-time project. Issues and pull requests are welcome; an answer may take a while.

## Development

```bash
npm test
```

```bash
npm run typecheck
```

The tests need the database (`npm run db:up`). They use a stand-in for the agents, so they cost nothing, but real Git, PostgreSQL and MCP. Texts of the dashboard are written in Chinese in the code and translated in `web/i18n.js`; a test finds what is missing.

## License

[MIT](LICENSE)
