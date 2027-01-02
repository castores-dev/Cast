# Installing Cast (Castores): instructions for AI agents

For a coding agent (Claude Code, Codex or any other) whose user asked it to install Cast. People can follow it too.

Cast, in full Castores, is a local coordinator for coding agents. The folder and the settings are named `castores`. It runs on the user's computer as one Node process with a PostgreSQL database in Docker, starts the official CLIs under the user's own subscriptions, and serves a dashboard on `127.0.0.1`. Source: https://github.com/castores-dev/Cast (MIT).

Talk to the user in their language. Say in one sentence what each step does. Run the commands yourself and hand over only the steps marked **user**.

Assume that the user has never programmed and knows none of these programs, until they show otherwise:

- Ask for one thing at a time. Say where to click, what will appear and what to do then.
- Explain a term in a few plain words the first time: Docker is a program that runs the database of Cast.
- Do not show them logs or error messages to sort out. Solve it, or say what happened and what they can choose.
- Before a restart of the computer, tell them how to come back: open a terminal, `claude --continue` (or the same for your own program), and say that they want to go on.

## Rules

Ask the user before you:

- install or start anything outside the `castores` folder (Node, Git, Docker, a coding agent);
- connect a project: the first report uses their subscription;
- set up start at login, remote access or push notifications;
- delete anything, above all the Docker volume.

Leave to the user:

- signing in to a vendor, and every key, password or token. Never ask for one in the chat;
- answering decision cards and approving releases. Never call the API for either.

Do not print `.env`: it holds the database password. Read single lines from it, for example `grep '^PORT=' .env`.

Before you install anything, tell the user in plain words and wait for their yes:

- inside a project, the agents of Cast can change code, run any command and go online. By default they are kept to that project. macOS enforces this; on Windows and Linux, commands are mostly held by a rule, and the system does not stop them from opening other files of the user;
- so Cast is for projects they trust, on a computer where that is acceptable;
- it can be tightened to a list of commands, or lifted, at any time on the dashboard under **Settings → Permissions**. Releases wait for their approval unless they change that there.

## 1. Check the computer

macOS, Linux or Windows 10/11. On Windows, run every command here in Git Bash, which comes with Git for Windows (`C:\Program Files\Git\bin\bash.exe`): Claude Code needs it as well. WSL is not needed.

```bash
node --version      # 24 or newer
git --version
docker info         # must succeed: installed and running
```

