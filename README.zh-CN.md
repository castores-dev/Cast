<h1 align="center">
  <img src="docs/brand/castores-logo.svg" width="64" alt="" valign="middle" /> Castores 海狸队
</h1>

<p align="center">
  <a href="https://github.com/castores-dev/castores/actions/workflows/test.yml"><img src="https://github.com/castores-dev/castores/actions/workflows/test.yml/badge.svg" alt="测试" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="许可证：MIT" /></a>
  <img src="https://img.shields.io/badge/node-24%2B-339933?logo=nodedotjs&logoColor=white" alt="Node 24+" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="平台：macOS、Linux" />
</p>

<p align="center">
  <sub><a href="README.md">English</a> · 中文</sub>
</p>

<h2 align="center">你拍板，海狸们干活。</h2>

<p align="center">
  用足你每周的 AI 订阅额度。让同一家或不同厂商的编程 Agent 组队协作。你只管决策，不管细节。<br />
  开源。本地运行。无需云端，无需注册。
</p>

<h3 align="center"><a href="#安装"><ins>安装 Castores</ins></a></h3>

<p align="center">
  <img src="docs/images/team.jpg" width="880" alt="Castores 看板：一位总监、三位主任和一位档案员" />
</p>

## 特性

<table>
<tr>
<td width="50%" valign="middle">

### Agent 团队

总监把需求拆成任务，主任负责方案和审核，Worker 在独立分支上写代码。你只需对接总监。

