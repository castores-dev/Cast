# Security

Please report a security problem privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for it. This is a spare-time project, so an answer can take some days.

What to know before you report:

- Agents run as the user who started them and have no limits by default. That is intended and described in [the guide](docs/guide.md#security). With **This project only** (Settings → Permissions), Claude Code is limited by a list of allowed commands and not by a sandbox: that a permitted command, such as your tests, can run any code of the project is known, too.
- The dashboard listens on 127.0.0.1 and has no login. With `REMOTE_ACCESS=tailscale` it is also open to every device in that Tailscale network. It refuses requests that come from other websites; a way around that is a security problem.
- In a project with **This project only**, an agent that gets to push `main`, to answer cards in the user's place, or to read `.env` is a security problem. Without limits, an agent that sets out to do so cannot be stopped; one that does it by accident is a bug.

Only the newest version is supported.
