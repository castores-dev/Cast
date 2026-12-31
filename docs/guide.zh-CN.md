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

## 项目

在看板中点 **New**，添加 Git 地址、本地文件夹或空项目，选择位置时可以直接新建文件夹。Claude 根据目录名称、大小和提交历史推荐团队，启动前可以修改。项目主分支须命名为 `main`。

主 Agent 会阅读仓库并发布首份汇报。提交需求之前，不会改动代码。Agent 遵循仓库中的 `CLAUDE.md` 或 `AGENTS.md`。

**设置 → 改动**列出尚未上线和已经上线的改动，可逐个文件查看；上线决策卡上的**查看改动**直接打开对应的改动。**设置 → 测试**列出 Agent 运行过的测试、结果和输出，内容取自本机的运行日志。

**预览**在对话旁边运行项目的网页，可以查看任意 Agent 的版本或已上线的版本。启动命令从项目中识别（`package.json`、`manage.py`、Python 包 `preview`、单独的 `index.html`），也可以由 Agent 登记或手动填写，首次运行前会先显示。页面截图直接放入发送框。每个项目同时运行一个预览，30 分钟未使用自动停止。

需求随时可以发，主 Agent 运行中也会在下一步收到。**以后再做**只记入清单，不会开始。任务可以在任务页或对话中修改、停止。

在 **New** 旁边搜索项目（⌘K 或 Ctrl+K）。已完成的项目可以归档，入口在侧边栏的项目行和**设置 → 项目**：归档后 Agent 停止运行，项目从侧边栏收起，内容不会删除。搜索仍可找到，点**恢复**回到归档前的状态。

也可以在命令行中使用预设团队（`solo`、`standard` 或 `layered`）创建项目：

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

团队、规则、额度和命令白名单保存在 `projects/<name>.yaml` 中，大部分可在**设置**中修改。

## 运行

看板地址为 http://127.0.0.1:7788/desk/ ，端口由 `.env` 中的 `PORT` 决定。旧版看板保留在 `/`。

### 登录时启动（macOS）

Agent 运行期间，电脑需保持唤醒。

```bash
npm run autostart:mac:install
npm run autostart:mac:remove
```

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

### 其他 CLI

**试验功能，仅支持 macOS。** 支持 [Agent Client Protocol](https://agentclientprotocol.com) 的 CLI 都可以在**添加账号**中接入：从列表中选择，或填写它启动 ACP 的命令。它执行临时任务和审查；能恢复会话并使用 Agent 工具的，也可以担任主 Agent。它在 macOS 沙箱内运行：你的文件中只能读取工作区，只能写入自己的分支，命令不能联网。这些 CLI 都还没有用真实账号验证过，也不提供用量。

Cast 与以上各厂商无隶属关系，也未获其认可或支持。

## 架构

- **协调器：** 单个 Node 进程，状态存储在 PostgreSQL 中。它提供看板，并通过 `/mcp` 以 MCP 提供 Agent 工具，后者仅限本机访问。
- **轮次：** Agent 收到消息时启动，完成一轮后退出。会话过长时，从交接记录重新开始。
- **任务包：** 任务连同验收标准、筛选过的上下文和待答问题一起下发，只回传结果。同一团队可以混用不同厂商的 Agent。
- **任务档案：** 每个任务有一份档案，写着目标、现状和做的人的判断。提交、改动的文件、测试结果和子 Agent 的结论由 Cast 从 Git 和日志里填，Agent 只写那里查不到的。不想用时，在 `projects/<name>.yaml` 里写 `context: { task_files: false }`。
- **旧日志：** 任务做完 30 天后，相关日志会压缩，照样能查；180 天后删除，但第一次删除前会先用决策卡列出清单，等你同意。提交、测试结果和任务档案一直保留。不想用时，写 `context: { tidy_logs: false }`。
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

Cast 0.1 是早期版本，目前在 macOS 上用于一个生产项目的日常开发。

- 上线直接推送 `main`，计划支持 Pull Request。
- 在 Linux 上，Codex 不写代码、不提交；需要写代码的团队成员请使用 Claude Code。
- 其他 CLI 为试验功能，仅支持 macOS。
- 预览仅支持网页。截图需要 macOS，或已安装 Chrome、Edge、Chromium。
- Linux 仅通过自动化测试验证，Windows 未经测试。
- 暂无安装包和桌面应用。

## 开发

```bash
npm run db:up
npm test
npm run typecheck
```

测试使用模拟 Agent，搭配真实的 Git、PostgreSQL 和 MCP，不消耗额度。看板文案以中文编写，英文翻译位于 `web/desk/words.js` 和 `web/i18n.js`。

欢迎提交 [Issue](https://github.com/castores-dev/castores/issues) 和 Pull Request。