[架构 →](#架构)

</td>
<td width="50%">
<img src="docs/images/organization.jpg" alt="组织树：一位总监、两位主任、四位组长" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 决策卡

一张卡片列出选项、利弊、工作量和推荐。可以选择选项、自行作答，或打回补充。

</td>
<td width="50%">
<img src="docs/images/decision.jpg" alt="决策卡：两个选项和推荐" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 上线审批

一张卡片汇总提交记录、改动文件、测试结果和回滚方案。接入 Codex 后，由另一家厂商审查代码。批准后，`main` 移动到卡片上的提交。

[安全 →](#安全)

</td>
<td width="50%">
<img src="docs/images/release.jpg" alt="上线卡：测试结果、提交记录和 Codex 的审查" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 多订阅接入

同时接入 Claude Code 和 Codex，每家支持多个账号。按 5 小时和 7 天窗口设置用量上限，也可以将某个订阅留给审查。

[订阅 →](#订阅)

</td>
<td width="50%">
<img src="docs/images/subscriptions.jpg" alt="订阅设置与用量上限" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 项目导入

支持 Git 地址、本地文件夹和空项目。Claude 根据目录名称、大小和提交历史推荐团队，启动前可以修改。

[安装 →](#安装)

</td>
<td width="50%">
<img src="docs/images/new-project.jpg" alt="为导入的项目推荐的团队" />
</td>
</tr>
</table>

**更多功能：**

- **想法箱：** 用文字、图片或 PDF 提交需求，由总监回复、立项或追问。
- **组织编辑：** 增减 Agent、调整上下级，最多四层。生效前可预览影响。
- **独立配置：** 为每位主任设置订阅、模型、思考强度和联网权限。
- **共同记忆：** 项目知识保存在 Git 仓库中，由档案员维护，篇幅受 token 预算限制。
- **手机访问：** 通过 [Tailscale](#远程访问) 在手机上打开看板。
- **推送通知：** 支持 Bark、ntfy 和 Telegram。
- **用量统计：** 每个 Agent 近 7 天的轮数、按 API 价格折算的花费和上下文大小。
- **一键暂停：** 当前轮次结束后，全员停止。
- **中英双语：** 看板和团队输出均支持中文与英文。

## 支持的 Agent

| Agent | 总监、主任、档案员 | Worker | 上线审查 |
|---|:---:|:---:|:---:|
| [Claude Code](https://code.claude.com)（必需） | ✓ | ✓ | |
| [Codex](https://developers.openai.com/codex)（可选） | | ✓ | ✓ |

## 安装

**环境要求：** macOS 或 Linux、[Node](https://nodejs.org) 24+、[Git](https://git-scm.com)、[Docker](https://docker.com)，以及已登录付费套餐的 Claude Code。项目主分支须命名为 `main`。

```bash
git clone https://github.com/castores-dev/castores.git
cd castores
npm install
npm run setup    # 检查环境，生成 .env
npm run db:up    # 在 Docker 中启动 PostgreSQL
npm start
```

打开终端输出的地址（默认 http://127.0.0.1:7788 ），添加第一个项目。总监会阅读仓库并发布首份汇报。提交需求之前，不会改动代码。

Agent 遵循仓库中的 `CLAUDE.md` 或 `AGENTS.md`。

### 命令行

使用预设团队（`solo`、`standard` 或 `layered`）创建项目：

```bash
npm run new-project -- my-app https://github.com/you/my-app.git standard
```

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

然后在看板中选择**有新版本 · 平滑重启**。

### 远程访问

在两台设备上安装 [Tailscale](https://tailscale.com)，并在 `.env` 中设置 `REMOTE_ACCESS=tailscale`。启动时会输出看板地址。

> [!WARNING]
> 看板没有登录验证。Tailscale 网络中的任何人都可以打开看板并批准上线。

如需推送通知，将 `NOTIFY` 设为 `bark`、`ntfy` 或 `telegram`，详见 [.env.example](.env.example)。

## 安全

> [!WARNING]
> Agent 以你的系统用户身份运行，受命令白名单限制，没有沙箱隔离。获准的测试命令可以执行项目中的任意代码。请仅用于可信项目。

- **隔离：** Agent 在 `workspaces/` 下的独立克隆中工作。只有接入本地文件夹并批准上线时，才会更新你的工作目录。
- **上线：** 禁止 Agent 执行 `git push`。`main` 由协调器在批准后推送。
- **密钥：** 禁止读取 `.env` 文件，协调器自身的环境变量不会传给 Agent。请勿将密钥写入仓库或 `projects/*.yaml`。
- **命令：** 白名单为 `projects/<name>.yaml` 中的 `allowed_bash`。
- **团队推荐：** 仅使用文件和目录名称、大小及提交次数，不读取文件内容。

漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 订阅

- Castores 调用各厂商未经修改的官方 CLI，由你直接向厂商登录。
- 不读取、不存储、不转发登录凭据。附加账号使用 `~/.castores` 下的独立登录目录。
- 新项目默认在 5 小时和 7 天额度达到 80% 时停止，可在**设置**中调整。
- 全天候运行前，请查阅套餐条款。请勿接入禁止自动化使用的套餐。

Castores 与 Anthropic、OpenAI 无隶属关系，也未获其认可或支持。

## 架构

- **协调器：** 单个 Node 进程，状态存储在 PostgreSQL 中。看板位于 `/`，Agent 工具通过 `/mcp` 以 MCP 提供，仅限本机访问。
- **轮次：** Agent 收到消息时启动，完成一轮后退出。会话过长时，从交接记录重新开始。
- **任务包：** 任务连同验收标准、筛选过的上下文和待答问题一起下发，只回传结果。同一团队可以混用不同厂商的 Agent。
- **分支：** 每位主任拥有独立的分支和 worktree，Worker 使用临时分支。逐级审核后向上合并。
- **记忆：** 决策原文保存。其余内容由档案员审核并压缩。

| 路径 | 内容 |
|---|---|
| `src/` | 协调器 |
| `web/` | 看板 |
| `templates/` | 角色提示词和预设团队 |
| `projects/<name>.yaml` | 项目的团队、规则、额度和命令白名单 |
| `workspaces/<name>/` | 克隆、worktree、共同记忆和日志 |

## 当前限制

Castores 0.1 是早期版本，目前在 macOS 上用于一个生产项目的日常开发。

- 上线直接推送 `main`，计划支持 Pull Request。
- Codex 仅可担任 Worker 和上线审查。
- 暂不支持按剩余额度分配任务。
- Linux 仅通过自动化测试验证，Windows 未经测试。
- 暂无安装包和桌面应用。

## 开发

```bash
npm run db:up
npm test
npm run typecheck
```

测试使用模拟 Agent，搭配真实的 Git、PostgreSQL 和 MCP，不消耗额度。看板文案以中文编写，英文翻译位于 `web/i18n.js`。

欢迎提交 [Issue](https://github.com/castores-dev/castores/issues) 和 Pull Request。

## 许可证

Castores 基于 [MIT 许可证](LICENSE) 开源。
