<p align="center"><img src="docs/brand/castores-logo.svg" width="112" alt=""></p>

<h1 align="center">Castores 海狸队</h1>

<p align="center">你拍板，海狸们干活。<br>
一支 AI 团队，接上你所有的 AI 订阅，把额度用足，交给你的是选择题，不是代码。</p>

<p align="center"><a href="README.md">English</a> · 中文</p>

<p align="center"><img src="docs/images/team.jpg" width="820" alt="看板：一位总监和三位主任"></p>

Castores 在你自己的电脑上运行一家由 AI Agent 组成的小软件公司。你只和**总监**说话。总监把你的话变成任务，**主任**做方案和审核，用完就走的 **Worker** 写代码。回到你手里的只有两样：进展，和准备好的决策卡（有哪些选项、各自的利弊、推荐哪个）。

它用的是你已经装好的命令行程序：[Claude Code](https://code.claude.com)，以及可选的 [Codex](https://developers.openai.com/codex)，都用你自己的订阅登录。没有云端，不用注册，也不收费。

> **早期版本。** 目前只在一台 Mac 上、为一个真实项目日夜运行过，难免有不顺手的地方。开始前请先看[Agent 能在你的电脑上做什么](#agent-能在你的电脑上做什么)。

## 安装

你需要：一台 Mac 或 Linux 电脑；一个放在 Git 仓库里的项目（例如 GitHub 上），有 `main` 分支；[Node](https://nodejs.org) 24 以上、[Git](https://git-scm.com)、[Docker](https://docker.com)，以及付费套餐的 Claude Code。

```bash
git clone https://github.com/castores-dev/castores.git
```

```bash
cd castores && npm install
```

检查电脑。它会生成 `.env`（数据库密码是随机的），并告诉你还缺什么：

```bash
npm run setup
```

先启动数据库，再启动 Castores：

```bash
npm run db:up
```

```bash
npm start
```

打开它显示的地址（一般是 http://127.0.0.1:7788），页面会问你第一个项目：

1. **项目在哪**：GitHub 或别处的网址、这台电脑上的文件夹，或者从零开始。
2. **三个问题**，都可以跳过：想让团队做什么、哪些部分绝对不能出错、更想省额度还是更想快。
3. **团队**。Castores 只看文件夹的名字、大小和改动次数，不看文件内容，由 Claude 推荐一个小团队。可以直接用，也可以当场改。

总监会先读一遍项目，写出第一份汇报。在你说想要什么之前，它什么都不会改。项目里有 `CLAUDE.md` 或 `AGENTS.md` 的话，Agent 会遵守。想再加项目，点左上角的项目名字。

项目的主分支目前必须叫 `main`。

也可以在终端里用现成的团队（`solo`、`standard` 或 `layered`）：`npm run new-project -- my-app https://github.com/you/my-app.git standard`

## 日常使用

- **想要什么，写进想法箱。** 总监会回答、立项，或者反问你。
- **有决策卡时做决定**：选一项，想补充就写一句。

<p align="center"><img src="docs/images/decision.jpg" width="720" alt="一张决策卡：两个选项和推荐"></p>

- **上线**：做好的东西会变成一张卡片；如果接了另一家的 Agent，还附上它的审查结论。你批准后，仓库的 `main` 会移到你批准的那个提交，只有你能这样做。如果你的项目从 `main` 部署，这一步就是部署。
- **一个按钮全部暂停。** 正在跑的那一轮会先做完。

**组织**页能看到谁负责什么，可以加人、撤人、换上级，给每个人选订阅、模型和思考强度。改动生效之前，会先列出会发生什么。**设置**页管订阅：团队最多用多少、正常使用 / 只做审查 / 停用，也可以在同一家再接一个账号。

### 用手机

在电脑和手机上都装好 [Tailscale](https://tailscale.com)，在 `.env` 里写上 `REMOTE_ACCESS=tailscale`。看板就会同时出现在这台电脑的 Tailscale 地址上，启动时会显示出来。**看板没有登录：你 Tailscale 网络里的每个人都能打开它、批准上线。** 和别人共用网络的话，不要打开。

想在手机上收到待办提醒，在 `.env` 里把 `NOTIFY` 设成 `bark`、`ntfy` 或 `telegram`（见 `.env.example`）。

### 在后台运行

`npm run autostart:mac:install` 会让 Castores 在你登录 Mac 时自动启动（`autostart:mac:remove` 取消）。电脑醒着，团队才能干活。

更新：`git pull`、`npm install`，然后点看板底部的“有新版本 · 平滑重启”。

## Agent 能在你的电脑上做什么

- Agent **用你的身份**运行，靠一份允许的命令清单来限制，不是真正的隔离。允许它跑测试，就等于允许它运行项目里的任何代码。**只用在你信得过的项目上。**
- 它们在 `workspaces/` 下自己的克隆里工作，不碰你平时用的文件夹。它们不能推送到 `main`，那一步由协调器在你批准之后做。
- 它们拿不到 `.env` 文件，协调器自己的变量也不会传给它们。不要把密钥写进仓库或 `projects/*.yaml`。
- 能运行哪些命令，只在 `projects/<名字>.yaml` 的 `allowed_bash` 里改。谁可以上网查资料，按人设置。

发现安全问题，请看 [SECURITY.md](SECURITY.md)。

## 关于订阅

- Castores 启动的是各家官方的原版程序，由你自己登录。它不读取、不保存、不转交你的登录信息；多接的账号各有一个自己的登录文件夹，在 `~/.castores`。
- 一支整天干活的团队很费额度。新项目默认用到 5 小时和 7 天额度的 80% 就停，给你自己留一些，可以在设置页改。
- 各家的额度是按“一个人正常使用”定的。日夜运行的团队算不算，要你自己判断：请先看清套餐条款，不要接入禁止自动调用的套餐。

Castores 是独立的项目，和 Anthropic、OpenAI 没有关系，也没有得到它们的认可或支持。

## 它是怎么工作的

- **协调器**（`npm start`）是一个进程：状态都在 PostgreSQL 里，Agent 通过 `/mcp`（只限本机）使用工具，`/` 是看板。
- **Agent 等待时不占资源。** 有新消息才叫醒它跑一轮，跑完就停。会话太长时，靠交接记录换一个新会话接着做。
- **往下派的是一个任务包**：任务、验收标准、上级挑好的上下文、需要回答的问题。往上只交结果。所以同一支团队的 Agent 可以来自不同厂商。
- **代码逐层往上走**：每位主任有自己的分支和工作区，Worker 用一次性分支，没审过的代码不会往上走。
- **共同记忆**：档案员把团队学到的东西记在一个小 Git 仓库里。你的决定会原文保存，核心部分有固定的篇幅预算，读起来始终便宜。

| 路径 | 内容 |
|---|---|
| `projects/<名字>.yaml` | 一个项目：团队、规则、额度、允许的命令 |
| `src/` | 协调器 |
| `templates/prompts/`、`templates/orgs/` | 角色说明、现成的团队 |
| `web/` | 看板 |
| `workspaces/<名字>/` | 克隆、工作区、共同记忆、每一轮的日志 |

## 还没有做到的

- 总监、主任和档案员只能用 Claude Code。Codex 可以给他们当 Worker，也可以审查上线的改动。
- 还不会按各个订阅剩下的额度来分活，只会在你设的上限处停下。
- 上线总是移动 `main`，主分支叫别的名字的项目还不能用。“改为开一个合并请求”还在计划中。
- 没有安装包，需要会用终端和 Docker。
- Linux 只有自动测试覆盖。Windows 有脚本（`npm run autostart:install`），但目前没有人在测。

这是业余项目，欢迎提问题和改进，回复可能会慢。

## 开发

```bash
npm test
```

```bash
npm run typecheck
```

测试需要数据库（`npm run db:up`）。它们用替身代替真的 Agent，所以不花额度；Git、PostgreSQL 和 MCP 都是真的。看板的文字在代码里用中文写，英文在 `web/i18n.js`，漏翻的会被测试查出来。

## 许可证

[MIT](LICENSE)
