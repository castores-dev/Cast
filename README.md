<h1 align="center">
  <img src="docs/brand/castores-logo.svg" width="64" alt="" valign="middle" /> Cast
</h1>

<p align="center"><sub>Short for Castores</sub></p>

<p align="center">
  <a href="https://github.com/castores-dev/Cast/releases/latest"><img src="https://img.shields.io/github/v/release/castores-dev/Cast?label=release" alt="Latest release" /></a>
  <a href="https://github.com/castores-dev/Cast/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/castores-dev/Cast/test.yml?branch=main&label=tests" alt="Tests" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/node-24%2B-339933?logo=nodedotjs&logoColor=white" alt="Node 24+" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="Platforms: macOS, Windows, Linux" />
</p>

<p align="center">
  <sub>English · <a href="README.zh-CN.md">中文</a></sub>
</p>

<h2 align="center">You make the calls, agents do the work.</h2>

<p align="center">
  Max out your weekly AI quota with a team of coding agents that work together, within one vendor or across several. You handle the decisions, not the details.<br />
  Open source. Runs on your computer. No cloud, no account.
</p>

<p align="center">
  <a href="https://castores-dev.github.io/Cast/"><b>Try the live demo</b></a> · in your browser, nothing to install
</p>

<p align="center">
  <b>Tested:</b> Claude Code · Codex<br />
  <b>Experimental:</b> Gemini · Copilot · Grok Build · OpenCode · Qwen Code · Kimi Code · CodeBuddy · <a href="#supported-agents">16 more</a>
</p>

<p align="center">
  <img src="docs/images/desk.gif" width="880" alt="Cast: a decision is confirmed, the agents go on and their progress grows, a release is approved, and the preview shows what was built" />
</p>

## Install

> [!WARNING]
> Inside a project, agents can change code, run any command and go online. By default they are kept to that project: macOS stops them from opening files outside of it; on Windows and Linux, commands are mostly held by a rule, not by the system. Use Cast only with projects you trust. **Settings → Permissions** tightens or lifts this.

No programming and no commands to know. Three steps:

