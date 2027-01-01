<h1 align="center">
  <img src="docs/brand/castores-logo.svg" width="64" alt="" valign="middle" /> Cast
</h1>

<p align="center"><sub>Short for Castores</sub></p>

<p align="center">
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
  <img src="docs/images/desk.gif" width="880" alt="Cast: a decision is confirmed, the agents go on and their progress grows, a release is approved, and the preview shows what was built" />
</p>

## Install

> [!WARNING]
> Inside a project, agents can change code, run any command and go online. By default they are kept to that project: macOS stops them from opening files outside of it; on Windows and Linux, commands are mostly held by a rule, not by the system. Use Cast only with projects you trust. **Settings → Permissions** tightens or lifts this.

No programming and no commands to know. Three steps:

**1. Open a coding agent.** That is an AI that can work on your computer, such as Claude Code or Codex. If you have none yet, [start from zero](docs/guide.md#starting-from-zero). An account at Anthropic is not required.

**2. Copy this text, paste it and press Enter:**

```text
Install Cast for me: https://github.com/castores-dev/castores
Follow INSTALL_FOR_AGENTS.md in that repository.
```

**3. Follow what it says.** It checks your computer, installs what is missing, starts Cast and connects your project. Two things are left to you: signing in to your accounts, and confirming the windows that pop up. Installing Docker for the first time may need a restart. Ask it whenever something is unclear.

At the end it gives you an address. Open it in your browser and type your first request.

**AI agents:** read [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md).

<details>
<summary>Install by hand</summary>

<br />

Requires macOS, Windows or Linux, [Node](https://nodejs.org) 24+, [Git](https://git-scm.com) (on Windows: Git for Windows), [Docker](https://docker.com), and [Claude Code](https://code.claude.com), signed in with a paid plan or [running on another vendor's model](docs/guide.md#models-of-other-vendors) such as GLM, Kimi or DeepSeek.

```bash
git clone https://github.com/castores-dev/castores.git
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

Agents of different vendors work on one project from the same curated memory. Each task carries its own acceptance criteria and context. Only the result comes back.

[Architecture →](docs/guide.md#architecture)

</td>
<td width="50%">
<img src="docs/images/release.jpg" alt="Release with test results, commits and a review by Codex" />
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

### All Your Subscriptions

Several vendors, several accounts each, with the official CLIs and your own sign-in. Drag them into order: each task goes to the first one that can do it. Live usage, and a limit for each 5-hour and 7-day window.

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
- **Permissions:** This project only by default. For each project: listed commands only, or no limits. Releases after your approval, or automatic.
- **Usage report:** Turns, cost at API prices and context size per agent.
- **English and Chinese:** For the dashboard and for the team.

## Supported Agents

| Agent | Main agent and team | One-off tasks | Release review |
|---|:---:|:---:|:---:|
| [Claude Code](https://code.claude.com) (required) | ✓ | ✓ | ✓ |
| [Codex](https://developers.openai.com/codex) (optional) | ✓ | ✓ | ✓ |
| [Any CLI over ACP](docs/guide.md#other-clis) | experimental | experimental | experimental |

## Before You Start

- Agents run under your user account and can run any command inside a project. **Settings → Permissions** changes that. Use Cast with projects you trust. [Security →](docs/guide.md#security)
- The dashboard has no login and listens on your computer only, unless you turn on remote access.
- Cast 0.3 is an early release. [Limitations →](docs/guide.md#limitations)
- Not affiliated with, endorsed by or supported by Anthropic or OpenAI.

## More

[Guide](docs/guide.md) · [Security policy](SECURITY.md) · [Issues](https://github.com/castores-dev/castores/issues) · [Developing](docs/guide.md#developing) · [MIT License](LICENSE)
