# Cast Guide

[README](../README.md) · [Installation for AI agents](../INSTALL_FOR_AGENTS.md) · [中文](guide.zh-CN.md)

- [Projects](#projects)
- [Running](#running)
- [Remote access](#remote-access)
- [Security](#security)
- [Subscriptions](#subscriptions)
- [Architecture](#architecture)
- [Limitations](#limitations)
- [Developing](#developing)

## Starting from zero

For a computer that has never had a coding agent on it. Afterwards, go back to [Install](../README.md#install) in the README.

**1. Install two programs.** Download each, open it and keep clicking Next. No option has to be changed.

- [Node.js](https://nodejs.org), version 24 or newer. Cast and most coding agents run on it.
- [Git](https://git-scm.com). It keeps every change to your code. On Windows this is Git for Windows. On a Mac you can skip it: the system offers it when it is missing.

**2. Open a command window.** It takes typed commands; you will only paste a few lines.

- Windows: click Start, type `cmd` and open Command Prompt.
- Mac: press `⌘ Space`, type Terminal and press Enter.

**3. Install a coding agent.** One is enough, of any vendor. Choose the line of the plan you have; without one, get any of these first:

| Your plan | Install | Sign in | Start |
|---|---|---|---|
| ChatGPT | `npm install -g @openai/codex` | `codex login` | `codex` |
| Claude | `npm install -g @anthropic-ai/claude-code` | `claude auth login` | `claude` |
| GLM, Kimi, DeepSeek and others | `npm install -g @anthropic-ai/claude-code` | See [Models of other vendors](#models-of-other-vendors) | `claude` |

Copy what stands under Install, paste it into the window, press Enter and wait until it stops. If `npm` is not found, close the window, open a new one and try again. If you already use OpenCode, Kimi Code, GitHub Copilot CLI or a similar tool, there is nothing to install: see [Other CLIs](#other-clis).

**4. Sign in.** Type what stands under Sign in, press Enter and sign in on the page that opens.

**5. Start it.** Type what stands under Start in the same window and press Enter. When there is a field to type in, paste the text from the README and press Enter.

It asks before every step; Yes lets it go on. If something is unclear, type “What does this step do?”. After a restart of the computer, open the command window again, type `claude --continue` or `codex resume --last` and tell it to go on.

## Projects

Add a Git address, a local folder or an empty project with **New** on the dashboard. A new folder can be made while choosing one. A model proposes a team based on folder names, sizes and commit history. Edit it before you start. The main branch must be named `main`.

The main agent reads the repository and publishes a first report. No code changes until you make a request. Agents follow the `CLAUDE.md` or `AGENTS.md` in your repository.

**Settings → Changes** lists what is not live yet and what has gone live, down to each file. **View changes** on a release decision opens the changes it is about. The decision also says where the release goes: into the project folder on this computer, or to a repository such as GitHub, and who can see it there. An agent that finds a mistake in its own decision can withdraw it, and a newer release decision of the same branch replaces the one before it. A release that is open there can be taken back with **Undo release**: the branch it went to gets one more commit that brings back what was there before it, and other changes made since then stay. Where later changes touch the same places it cannot be undone by itself; ask the main agent. Undoing needs Git 2.40 or newer. **Settings → Statistics → Tests** lists the tests that agents have run, with results and output, read from the logs on your computer.

The line below the message field shows the folder of the project. If the repository is on a server such as GitHub, it also shows the branch: click its name to change to another branch of the repository, and the GitHub mark to open the repository. The team starts from this branch and releases to it. A change waits until the agents have finished the step they are on. What is not live yet, with files that are not committed, is kept for the branch it was made on and comes back when you return to it. Files with keys are left where they are. A release decision that is still open has to be answered first. A project that is only on this computer shows neither.

**Preview** runs the web page of the project beside the conversation: the version of any agent, or what is live. The start command is found in the project (`package.json`, `manage.py`, a Python package `preview`, a plain `index.html`), registered by an agent or typed by you, and is shown before it runs for the first time. A picture of the page goes into the message field. With **Point at something**, click the part of the page you mean: the field gets its place and a picture with a line around it, and you add what should change. One preview runs per project. It stops 20 minutes after it was closed and starts again when it is opened.

Before you are asked to look at a page, an agent opens it: it starts the program, takes pictures from top to bottom at the width of a computer and of a phone (up to 5 screens each), and checks the first page for script errors, failed requests and an empty screen. If something is wrong, you are not asked yet; after a change it is checked again. Pictures are taken with the WebKit of macOS, or with an installed Chrome, Edge or Chromium. Without one, only whether the page answers is checked. This covers the first page and does not replace your own look.

Whatever stands in the conversation has the buttons that fit it: code is copied in one click, a table is copied or downloaded as CSV, pictures, documents and single web pages open large and can be copied or downloaded. The main agent can put files of the project into the conversation itself.

Send a request at any time, also while the main agent is at work: it gets it with its next step. **Later** keeps an idea on a list without starting it. A task can be changed or stopped from its page or in the conversation.

Search for a project beside **New** (⌘K or Ctrl+K). A finished project can be archived, on its row in the sidebar or under **Settings → Projects**: its agents stop, it leaves the sidebar, and nothing is deleted. The search still finds it, and **Restore** brings it back as it was.

On the command line, with a ready-made team (`solo`, `standard` or `layered`):

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

Team, rules, limits and permissions are in `projects/<name>.yaml`. Most of it can be changed under **Settings**.

## Running

The dashboard is at http://127.0.0.1:7788/desk/. The port is `PORT` in `.env`. The previous dashboard stays available at `/`.

### Start at login

The computer must stay awake for agents to run.

```bash
# macOS
npm run autostart:mac:install
npm run autostart:mac:remove

# Windows
npm run autostart:install
npm run autostart:remove
```

### In the background (Windows)

`npm start` runs in the terminal that started it. Without a window:

```bash
npm run background:start
npm run background:stop
```

The output goes to `logs\coordinator.log`.

### Update

```bash
git pull
npm install
```

Then select **Settings → General → Update and restart**. Running agents finish their step first. The current version is shown there, too.

## Remote access

Install [Tailscale](https://tailscale.com) on both devices and set `REMOTE_ACCESS=tailscale` in `.env`. The address is printed at startup. Open it with `/desk/` at the end.

> [!WARNING]
> The dashboard has no login. Anyone in your Tailscale network can open it and approve releases.

For push notifications, set `NOTIFY` to `bark`, `ntfy` or `telegram`. See [.env.example](../.env.example).

## Security

> [!WARNING]
> Agents run under your user account. Inside a project they can change code, run any command and go online. Agents make mistakes, and a web page or a file in the repository can mislead them. Use Cast only with projects you trust, and limit the agents where you need to.

**Settings → Permissions** has two settings for each project. They count from the next run on:

| Setting | Options |
|---|---|
| Files, commands, network | **This project only** (default for new projects), **Listed commands only** or **No limits** |
| Release | **After my approval** (default) or **Automatic** |

With **This project only**, agents can do anything inside the project: write code, run commands, install packages, start servers, go online, commit. Files outside of it, `.env` and sign-in files are closed to them. Whether the system enforces that depends on the computer and the tool:

| | macOS | Linux | Windows |
|---|---|---|---|
| **Claude Code**, its own file tools | Enforced | Enforced | Enforced |
| **Claude Code**, the commands it runs | Enforced, in its own sandbox | Enforced with `bubblewrap` and `socat` installed, otherwise by rule | By rule |
| **Codex** | Enforced, in its own sandbox | By rule | By rule |
| **Other CLIs** | Enforced, in a macOS sandbox | By rule | By rule |

"By rule" means that agents are told to leave everything outside the project alone, and that the system does not stop them.

**Listed commands only** is stricter. Any other command is refused. An agent that needs one asks you in the conversation; confirm once and it is on the list:

- **Claude Code:** Reads and writes its own worktree and temporary files, reads the worktrees of the other members, uses Git and runs the commands you list. It cannot read `.env` or sign-in files. There is no sandbox: an allowed test command can execute any code in the project.
- **Codex:** Runs in its own sandbox, and its commands have no network. On Linux and Windows it does not write code or commit, only reviews and research.
- **Other CLIs:** Run in a macOS sandbox. Not available on Linux and Windows.
- **Network access:** Turned on for each member under **Settings → Members**.

With **No limits**, agents can read and change every file that you can open on this computer, keys and signed-in accounts included.

**Releases:**

- **After my approval:** Cast pushes to the current branch, `main` by default, once you have approved. A `git push` of an agent fails, and decisions and permissions are only accepted from the dashboard page. This stops mistakes, not an agent that sets out to get around it. For more certainty, choose **Listed commands only**.
- **Automatic:** A release goes out as soon as the cross review finds nothing that must be fixed. If it finds something or breaks off, the decision is yours. With no other vendor available there is no review, and the release goes out at once.
- **Personal data:** If a release would make a phone number, an e-mail address, a street address, an identity card number or a key public, the decision says where; a project with automatic releases asks you, too. It goes by the form of the text and can miss something. PDF and Office files are only listed, not read.

**Also:**

- **Isolation:** Agents work in separate clones under `workspaces/`. Cast updates your checkout only if you connect a local folder, and only with a release.
- **Secrets:** The variables of Cast itself are not passed to agents. Keep secrets out of the repository and `projects/*.yaml`.
- **Preview:** The start command runs the project's code under your user account, as it would in a terminal. The page is served on a port of its own, where the dashboard is reachable, and cannot send requests to the dashboard.
- **Suggested teams:** The proposal uses file and folder names, sizes and commit counts. File contents are not read.
- **Earlier projects:** Projects created with 0.2 or before are at **Listed commands only**. Projects where you chose **This project only** in 0.3.0 can run any command inside the project after the update. To keep the earlier limits, choose **Listed commands only**.

Report vulnerabilities through [SECURITY.md](../SECURITY.md).

## Subscriptions

- Cast runs the official, unmodified CLIs. You sign in with each vendor directly.
- Cast does not read, store or forward credentials. Additional accounts use separate sign-in folders under `~/.castores`.
- Drag the subscriptions into order under **Settings → Subscriptions**. A one-off task goes to the first one that can do it and has quota left. When it runs out half-way, the next one goes on in the same branch. Work also moves on when a tool does not start, and that tool is tried again after 10 to 30 minutes. The task lists the subscriptions that were passed over, and why.
- The main agent runs on the first subscription that can carry it, or on the one chosen under **Settings → Members**. When that one reaches its limit or is switched off, the next takes over with a handoff note and the recent conversation, while the other agents keep working.
- What a subscription can do (code, reviews, research, web search, pictures) is read from its CLI, or found out on first use.
- A web search can go to a separate one-off agent, and the agent that asked gets the result. Except with **No limits**, that one sees nothing but its instructions: no files, no commands.
- New projects use your plan up to its limit. To keep a part for yourself, set a limit for the 5-hour and the 7-day window under **Settings → Subscriptions**.
- Check the terms of your plan before you run agents around the clock. Do not connect plans that prohibit automated use.

### Models of other vendors

No account at Anthropic is needed. Several vendors serve their models to Claude Code, with a plan or a key of theirs: [GLM](https://docs.bigmodel.cn/cn/coding-plan/tool/claude), [Kimi](https://www.kimi.com/code/docs/third-party-tools/claude-code.html), [DeepSeek](https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/claude_code), [MiniMax](https://platform.minimax.cn/docs/coding-plan/claude-code) and others. Follow the vendor's page and put its variables under `env` in `~/.claude/settings.json`, where Cast finds them also when it runs in the background:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "the vendor's address",
    "ANTHROPIC_AUTH_TOKEN": "your key",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "the strongest model",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "the usual model",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "the cheapest model"
  }
}
```

- For a second vendor, add a Claude Code account under **Settings → Subscriptions** and put a `settings.json` like this into the folder that its sign-in command names. Each vendor then counts as one of its own: what one writes, another reviews.
- There is no web search, and no usage or cost is shown. When the vendor refuses work because the plan is used up, Cast waits or goes on with the next subscription.
- Commands that agents run, such as tests, can see the key, as in Claude Code itself.
- Some plans prohibit automated use, such as the [Coding Plan of Alibaba Cloud](https://help.aliyun.com/zh/model-studio/coding-plan). Do not connect those.
- Tested against a stand-in for such a vendor, not with a real key yet.

### Other CLIs

**Experimental.** Any CLI that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) can be added under **Settings → Subscriptions → Add an account**. These are on the list, the ones on your computer first:

| From | CLIs |
|---|---|
| China | Qwen Code, Kimi Code, CodeBuddy Code, TRAE CLI, Qoder CLI, MiniMax Code |
| Elsewhere | GitHub Copilot CLI, Antigravity, Gemini CLI, Grok Build, OpenCode, Muse Code, Devin CLI, Kiro CLI, Cline, Kilo Code CLI, Factory Droid, Auggie, goose, Junie CLI, Mistral Vibe, IBM Bob, GitLab Duo CLI |

For any other, choose **Another CLI** and enter the command that starts it as an ACP agent. Adapters written by others work the same way, such as `npx -y amp-acp` for Amp or `glm-acp-agent` for a GLM Coding Plan.

Such a CLI alone is enough for Cast: start it, connect the CLI, then create a project. It takes one-off tasks and reviews, and can be the main agent if it can resume sessions and reach the agent tools. Each account has a home folder of its own; the dashboard shows the command to sign in. Which files and commands it can use: see [Security](#security). None of these CLIs has been tried with a real account yet, and they report no usage.

- **Cursor** is now Grok Build: choose that.
- **Google:** personal accounts sign in to Antigravity; Gemini CLI takes an API key or a Code Assist Standard or Enterprise license. Google's terms allow running the unmodified Antigravity CLI over ACP, which is what Cast does, and forbid using its sign-in in other software.
- **Qwen Code:** do not sign in with an [Alibaba Cloud Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan), which forbids automated use.
- **Muse Code:** with a subscription, [Contributor mode](https://dev.meta.ai/docs/muse-code/subscriptions) is on by default and lets Meta train on your code. Turn it off with `/settings` in the window where you sign in.

Cast is not affiliated with, endorsed by or supported by any of these vendors.

## Architecture

- **Coordinator:** A single Node process with its state in PostgreSQL. It serves the dashboard, and agent tools over MCP at `/mcp`, local only.
- **Turns:** Agents start when there is a message for them and exit after the turn. Long sessions restart from a handoff note: past 80,000 tokens after an hour without use, and at up to 160,000 while in use if the model has room.
- **Work packages:** Each task goes down with acceptance criteria, selected context and open questions. Only the result comes back. Agents from different vendors can share a team.
- **Task files:** Every task has a file with its goal, where it stands and what the agent makes of it. Cast fills in commits, changed files, test results and what sub agents reported from Git and the logs; the agent writes only what cannot be found there. Turn it off with `context: { task_files: false }` in `projects/<name>.yaml`.
- **Old logs:** The log of a turn is compressed 30 days after its tasks were finished and can still be read. After 180 days it is deleted, but not before you have agreed on a card that lists what goes; commits, test results and task files stay. Turn it off with `context: { tidy_logs: false }`.
- **Skills:** Add your own under **Settings → Skill**, from a folder, a `SKILL.md` or a GitHub link, for all projects (up to 5) or for one (up to 10). Before anything is added, Cast lists its files, what in it can run and which network addresses it names. Agents of every CLI get one line per skill and read the whole of it when a task fits. Each skill is evaluated when it comes in and again on a newer model: four finished tasks that it is meant for are repeated with and without it, on spare quota, and the results are judged without saying which is which. If they are no better with it, a decision card suggests removing it, not before a week after it was added. Only you remove a skill, and it can be restored.
- **Built-in skills:** When a CLI is connected, Cast lists the skills it brings along and, if the CLI says so, how many tokens they take in every session. All of them stay on. Those that a project uses are evaluated like your own. Switching one off for a project is suggested if no agent there has opened it in the last 30 days, in at least 100 turns that had it, or if the evaluation found no difference. It is suggested only after a week of work on the project with the skill, not counting the time a project is left alone, and after a measurement has shown that sessions get smaller without it. You can switch any of them off or on per project yourself. A skill of yours with the same name replaces the built-in one.
- **Release reviews:** Another vendor's agent reviews every release. Only what must be fixed before the release counts as a problem, with the steps that cause it; the rest goes to **later** in the task list. Fixes are checked once, and only the fixes. If you approve before the review is finished, Cast asks first.
- **Branches:** One branch and worktree per team member, temporary branches for one-off agents. Each level reviews before merging upward.
- **Memory:** Decisions are stored verbatim. The archivist reviews submissions and compresses the rest.

| Path | Contents |
|---|---|
| `src/` | Coordinator |
| `web/desk/` | Dashboard |
| `web/` | Previous dashboard |
| `templates/` | Role prompts and ready-made teams |
| `projects/<name>.yaml` | Team, rules, limits and permissions of a project |
| `workspaces/<name>/` | Clones, worktrees, shared memory and logs |

## Limitations

Cast is an early release, used daily on macOS with one production project.

- Releases push straight to the current branch. Pull requests are planned.
- On Windows, and on Linux for every tool but Claude Code, **This project only** is mostly a rule: the system does not stop a command from opening files outside the project.
- In a project with **Listed commands only**, Codex does not write code or commit on Linux and Windows: members that do need Claude Code there, or **This project only**.
- In such a project on Windows 11 24H2 or later with current updates, Codex can read the project and nothing else of yours, as on macOS. On earlier versions, Windows 10 included, its sandbox has to be set up once with `npm run codex:sandbox`, which asks for an administrator. It then keeps Codex out of your user folder, but not out of files that every user of the computer can read, such as those on a second drive. Codex used outside Cast with the same sandbox opens your user folder to it, except for sign-ins. Only one Codex account can be used there.
- Other CLIs are experimental.
- Preview is for web pages. Pictures need macOS, or an installed Chrome, Edge or Chromium.
- Role prompts and tool responses are in Chinese. Agents write in the project language.
- Linux and Windows are covered by automated tests, not by daily use. The tests run on Windows 11 and Windows Server. 0.3.2 has been used on Windows 10: new projects, the preview and decisions work there. Releasing and undoing a release have not been tried there yet.
- No installer or desktop app.

## Developing

```bash
npm run db:up
npm test
npm run typecheck
```

Tests use a mock agent runtime with real Git, PostgreSQL and MCP. They consume no quota. Dashboard strings are written in Chinese and translated in `web/desk/words.js` and `web/i18n.js`.

[Issues](https://github.com/castores-dev/Cast/issues) and pull requests are welcome.