**1. Open a coding agent.** That is an AI that can work on your computer, such as Claude Code, Codex or OpenCode. Any [supported one](#supported-agents) is enough. If you have none yet, [start from zero](docs/guide.md#starting-from-zero).

**2. Copy this text, paste it and press Enter:**

```text
Install Cast for me: https://github.com/castores-dev/Cast
Follow INSTALL_FOR_AGENTS.md in that repository.
```

**3. Follow what it says.** It checks your computer, installs what is missing, starts Cast and connects your project. Two things are left to you: signing in to your accounts, and confirming the windows that pop up. Installing Docker for the first time may need a restart. Ask it whenever something is unclear.

At the end it gives you an address. Open it in your browser and type your first request.

**AI agents:** read [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md).

<details>
<summary>Install by hand</summary>

<br />

Requires macOS, Windows or Linux, [Node](https://nodejs.org) 24+, [Git](https://git-scm.com) (on Windows: Git for Windows), [Docker](https://docker.com), and one [supported agent](#supported-agents) of any vendor, signed in. Plans and keys of GLM, Kimi, DeepSeek and others [work too](docs/guide.md#models-of-other-vendors).

```bash
git clone https://github.com/castores-dev/Cast.git castores
cd castores
npm install
npm run setup    # checks requirements, writes .env
npm run db:up    # starts PostgreSQL in Docker
npm start
```

Open http://127.0.0.1:7788/desk/ and add your first project.

</details>

## Highlights

<table>
<tr>
<td width="50%" valign="middle">

### One Conversation

Send requests to the main agent, with text, images or PDFs. It splits the work and assigns the agents. The tree shows what each one is doing and how far it is.

</td>
<td width="50%">
<img src="docs/images/team.jpg" alt="Tree of agents with portraits, current task and progress in per cent" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Shared Context Across Vendors

Agents of different vendors work on one project from the same curated memory. Each task carries its own acceptance criteria and context. Only the result comes back. With two vendors or more, one reviews the code of the other.

[Architecture →](docs/guide.md#architecture)

</td>
<td width="50%">
<img src="docs/images/release.jpg" alt="Release decision with test results and a review by Codex" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Decisions, Not Diffs

Options, trade-offs, effort and a recommendation in one place. By default, every release waits for your approval. A release can be undone. Every past decision stays searchable.

</td>
<td width="50%">
<img src="docs/images/decisions.jpg" alt="Searchable index of past decisions" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Point at What to Change

Open the finished page next to the conversation, at the size of a computer or a phone. Click the part you mean and write what should change: the agent gets its place and a picture. Agents open a page and check it themselves before they ask you to look.

[Preview →](docs/guide.md#projects)

</td>
<td width="50%">
<img src="docs/images/preview.jpg" alt="Preview at phone size, with an orange line around the chosen note" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### All Your Subscriptions

Several vendors, several accounts each, with the official CLIs and your own sign-in. Drag them into order: each task goes to the first one that can do it. Live usage, and a limit for each 5-hour and 7-day window. One is enough to start. Plans and keys of GLM, Kimi, DeepSeek and others work too.

[Subscriptions →](docs/guide.md#subscriptions)

</td>
<td width="50%">
<img src="docs/images/subscriptions.jpg" alt="Three subscriptions with usage and limits" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### From Your Phone

The same page on your phone, over your own Tailscale network. Send a request, check the progress, answer a decision. Push notifications through Bark, ntfy or Telegram.

[Remote access →](docs/guide.md#remote-access)

</td>
<td width="50%" align="center">
<img src="docs/images/phone.jpg" width="240" alt="A decision with three options on a phone" />
</td>
</tr>
</table>

**Also included:**

- **Team proposal:** A team that fits the project, based on its folders, sizes and commit history.
- **Shared memory:** Project knowledge in a Git repository, reviewed by an archivist and kept within a token budget.
- **Per-agent settings:** Subscription, model and effort.
- **Skills:** From a folder, a `SKILL.md` or a GitHub link, for all projects or a single one.
- **Permissions:** This project only by default. For each project: listed commands only, or no limits. Releases after your approval, or automatic.
- **Release warnings:** The decision says where a release would make a phone number, an e-mail or street address, an identity card number or a key public.
- **Branches:** Change the branch of the repository below the message field. What is not live yet is kept for its branch and comes back with it.
- **Usage report:** Turns, cost at API prices and context size per agent.
- **English and Chinese:** For the dashboard and for the team.

## Supported Agents

One of them is enough. With two vendors, one reviews what the other wrote.

| Agent | Main agent and team | One-off tasks | Release review |
|---|:---:|:---:|:---:|
| [Claude Code](https://code.claude.com) | ✓ | ✓ | ✓ |
| [Codex](https://developers.openai.com/codex) | ✓ | ✓ | ✓ |
| The CLIs below | experimental | experimental | experimental |

✓ tested with real accounts. Experimental: connected as the vendor documents it, not yet tested with a real account.

- **From China:** Qwen Code, Kimi Code, CodeBuddy Code, TRAE CLI, Qoder CLI, MiniMax Code
- **From elsewhere:** GitHub Copilot CLI, Antigravity, Gemini CLI, Grok Build (formerly Cursor), OpenCode, Muse Code, Devin CLI, Kiro CLI, Cline, Kilo Code, Factory Droid, Auggie, goose, Junie, Mistral Vibe, IBM Bob, GitLab Duo
- **Any other:** each [CLI that speaks ACP](docs/guide.md#other-clis), by its command

## Before You Start

- Agents run under your user account and can run any command inside a project. **Settings → Permissions** changes that. Use Cast with projects you trust. [Security →](docs/guide.md#security)
- The dashboard has no login and listens on your computer only, unless you turn on remote access.
- Cast is an early release. [Limitations →](docs/guide.md#limitations)
- Not affiliated with, endorsed by or supported by Anthropic or OpenAI.

## More

[Guide](docs/guide.md) · [Security policy](SECURITY.md) · [Releases](https://github.com/castores-dev/Cast/releases) · [Issues](https://github.com/castores-dev/Cast/issues) · [Developing](docs/guide.md#developing) · [MIT License](LICENSE)
