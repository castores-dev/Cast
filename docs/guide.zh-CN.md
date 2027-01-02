# Cast 使用指南

[README](../README.zh-CN.md) · [给 AI Agent 的安装说明](../INSTALL_FOR_AGENTS.md) · [English](guide.md)

- [项目](#项目)
- [运行](#运行)
- [远程访问](#远程访问)
- [安全](#安全)
- [订阅](#订阅)
- [架构](#架构)
- [当前限制](#当前限制)
- [开发](#开发)

## 从零开始

适用于从没用过编程 Agent 的电脑。做完这几步，再回到 [README 的安装部分](../README.zh-CN.md#安装)。

**1. 安装两个基础软件。** 下载后双击打开，一直点“下一步”，不用改任何选项。

- [Node.js](https://nodejs.org)：选择 24 或更高版本。Cast 和大多数编程 Agent 都靠它运行。
- [Git](https://git-scm.com)：用来保存代码的每一次改动。Windows 上下载到的就是 Git for Windows。Mac 上可以跳过，缺少时系统会提示安装。

**2. 打开命令窗口。** 这是一个用文字操作电脑的窗口，后面只需要粘贴几行字。

- Windows：点“开始”，输入 `cmd`，打开“命令提示符”。
- Mac：按 `⌘ 空格`，输入“终端”，按回车。

**3. 安装一个编程 Agent。** 装一个就够，哪家都可以。按你有的套餐选一行；都没有的话，先在其中任意一家购买：

| 你的套餐 | 安装 | 登录 | 启动 |
|---|---|---|---|
| ChatGPT | `npm install -g @openai/codex` | `codex login` | `codex` |
| Claude | `npm install -g @anthropic-ai/claude-code` | `claude auth login` | `claude` |
| 智谱、Kimi、DeepSeek 等 | `npm install -g @anthropic-ai/claude-code` | 按[其他厂商的模型](#其他厂商的模型)设置 | `claude` |

复制“安装”那一格，粘贴到窗口里，按回车，等它停下来。如果提示找不到 `npm`，关掉窗口重新打开，再试一次。已经在用 OpenCode、Kimi Code、GitHub Copilot CLI 等工具的，不用另外安装，见[其他 CLI](#其他-cli)。

**4. 登录。** 输入“登录”那一格，按回车，在打开的网页上登录。

**5. 启动。** 在同一个窗口输入“启动”那一格，按回车。出现输入框后，把 README 里的那段话粘贴进去，再按回车。

它每次操作前都会询问，选“Yes”就是同意。看不懂时直接输入“这一步是做什么的？”。如果中途重启了电脑，重新打开命令窗口，输入 `claude --continue` 或 `codex resume --last`，再对它说“继续”。

## 项目

在看板中点 **New**，添加 Git 地址、本地文件夹或空项目，选择位置时可以直接新建文件夹。模型根据目录名称、大小和提交历史推荐团队，启动前可以修改。项目主分支须命名为 `main`。

主 Agent 会阅读仓库并发布首份汇报。提交需求之前，不会改动代码。Agent 遵循仓库中的 `CLAUDE.md` 或 `AGENTS.md`。

**设置 → 改动**列出尚未上线和已经上线的改动，可逐个文件查看；上线决策卡上的**查看改动**直接打开对应的改动。卡上写明上线到哪里：本机的项目文件夹，或 GitHub 等仓库，以及谁能看到。Agent 发现自己提的决策卡有错时可以撤回；同一分支交了新的上线决策卡，旧的自动撤回。打开一次已上线的改动，可以**撤回上线**：上线到的分支增加一个提交，恢复到这次上线前的内容，之后的其他改动保留。后来的改动涉及相同位置时不能自动撤回，请让主 Agent 处理。撤回需要 Git 2.40 或更高版本。**设置 → 统计 → 测试**列出 Agent 运行过的测试、结果和输出，内容取自本机的运行日志。

输入框下方显示项目文件夹。仓库在 GitHub 等服务器上时，旁边还显示当前分支：点分支名可以换到仓库里的其他分支，点 GitHub 图标打开仓库。团队从当前分支开始工作，也上线到这个分支。换分支前会等 Agent 做完当前步骤；没有上线的工作（包括没提交的改动）按分支存好，换回来时恢复，密钥文件除外，它们留在原处。有上线决策卡没处理时，需要先处理。只在这台电脑上的项目不显示分支和图标。

**预览**在对话旁边运行项目的网页，可以查看任意 Agent 的版本或已上线的版本。启动命令从项目中识别（`package.json`、`manage.py`、Python 包 `preview`、单独的 `index.html`），也可以由 Agent 登记或手动填写，首次运行前会先显示。页面截图直接放入发送框。点**指出位置**，再点页面上要改的地方：它的位置和圈出它的截图会放入发送框，补上要怎么改即可。每个项目同时运行一个预览，关闭 20 分钟后自动停止，再次打开时重新运行。

请你看页面之前，Agent 会先自己打开一次：启动程序，按电脑和手机宽度从上到下截图（各最多 5 屏），检查首页有没有脚本错误、加载失败或空白。没有通过，就不会请你看；代码改动后要重新检查。截图使用系统自带的 WebKit（macOS），或已安装的 Chrome、Edge、Chromium；都没有时，只检查页面有没有回应。检查只覆盖首页，不代替你验收。

对话中的内容都带有对应的按钮：代码一键复制，表格可复制或下载为 CSV，图片、文档和单个网页可放大查看、复制、下载。主 Agent 可以把项目中的文件直接放进对话。

需求随时可以发，主 Agent 运行中也会在下一步收到。**以后再做**只记入清单，不会开始。任务可以在任务页或对话中修改、停止。

在 **New** 旁边搜索项目（⌘K 或 Ctrl+K）。已完成的项目可以归档，入口在侧边栏的项目行和**设置 → 项目**：归档后 Agent 停止运行，项目从侧边栏收起，内容不会删除。搜索仍可找到，点**恢复**回到归档前的状态。

也可以在命令行中使用预设团队（`solo`、`standard` 或 `layered`）创建项目：

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

团队、规则、额度和权限保存在 `projects/<name>.yaml` 中，大部分可在**设置**中修改。

## 运行

看板地址为 http://127.0.0.1:7788/desk/ ，端口由 `.env` 中的 `PORT` 决定。旧版看板保留在 `/`。

### 登录时启动

Agent 运行期间，电脑需保持唤醒。

```bash
# macOS
npm run autostart:mac:install
npm run autostart:mac:remove

# Windows
npm run autostart:install
npm run autostart:remove
```

### 在后台运行（Windows）

`npm start` 运行在启动它的终端里。不留窗口：

```bash
npm run background:start
npm run background:stop
```

输出写入 `logs\coordinator.log`。

### 更新

```bash
git pull
npm install
```

然后选择**设置 → 通用 → 更新并重启**。运行中的 Agent 会先完成当前步骤。当前版本号也显示在那里。

## 远程访问

在两台设备上安装 [Tailscale](https://tailscale.com)，并在 `.env` 中设置 `REMOTE_ACCESS=tailscale`。启动时会输出地址，在末尾加上 `/desk/` 打开。

> [!WARNING]
> 看板没有登录验证。Tailscale 网络中的任何人都可以打开看板并批准上线。

如需推送通知，将 `NOTIFY` 设为 `bark`、`ntfy` 或 `telegram`，详见 [.env.example](../.env.example)。

## 安全

> [!WARNING]
> Agent 以你的系统用户身份运行。在项目里，它们可以改代码、运行任何命令、访问网络。Agent 会出错，也可能被网页或仓库里的文字误导。请仅用于可信项目，需要时收紧权限。

在**设置 → 权限**中按项目设置，从下一次运行起生效：

| 设置 | 选项 |
|---|---|
| 文件、命令和网络 | **只限本项目**（新项目的默认值）、**只运行指定的命令**或**不限制** |
| 上线 | **需要我批准**（默认值）或**自动上线** |

**只限本项目**时，Agent 可以在项目里做任何事：写代码、运行命令、安装依赖、启动服务、联网、提交。项目外的文件、`.env` 和登录文件不开放。能否由系统强制，取决于电脑和工具：

| | macOS | Linux | Windows |
|---|---|---|---|
| **Claude Code** 自带的文件工具 | 强制 | 强制 | 强制 |
| **Claude Code** 运行的命令 | 强制，使用自带的沙箱 | 安装 `bubblewrap` 和 `socat` 后强制，否则靠规则 | 靠规则 |
| **Codex** | 强制，使用自带的沙箱 | 靠规则 | 靠规则 |
| **其他 CLI** | 强制，使用 macOS 沙箱 | 靠规则 | 靠规则 |

“靠规则”表示 Agent 被告知不能使用项目外的文件，但系统不会阻止。

**只运行指定的命令**更严格，没有列出的命令一律拒绝。Agent 确实需要时会向你申请，在对话中确认一次，就会加入清单：

- **Claude Code：** 只能读写自己的工作区和临时文件夹，读取其他成员的工作区，使用 Git 和运行列出的命令，不能读取 `.env` 和登录文件。没有沙箱：获准的测试命令可以执行项目中的任意代码。
- **Codex：** 在自带的沙箱中运行，命令不能联网。在 Linux 和 Windows 上不写代码、不提交，只做审查和调研。
- **其他 CLI：** 在 macOS 沙箱中运行，在 Linux 和 Windows 上不可用。
- **访问网络：** 在**设置 → 成员**中逐个开启。

**不限制**时，Agent 能读写这台电脑上你能打开的所有文件，包括密钥和已登录的账号。

**上线：**

- **需要我批准**时，由 Cast 在你批准后推送到当前分支，默认是 `main`。Agent 自己执行 `git push` 会失败，决策和权限只接受来自看板页面的操作。这能防止误操作，但拦不住刻意绕过的 Agent；需要更强的保证时，选择**只运行指定的命令**。
- **自动上线**时，交叉审查没有必须修的问题就直接上线；发现问题或审查中断时，仍由你决定。没有另一家厂商可用时不审查，直接上线。
- **个人信息：** 这次上线会公开电话、邮箱、住址、身份证号或密钥时，决策卡会标明位置；设为自动上线的项目也会先问你。这是按格式识别的提醒，可能有遗漏；PDF 和 Office 文件只列出名称，内容没有检查。

**其他：**

- **隔离：** Agent 在 `workspaces/` 下的独立克隆中工作。只有接入本地文件夹并上线时，Cast 才会更新你的工作目录。
- **密钥：** Cast 自身的环境变量不会传给 Agent。请勿将密钥写入仓库或 `projects/*.yaml`。
- **预览：** 启动命令以你的系统用户身份运行项目代码，与在终端中运行相同。页面使用独立端口，访问范围与看板一致，无法向看板发送请求。
- **团队推荐：** 仅使用文件和目录名称、大小及提交次数，不读取文件内容。
- **旧项目：** 0.2 及更早版本创建的项目为**只运行指定的命令**。在 0.3.0 中选择过**只限本项目**的项目，更新后也可以在项目里运行任何命令；要保持原来的限制，请改选**只运行指定的命令**。

漏洞报告方式见 [SECURITY.md](../SECURITY.md)。

## 订阅

- Cast 调用各厂商未经修改的官方 CLI，由你直接向厂商登录。
- 不读取、不存储、不转发登录凭据。附加账号使用 `~/.castores` 下的独立登录目录。
- 在**设置 → 订阅**中拖动订阅可调整顺序。临时任务交给最靠前、能完成它且有剩余额度的订阅；中途额度用完时，由下一个订阅在同一分支上继续。某个工具启动不了时，任务同样交给下一个订阅，10 到 30 分钟后再试它。任务详情会列出被跳过的订阅和原因。
- 主 Agent 使用最靠前、能胜任的订阅，也可在**设置 → 成员**中指定。该订阅到达上限或停用时，由下一个订阅接手，并收到交接记录和最近的对话，其他 Agent 不停。
- 订阅的能力（编码、审查、调研、联网搜索、生图）从对应的 CLI 读取，或在首次使用时识别。
- 联网搜索可以交给单独的临时 Agent，结果交回提出需求的 Agent。没有选择**不限制**时，它只看到任务说明，不能读文件，也不能运行命令。
- 新项目默认用到额度上限为止。想给自己留一部分，在**设置 → 订阅**中为 5 小时和 7 天额度分别设置上限。
- 全天候运行前，请查阅套餐条款。请勿接入禁止自动化使用的套餐。

### 其他厂商的模型

不需要 Claude 账号。多家厂商的模型可以直接在 Claude Code 中使用，用它们的套餐或 API Key 即可，例如[智谱 GLM](https://docs.bigmodel.cn/cn/coding-plan/tool/claude)、[Kimi](https://www.kimi.com/code/docs/third-party-tools/claude-code.html)、[DeepSeek](https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/claude_code)、[MiniMax](https://platform.minimax.cn/docs/coding-plan/claude-code)。按厂商页面的说明，把变量写入 `~/.claude/settings.json` 的 `env`，这样 Cast 在后台运行时也能读到：

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "厂商提供的地址",
    "ANTHROPIC_AUTH_TOKEN": "你的 Key",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "最强的模型",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "常用的模型",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "最便宜的模型"
  }
}
```

- 接入第二家厂商时，在**设置 → 订阅**中再添加一个 Claude Code 账号，把同样格式的 `settings.json` 放进登录命令中写明的文件夹。每家厂商单独计算：一家写的代码，由另一家审查。
- 不支持联网搜索，不显示用量和费用。厂商因额度用完而拒绝时，Cast 会等待，或改用下一个订阅。
- Agent 运行的命令（例如测试）能读到这个 Key，与直接使用 Claude Code 时相同。
- 部分套餐禁止自动化使用，例如[阿里云百炼 Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan)，请勿接入。
- 已用模拟的厂商接口测试，尚未用真实的 Key 验证。

### 其他 CLI

**试验功能。** 支持 [Agent Client Protocol](https://agentclientprotocol.com)（ACP）的 CLI 都可以在**设置 → 订阅 → 添加账号**中接入。列表里有以下这些，电脑上已安装的排在前面：

| 厂商 | CLI |
|---|---|
| 国内 | Qwen Code（阿里）、Kimi Code（月之暗面）、CodeBuddy Code（腾讯）、TRAE CLI（字节）、Qoder CLI、MiniMax Code |
| 国外 | GitHub Copilot CLI、Antigravity、Gemini CLI、Grok Build、OpenCode、Muse Code、Devin CLI、Kiro CLI、Cline、Kilo Code CLI、Factory Droid、Auggie、goose、Junie CLI、Mistral Vibe、IBM Bob、GitLab Duo CLI |

列表里没有的，选择**其他 CLI**，填写它启动 ACP 的命令。别人写的转接程序也可以这样接入，例如 Amp 用 `npx -y amp-acp`，智谱 GLM Coding Plan 用 `glm-acp-agent`。

只有这类 CLI 也能使用 Cast：启动后先接入，再新建项目。它执行临时任务和审查；能恢复会话并使用 Agent 工具的，也可以担任主 Agent。每个账号使用独立的主目录，登录命令显示在看板上。它能使用哪些文件和命令，见[安全](#安全)。这些 CLI 都还没有用真实账号验证过，也不提供用量。

- **Cursor** 已并入 Grok Build，选择 Grok Build。
- **Google：** 个人账号登录 Antigravity；Gemini CLI 需要 API Key，或 Code Assist 标准版、企业版。Google 的条款允许通过 ACP 运行未经修改的 Antigravity CLI，Cast 就是这样做的；条款禁止把它的登录凭据用在其他软件里。
- **Qwen Code：** 不要用[阿里云百炼 Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan) 登录，它禁止自动化使用。
- **Muse Code：** 订阅默认开启 [Contributor mode](https://dev.meta.ai/docs/muse-code/subscriptions)，Meta 可以用你的代码训练模型。登录时在同一个窗口输入 `/settings` 关闭。

Cast 与以上各厂商无隶属关系，也未获其认可或支持。

## 架构

- **协调器：** 单个 Node 进程，状态存储在 PostgreSQL 中。它提供看板，并通过 `/mcp` 以 MCP 提供 Agent 工具，后者仅限本机访问。
- **轮次：** Agent 收到消息时启动，完成一轮后退出。会话过长时，从交接记录重新开始：空闲一小时后超过 8 万 token 就重新开始，使用中的会话在模型容量允许时可到 16 万。
- **任务包：** 任务连同验收标准、筛选过的上下文和待答问题一起下发，只回传结果。同一团队可以混用不同厂商的 Agent。
- **任务档案：** 每个任务有一份档案，写着目标、现状和做的人的判断。提交、改动的文件、测试结果和子 Agent 的结论由 Cast 从 Git 和日志里填，Agent 只写那里查不到的。不想用时，在 `projects/<name>.yaml` 里写 `context: { task_files: false }`。
- **旧日志：** 任务做完 30 天后，相关日志会压缩，照样能查；180 天后删除，但第一次删除前会先用决策卡列出清单，等你同意。提交、测试结果和任务档案一直保留。不想用时，写 `context: { tidy_logs: false }`。
- **Skill：** 在**设置 → Skill** 中添加，来源可以是文件夹、`SKILL.md` 或 GitHub 链接；用于全部项目的最多 5 个，单个项目的最多 10 个。加入前会列出全部文件、可运行的文件和网络地址。每种 CLI 的 Agent 都只拿到每个 skill 的一行说明，任务对得上时才读全文。每个 skill 在加入时评估一次，换用更新的模型后再评估一次：用空闲额度把 4 个适用的已完成任务带着和不带它各做一遍，评判时不告知哪份是哪份。带着它结果没有更好时，用决策卡建议移除，加入满 7 天后才提出。只有你能移除 skill，移除后可以恢复。
- **自带 skill：** 接入 CLI 时会列出它自带的 skill；CLI 提供数字时，同时显示每个会话占多少 token。默认全部保留。项目用到的，和你添加的一样评估。满足以下任一条件时，会建议在这个项目停用：最近 30 天至少有 100 轮运行带着它，没有 Agent 打开过；或评估结果没有差别。项目带着它工作满 7 天后才会建议，放着不动的时间不算。建议之前会先实测，停用后会话确实变小才提出。你也可以按项目自行停用或启用。你添加了同名 skill 时，以你的为准。
- **上线审查：** 每次上线由另一家厂商的 Agent 审查。只有上线前必须修的才算问题，并写明触发步骤；其余记入任务列表的 **later**。修好后只复查一次，只看修过的地方。审查完成前批准上线，会先提醒。
- **分支：** 每位团队成员拥有独立的分支和 worktree，临时 Agent 使用临时分支。逐级审核后向上合并。
- **记忆：** 决策原文保存。其余内容由档案员审核并压缩。

| 路径 | 内容 |
|---|---|
| `src/` | 协调器 |
| `web/desk/` | 看板 |
| `web/` | 旧版看板 |
| `templates/` | 角色提示词和预设团队 |
| `projects/<name>.yaml` | 项目的团队、规则、额度和权限 |
| `workspaces/<name>/` | 克隆、worktree、共同记忆和日志 |

## 当前限制

Cast 是早期版本，目前在 macOS 上用于一个生产项目的日常开发。

- 上线直接推送到当前分支，计划支持 Pull Request。
- 在 Windows 上，以及除 Claude Code 外的工具在 Linux 上，**只限本项目**主要靠规则，系统不会阻止命令打开项目外的文件。
- 项目**只运行指定的命令**时，Codex 在 Linux 和 Windows 上不写代码、不提交；需要写代码的团队成员请使用 Claude Code，或改为**只限本项目**。
- 项目**只运行指定的命令**时，Codex 在已更新的 Windows 11 24H2 或更高版本上只能读取项目，与 macOS 一致。在更早的版本（包括 Windows 10）上，需要先运行一次 `npm run codex:sandbox` 设置沙箱，会请求管理员确认。设置后 Codex 读不到你的用户文件夹，但能读取本机所有用户都能读的文件，例如第二块硬盘上的文件。如果在 Cast 之外也用这种沙箱运行 Codex，它会向沙箱开放你的用户文件夹（登录信息除外）。这些版本上只能使用一个 Codex 账号。
- 其他 CLI 为试验功能。
- 预览仅支持网页。截图需要 macOS，或已安装 Chrome、Edge、Chromium。
- Linux 和 Windows 通过自动化测试验证，尚未经过日常使用。测试在 Windows 11 和 Windows Server 上进行。Windows 10 实际试用过 0.3.2，新建项目、预览和决策可用；上线和撤回尚未在那里实测。
- 暂无安装包和桌面应用。

## 开发

```bash
npm run db:up
npm test
npm run typecheck
```

测试使用模拟 Agent，搭配真实的 Git、PostgreSQL 和 MCP，不消耗额度。看板文案以中文编写，英文翻译位于 `web/desk/words.js` 和 `web/i18n.js`。

欢迎提交 [Issue](https://github.com/castores-dev/Cast/issues) 和 Pull Request。
