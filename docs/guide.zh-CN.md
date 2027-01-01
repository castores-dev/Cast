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

- [Node.js](https://nodejs.org)：选择 24 或更高版本。Claude Code 和 Cast 都靠它运行。
- [Git](https://git-scm.com)：用来保存代码的每一次改动。Windows 上下载到的就是 Git for Windows。Mac 上可以跳过，缺少时系统会提示安装。

**2. 打开命令窗口。** 这是一个用文字操作电脑的窗口，后面只需要粘贴几行字。

- Windows：点“开始”，输入 `cmd`，打开“命令提示符”。
- Mac：按 `⌘ 空格`，输入“终端”，按回车。

**3. 安装 Claude Code。** 复制下面这行，粘贴到窗口里，按回车，等它停下来：

```bash
npm install -g @anthropic-ai/claude-code
```

如果提示找不到 `npm`，关掉窗口重新打开，再试一次。

**4. 让它有模型可用。** 两种方式选一种：

- 有 Claude 付费套餐：输入 `claude auth login`，按回车，在打开的网页上登录。
- 没有 Claude 账号：在智谱、Kimi、DeepSeek 等任意一家购买套餐或充值，按[其他厂商的模型](#其他厂商的模型)中对应的官方教程设置。

**5. 启动。** 在同一个窗口输入 `claude`，按回车。出现输入框后，把 README 里的那段话粘贴进去，再按回车。

它每次操作前都会询问，选“Yes”就是同意。看不懂时直接输入“这一步是做什么的？”。如果中途重启了电脑，重新打开命令窗口，输入 `claude --continue`，再对它说“继续”。

## 项目

在看板中点 **New**，添加 Git 地址、本地文件夹或空项目，选择位置时可以直接新建文件夹。Claude 根据目录名称、大小和提交历史推荐团队，启动前可以修改。项目主分支须命名为 `main`。

主 Agent 会阅读仓库并发布首份汇报。提交需求之前，不会改动代码。Agent 遵循仓库中的 `CLAUDE.md` 或 `AGENTS.md`。

**设置 → 改动**列出尚未上线和已经上线的改动，可逐个文件查看；上线决策卡上的**查看改动**直接打开对应的改动。**设置 → 统计 → 测试**列出 Agent 运行过的测试、结果和输出，内容取自本机的运行日志。

**预览**在对话旁边运行项目的网页，可以查看任意 Agent 的版本或已上线的版本。启动命令从项目中识别（`package.json`、`manage.py`、Python 包 `preview`、单独的 `index.html`），也可以由 Agent 登记或手动填写，首次运行前会先显示。页面截图直接放入发送框。每个项目同时运行一个预览，关闭 20 分钟后自动停止，再次打开时重新运行。

对话中的内容都带有对应的按钮：代码一键复制，表格可复制或下载为 CSV，图片、文档和单个网页可放大查看、复制、下载。主 Agent 可以把项目中的文件直接放进对话。

需求随时可以发，主 Agent 运行中也会在下一步收到。**以后再做**只记入清单，不会开始。任务可以在任务页或对话中修改、停止。

在 **New** 旁边搜索项目（⌘K 或 Ctrl+K）。已完成的项目可以归档，入口在侧边栏的项目行和**设置 → 项目**：归档后 Agent 停止运行，项目从侧边栏收起，内容不会删除。搜索仍可找到，点**恢复**回到归档前的状态。

也可以在命令行中使用预设团队（`solo`、`standard` 或 `layered`）创建项目：

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

团队、规则、额度和命令白名单保存在 `projects/<name>.yaml` 中，大部分可在**设置**中修改。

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

然后选择**设置 → 通用 → 更新并重启**。运行中的 Agent 会先完成当前步骤。

## 远程访问

在两台设备上安装 [Tailscale](https://tailscale.com)，并在 `.env` 中设置 `REMOTE_ACCESS=tailscale`。启动时会输出地址，在末尾加上 `/desk/` 打开。

> [!WARNING]
> 看板没有登录验证。Tailscale 网络中的任何人都可以打开看板并批准上线。

如需推送通知，将 `NOTIFY` 设为 `bark`、`ntfy` 或 `telegram`，详见 [.env.example](../.env.example)。

## 安全

> [!WARNING]
> Agent 以你的系统用户身份运行，受命令白名单限制，没有沙箱隔离。获准的测试命令可以执行项目中的任意代码。请仅用于可信项目。

- **隔离：** Agent 在 `workspaces/` 下的独立克隆中工作。只有接入本地文件夹并批准上线时，才会更新你的工作目录。
- **上线：** 禁止 Agent 执行 `git push`。`main` 由协调器在批准后推送。
- **密钥：** 禁止读取 `.env` 文件，协调器自身的环境变量不会传给 Agent。请勿将密钥写入仓库或 `projects/*.yaml`。
- **命令：** 白名单为 `projects/<name>.yaml` 中的 `allowed_bash`。
- **预览：** 启动命令以你的系统用户身份运行项目代码，与在终端中运行相同。页面使用独立端口，访问范围与看板一致，无法向看板发送请求。
- **团队推荐：** 仅使用文件和目录名称、大小及提交次数，不读取文件内容。

漏洞报告方式见 [SECURITY.md](../SECURITY.md)。

## 订阅

- Cast 调用各厂商未经修改的官方 CLI，由你直接向厂商登录。
- 不读取、不存储、不转发登录凭据。附加账号使用 `~/.castores` 下的独立登录目录。
- 在**设置 → 订阅**中拖动订阅可调整顺序。临时任务交给最靠前、能完成它且有剩余额度的订阅；中途额度用完时，由下一个订阅在同一分支上继续。任务详情会列出被跳过的订阅和原因。
- 主 Agent 使用最靠前、能胜任的订阅，也可在**设置 → 成员**中指定。该订阅到达上限或停用时，由下一个订阅接手，并收到交接记录和最近的对话，其他 Agent 不停。
- 订阅的能力（编码、审查、调研、联网搜索、生图）从对应的 CLI 读取，或在首次使用时识别。
- 网页由单独的临时 Agent 读取：它只看到任务说明，不能读文件，也不能运行命令，结果交回提出需求的 Agent。
- 新项目默认在 5 小时和 7 天额度达到 80% 时停止，可在**设置 → 订阅**中调整。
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

**试验功能，仅支持 macOS。** 支持 [Agent Client Protocol](https://agentclientprotocol.com) 的 CLI 都可以在**添加账号**中接入：从列表中选择，或填写它启动 ACP 的命令。它执行临时任务和审查；能恢复会话并使用 Agent 工具的，也可以担任主 Agent。它在 macOS 沙箱内运行：你的文件中只能读取工作区，只能写入自己的分支，命令不能联网。这些 CLI 都还没有用真实账号验证过，也不提供用量。

Cast 与以上各厂商无隶属关系，也未获其认可或支持。

## 架构

- **协调器：** 单个 Node 进程，状态存储在 PostgreSQL 中。它提供看板，并通过 `/mcp` 以 MCP 提供 Agent 工具，后者仅限本机访问。
- **轮次：** Agent 收到消息时启动，完成一轮后退出。会话过长时，从交接记录重新开始。
- **任务包：** 任务连同验收标准、筛选过的上下文和待答问题一起下发，只回传结果。同一团队可以混用不同厂商的 Agent。
- **任务档案：** 每个任务有一份档案，写着目标、现状和做的人的判断。提交、改动的文件、测试结果和子 Agent 的结论由 Cast 从 Git 和日志里填，Agent 只写那里查不到的。不想用时，在 `projects/<name>.yaml` 里写 `context: { task_files: false }`。
- **旧日志：** 任务做完 30 天后，相关日志会压缩，照样能查；180 天后删除，但第一次删除前会先用决策卡列出清单，等你同意。提交、测试结果和任务档案一直保留。不想用时，写 `context: { tidy_logs: false }`。
- **Skill：** 在**设置 → Skill** 中添加，来源可以是文件夹、`SKILL.md` 或 GitHub 链接；用于全部项目的最多 5 个，单个项目的最多 10 个。加入前会列出全部文件、可运行的文件和网络地址。每种 CLI 的 Agent 都只拿到每个 skill 的一行说明，任务对得上时才读全文。每个 skill 在加入时评估一次，换用更新的模型后再评估一次：用空闲额度把 4 个适用的已完成任务带着和不带它各做一遍，评判时不告知哪份是哪份。带着它结果没有更好时，用决策卡建议移除。只有你能移除 skill，移除后可以恢复。
- **自带 skill：** 接入 CLI 时会列出它自带的 skill；CLI 提供数字时，同时显示每个会话占多少 token。默认全部保留。项目用到的，和你添加的一样评估。满足以下任一条件时，会建议在这个项目停用：最近 30 天至少有 100 轮运行带着它，没有 Agent 打开过；或评估结果没有差别。建议之前会先实测，停用后会话确实变小才提出。你也可以按项目自行停用或启用。你添加了同名 skill 时，以你的为准。
- **上线审查：** 每次上线由另一家厂商的 Agent 审查。只有上线前必须修的才算问题，并写明触发步骤；其余记入任务列表的 **later**。修好后只复查一次，只看修过的地方。审查完成前批准上线，会先提醒。
- **分支：** 每位团队成员拥有独立的分支和 worktree，临时 Agent 使用临时分支。逐级审核后向上合并。
- **记忆：** 决策原文保存。其余内容由档案员审核并压缩。

| 路径 | 内容 |
|---|---|
| `src/` | 协调器 |
| `web/desk/` | 看板 |
| `web/` | 旧版看板 |
| `templates/` | 角色提示词和预设团队 |
| `projects/<name>.yaml` | 项目的团队、规则、额度和命令白名单 |
| `workspaces/<name>/` | 克隆、worktree、共同记忆和日志 |

## 当前限制

Cast 0.2 是早期版本，目前在 macOS 上用于一个生产项目的日常开发。

- 上线直接推送 `main`，计划支持 Pull Request。
- 在 Linux 和 Windows 上，Codex 不写代码、不提交；需要写代码的团队成员请使用 Claude Code。
- 在已更新的 Windows 11 24H2 或更高版本上，Codex 只能读取项目，与 macOS 一致。在更早的版本（包括 Windows 10）上，需要先运行一次 `npm run codex:sandbox` 设置沙箱，会请求管理员确认。设置后 Codex 读不到你的用户文件夹，但能读取本机所有用户都能读的文件，例如第二块硬盘上的文件。如果在 Cast 之外也用这种沙箱运行 Codex，它会向沙箱开放你的用户文件夹（登录信息除外）。这些版本上只能使用一个 Codex 账号。
- 其他 CLI 为试验功能，仅支持 macOS。
- 预览仅支持网页。截图需要 macOS，或已安装 Chrome、Edge、Chromium。
- Linux 和 Windows 通过自动化测试验证，尚未经过日常使用。测试在 Windows 11 和 Windows Server 上进行，Windows 10 尚未实测。
- 暂无安装包和桌面应用。

## 开发

```bash
npm run db:up
npm test
npm run typecheck
```

测试使用模拟 Agent，搭配真实的 Git、PostgreSQL 和 MCP，不消耗额度。看板文案以中文编写，英文翻译位于 `web/desk/words.js` 和 `web/i18n.js`。

欢迎提交 [Issue](https://github.com/castores-dev/castores/issues) 和 Pull Request。