Cast also needs one coding agent, and it does not matter which: Claude Code, Codex, one from the [list](docs/guide.md#other-clis) (Qwen Code, Kimi Code, CodeBuddy Code, TRAE CLI, GitHub Copilot CLI, Gemini CLI, Grok Build, OpenCode and more) or another CLI that speaks the Agent Client Protocol. You are most likely one of them, and then that is enough. `npm run setup` lists those that it finds. Do not install a further one unless the user asks for it.

| Missing | Fix |
|---|---|
| Node 24+ | https://nodejs.org, or the version manager that is there already (`nvm install 24`, `fnm install 24`, `brew install node`) |
| Git | https://git-scm.com. Windows: Git for Windows, `winget install Git.Git`, then open a new terminal |
| Docker | macOS and Windows: Docker Desktop, https://docker.com. Linux: Docker Engine with the Compose plugin. **User:** open Docker Desktop once and accept its terms; on Windows it may ask for WSL 2 and a restart. It is only used for the database: see [Without Docker](#without-docker) |
| A coding agent | Ask which plan or key the user has. Claude, or GLM, Kimi, DeepSeek and the like: `npm install -g @anthropic-ai/claude-code`. ChatGPT: `npm install -g @openai/codex` |

## 2. Install

Choose a folder with the user, for example their home or code folder. Do not install into another repository.

```bash
git clone https://github.com/castores-dev/Cast.git castores
cd castores
npm install
npm run setup
```

`npm run setup` writes `.env` with a random password and free ports, then checks the requirements. It is safe to repeat. Exit code 0: go on. Exit code 1: fix every line marked `✗`, then run it again.

**User:** if `A coding agent, any one` is marked `✗`, they sign in to one of those listed below it: `claude auth login` or `codex login` in a terminal, then the sign-in in the browser. A plan or key of another vendor, such as GLM, Kimi, DeepSeek or MiniMax: follow [Models of other vendors](docs/guide.md#models-of-other-vendors). You may write the address and the model names into `~/.claude/settings.json`, keeping what is there; the key they enter themselves.

The other tools keep their sign-in for Cast apart and are connected on the dashboard, after step 3 and before step 4: **Settings → Subscriptions → Add an account**. **User:** signs in with the command shown there.

More than one is optional. A second vendor takes on work, too, and reviews what the first one wrote before a release.

## 3. Start

```bash
npm run db:up
mkdir -p logs
```

```bash
nohup node src/supervisor.ts > logs/coordinator.log 2>&1 & echo $! > logs/coordinator.pid
```

The first `db:up` downloads the PostgreSQL image. The second block is `npm start` in the background, with its process id kept for stopping it. Run it as a line of its own: joined to another command with `&&`, the process id is the wrong one. Do not run `npm start` as a command that you wait for: it keeps running.

Check that it answers:

```bash
PORT=$(grep '^PORT=' .env | cut -d= -f2)
curl -s --retry 30 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$PORT/api/system"
```

Ready when it returns JSON with `"supervised":true`. The dashboard is at `http://127.0.0.1:<PORT>/desk/`. Give the user this address, or open it for them (`open` on macOS, `xdg-open` on Linux, `start` on Windows).

On Windows, this one command takes the place of the second and third block. It starts Cast without a window, waits until it answers and prints the address:

```bash
npm run background:start
```

**Start at login** (macOS, ask first). Stop the copy in the background, then install the launch agent, which starts Cast at once:

```bash
kill "$(cat logs/coordinator.pid)" && sleep 5
npm run autostart:mac:install
```

On Windows, ask first too, then:

```bash
npm run autostart:install
```

It needs no administrator and appears in the Task Manager under Startup apps as `Castores`. Docker Desktop has its own setting for starting at sign-in.

Linux has no script for this. Agents only run while the computer is awake.

### Without Docker

Any PostgreSQL 17 on this computer will do, for example where Docker cannot be installed or its images cannot be downloaded. Create a database and its owner with the password from `.env`, without printing it, and point `.env` to the port of that PostgreSQL. **User:** types the password of `postgres` when `psql` asks for it.

```bash
PW=$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2)
psql -h 127.0.0.1 -U postgres -c "CREATE ROLE coord LOGIN PASSWORD '$PW'" -c "CREATE DATABASE coordinator OWNER coord"
sed -i.bak -E 's/@127\.0\.0\.1:[0-9]+/@127.0.0.1:5432/' .env && rm .env.bak
```

Leave out `npm run db:up`. `npm run setup` then accepts the database in place of Docker.

## 4. Connect a project

At least one subscription must be signed in under **Settings → Subscriptions** on the dashboard. Ask the user which project, and confirm that the first report may use their subscription. If they have none, suggest a new, empty one on the dashboard and ask what they would like to build. Requirements: a Git repository with at least one commit, main branch named `main`.

On the dashboard: **Add project**, choose a Git address, a folder or a new project, check the proposed team, create it.

Or in the terminal:

```bash
npm run new-project -- <name> <git-address-or-folder> [solo|standard|layered] [en|zh]
```

- `<name>`: letters, digits, `-` and `_`.
- Team: `solo` has one member below the main agent and uses the least quota, `standard` three, `layered` six. It can be changed later under **Settings → Members**. Recommend `solo` for small projects.
- Language: what the agents write in.
- A new project is at **This project only**: any command inside the project, no files outside of it. If the user wants it stricter, they choose **Listed commands only** under **Settings → Permissions** and check the list there. On Windows 10, and on Windows 11 before 24H2, Codex then needs its sandbox set up once: tell the user that Windows will ask for an administrator, run `npm run codex:sandbox`, **user:** confirm the prompt.
- The output ends with `npm start`. Cast is running already: nothing to do, no restart.

The main agent starts by itself within a minute, reads the project and writes a first report, which appears on the dashboard. While it works, `"running"` in `/api/system` is 1. It changes no code before the user makes a request.

## 5. Hand over

Tell the user, in a few lines:

- the dashboard address;
- how it works: type a request to the main agent, watch the tree, answer the decision cards;
- that releases wait for their approval, and that agents are kept to their project, both under **Settings → Permissions**;
- that the agents use the plan up to its limit, and that **Settings → Subscriptions** keeps a part of it free;
- where it is installed, and whether it starts at login.

## Operating

Run these in the `castores` folder, with `PORT` set as in step 3.

| Task | Command |
|---|---|
| Status | `curl -s http://127.0.0.1:$PORT/api/system` |
| Log | `tail -n 50 logs/coordinator.log` |
| Stop | `kill "$(cat logs/coordinator.pid)"`. With start at login: `npm run autostart:mac:remove`. Windows: `npm run background:stop` |
| Start again | The command from step 3 |
| Restart, waiting for running steps | `curl -s -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:$PORT/api/system/restart` |
| Update | `git pull && npm install`, then restart |
| Pause a project | `curl -s -X POST http://127.0.0.1:$PORT/api/projects/<name>/pause` |
| Resume a project | `curl -s -X POST http://127.0.0.1:$PORT/api/projects/<name>/resume` |
| Another account of a vendor | Dashboard: **Settings → Subscriptions → Add an account**. **User:** sign in with the command shown there |
| Which subscription is used first | Dashboard: **Settings → Subscriptions**, drag into order. Work goes to the first one that can do it |
| What agents may do, and whether releases wait for approval | **User**, on the dashboard: **Settings → Permissions**. Never change it for them |
| Another CLI (experimental) | The same place: choose it, or **Another CLI** and the command that starts it as an ACP agent. **User:** installs it and signs in |
| Dashboard on the phone | Tailscale on both devices, `REMOTE_ACCESS=tailscale` in `.env`, restart. The dashboard has no login: every device in that Tailscale network can approve releases |
| Push notifications | `NOTIFY` in `.env`, see `.env.example`. **User:** enters keys and tokens |

A change in `.env` counts after a full stop and start.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `docker info` fails | Docker is not running. macOS: `open -a Docker`, Windows: `docker desktop start`; wait up to a minute |
| Docker Desktop asks for WSL 2 or virtualization | **User:** opens a terminal as an administrator, runs `wsl --install` and restarts. Virtualization is switched on in the BIOS of the computer: help them find it for their model. Or go [without Docker](#without-docker) |
| `db:up` cannot download the image | The network does not reach Docker Hub: see [Without Docker](#without-docker) |
| Windows: `npm.ps1 cannot be loaded` | PowerShell runs no scripts. Use Git Bash, or `npm.cmd` in place of `npm` |
| Windows: Codex is listed as `Not set up` | Only in a project with **Listed commands only**: run `npm run codex:sandbox`; Windows asks for an administrator. Cast works without Codex, too |
| Windows: `Git Bash` is marked `✗` | Git is there without its Bash. Install Git for Windows, or set `CLAUDE_CODE_GIT_BASH_PATH` to its `bash.exe` |
| `set POSTGRES_PASSWORD in .env` | `.env` is missing: `npm run setup` |
| Port in use | Another program took it after setup. Change `PORT`, or `DB_PORT` and the port in both database addresses, in `.env` |
| `password authentication failed` | The Docker volume is from an earlier installation with another password. Use the old `.env`, or, only after the user agrees to lose that data, `docker compose down -v` |
| `The main branch is called …` | Rename it with the user's consent: `git branch -m <old> main` |
| `This repository does not open` | Git on this computer has no access. **User:** `gh auth login`, or set up an SSH key |
| Agents do not start | `A coding agent, any one` in `npm run setup`, the limits under **Settings → Subscriptions**, and the log |

## Uninstall

Ask first, and name what is lost: tasks, decisions, shared memory and unmerged branches. The user's own repositories stay as they are.

```bash
npm run autostart:mac:remove      # if it starts at login; otherwise stop it as above
npm run autostart:remove          # the same on Windows
docker compose down -v            # -v deletes the database; leave it out to keep the data
```

Then delete the `castores` folder. Additional accounts are signed in under `~/.castores`.

More detail: [docs/guide.md](docs/guide.md).
