# Security

Please report a security problem privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for it. This is a spare-time project, so an answer can take some days.

What to know before you report:

- Agents run as the user who started them and can run any command inside a project. That is intended. By default they are kept to that project; [the guide](docs/guide.md#security) says on which systems this is enforced and where it is only a rule. With **Listed commands only** (Settings → Permissions), Claude Code is limited by a list of allowed commands and not by a sandbox: that a permitted command, such as your tests, can run any code of the project is known, too.
- The dashboard listens on 127.0.0.1 and has no login. With `REMOTE_ACCESS=tailscale` it is also open to every device in that Tailscale network. It refuses requests that come from other websites; a way around that is a security problem.
- In a project with **Listed commands only**, an agent that gets to push `main`, to answer cards in the user's place, or to read `.env` is a security problem. With **This project only**, so is one that opens files outside the project where the guide says that this is enforced. Otherwise, an agent that sets out to do so cannot be stopped; one that does it by accident is a bug.

Only the newest version is supported.
