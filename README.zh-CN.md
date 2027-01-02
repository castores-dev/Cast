<h1 align="center">
  <img src="docs/brand/castores-logo.svg" width="64" alt="" valign="middle" /> Cast
</h1>

<p align="center"><sub>全名 Castores</sub></p>

<p align="center">
  <a href="https://github.com/castores-dev/Cast/releases/latest"><img src="https://img.shields.io/github/v/release/castores-dev/Cast?label=release" alt="最新版本" /></a>
  <a href="https://github.com/castores-dev/Cast/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/castores-dev/Cast/test.yml?branch=main&label=tests" alt="自动化测试" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="许可证：MIT" /></a>
  <img src="https://img.shields.io/badge/node-24%2B-339933?logo=nodedotjs&logoColor=white" alt="Node 24+" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="平台：macOS、Windows、Linux" />
</p>

<p align="center">
  <sub><a href="README.md">English</a> · 中文</sub>
</p>

<h2 align="center">你拍板，Agent 干活。</h2>

<p align="center">
  用足你每周的 AI 订阅额度。让同一家或不同厂商的编程 Agent 组队协作。你只管决策，不管细节。<br />
  开源。本地运行。无需云端，无需注册。
</p>

<p align="center">
  <a href="https://castores-dev.github.io/Cast/?lang=zh"><b>在线体验</b></a> · 浏览器打开，无需安装
</p>

<p align="center">
  <b>已测试：</b>Claude Code · Codex<br />
  <b>实验性：</b>Qwen Code · Kimi Code · CodeBuddy · TRAE · Gemini · Copilot · Grok Build · <a href="#支持的-agent">另外 16 个</a>
</p>

<p align="center">
  <img src="docs/images/zh/desk.gif" width="880" alt="Cast：确认一项决策，Agent 继续工作、进度增长，批准一次上线，预览里看到做出的效果" />
</p>

## 安装

> [!WARNING]
> 在项目里，Agent 可以改代码、运行任何命令、访问网络。默认只限本项目：macOS 会阻止它们打开项目外的文件；Windows 和 Linux 上，命令主要靠规则约束，系统不会拦截。请只用在你信任的项目上。可以在**设置 → 权限**中收紧或放开。

不需要会写代码，也不需要懂命令。共三步：

**1. 打开一个编程 Agent。** 编程 Agent 是能在你的电脑上动手操作的 AI，例如 Claude Code、Codex 或 OpenCode，[支持的](#支持的-agent)任意一个就够。电脑上还没有的话，先按[从零开始](docs/guide.zh-CN.md#从零开始)安装。

**2. 把下面这段话复制给它，按回车：**

```text
帮我安装 Cast：https://github.com/castores-dev/Cast
按仓库里的 INSTALL_FOR_AGENTS.md 操作。
```

**3. 按它的提示操作。** 它会检查电脑、安装所需的软件、启动 Cast，并接入你的项目。需要你亲自做的只有两件事：登录自己的账号，在弹出的窗口中点确认。第一次安装 Docker 可能需要重启电脑。看不懂的地方直接问它。

完成后，它会给你一个网址。用浏览器打开，就可以开始提需求。

**AI Agent 请阅读 [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md)。**

<details>
<summary>手动安装</summary>

<br />

需要 macOS、Windows 或 Linux、[Node](https://nodejs.org) 24+、[Git](https://git-scm.com)（Windows 上为 Git for Windows）、[Docker](https://docker.com)，以及任意一个已登录的[支持的 Agent](#支持的-agent)，厂商不限。智谱、Kimi、DeepSeek 等套餐或 API Key [也可以使用](docs/guide.zh-CN.md#其他厂商的模型)。

```bash
git clone https://github.com/castores-dev/Cast.git castores
cd castores
npm install
npm run setup    # 检查环境，生成 .env
npm run db:up    # 在 Docker 中启动 PostgreSQL
npm start
```

打开 http://127.0.0.1:7788/desk/ ，添加第一个项目。

</details>

## 亮点

<table>
<tr>
<td width="50%" valign="middle">

### 一个对话

需求只发给主 Agent，支持文字、图片和 PDF。它负责拆分任务、分派 Agent。树状列表实时显示每个 Agent 的当前任务和进度。

</td>
<td width="50%">
<img src="docs/images/zh/team.jpg" alt="Agent 树状列表：头像、当前任务和进度百分比" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 跨厂商共享上下文

不同厂商的 Agent 基于同一份项目记忆协作。每个任务自带验收标准和所需上下文，只回传结果。接入两家以上时，一家写的代码由另一家审查。

[架构 →](docs/guide.zh-CN.md#架构)

</td>
<td width="50%">
<img src="docs/images/zh/release.jpg" alt="部署确认：测试结果和 Codex 的审查结论" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 只做决策

选项、利弊、工作量和推荐集中展示。默认每次上线都由你批准。上线后可以撤回。历史决策随时可查。

</td>
<td width="50%">
<img src="docs/images/zh/decisions.jpg" alt="可搜索的历史决策索引" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 点哪里，改哪里

在对话旁边打开做好的网页，可切换电脑和手机尺寸。点一下要改的地方，写上要求，位置和截图会一起发给 Agent。Agent 请你查看之前，会先自己打开检查。

[预览 →](docs/guide.zh-CN.md#项目)

</td>
<td width="50%">
<img src="docs/images/zh/preview.jpg" alt="手机尺寸的预览，选中的一条笔记带有橙色边框" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 用上全部订阅

支持多家厂商，每家可接入多个账号。使用官方 CLI 和你自己的登录。拖动排序，任务交给最靠前、能完成它的订阅。用量实时显示，5 小时和 7 天窗口分别设上限。接入一个就能开始，智谱、Kimi、DeepSeek 等套餐或 API Key 也可以使用。

[订阅 →](docs/guide.zh-CN.md#订阅)

</td>
<td width="50%">
<img src="docs/images/zh/subscriptions.jpg" alt="三个订阅的用量和上限" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 手机上同样可用

通过你自己的 Tailscale 网络打开同一个页面：发需求、看进度、做决策。支持 Bark、ntfy 和 Telegram 推送。

[远程访问 →](docs/guide.zh-CN.md#远程访问)

</td>
<td width="50%" align="center">
<img src="docs/images/zh/phone.jpg" width="240" alt="手机上的决策：三个选项" />
</td>
</tr>
</table>

**更多功能：**

- **团队推荐：** 根据目录结构、文件大小和提交历史，推荐适合项目的团队。
- **共同记忆：** 项目知识保存在 Git 仓库中，由档案员审核，篇幅受 token 预算限制。
- **独立配置：** 为每个 Agent 设置订阅、模型和思考强度。
- **Skill：** 从文件夹、`SKILL.md` 或 GitHub 链接添加，用于全部项目或单个项目。
- **权限：** 默认只限本项目，可按项目收紧为只运行指定的命令，或改为不限制；上线可选每次批准或自动进行。
- **上线提醒：** 上线会公开电话、邮箱、住址、身份证号或密钥时，决策中会标明位置。
- **换分支：** 在输入框下方切换仓库的分支。未上线的工作按分支保存，换回来时恢复。
- **用量统计：** 每个 Agent 的轮数、按 API 价格折算的花费和上下文大小。
- **中英双语：** 看板和团队输出均支持中文与英文。

## 支持的 Agent

有其中任意一个就能使用。有两家时，一家写的代码由另一家审查。

| Agent | 主 Agent 和团队成员 | 临时任务 | 上线审查 |
|---|:---:|:---:|:---:|
| [Claude Code](https://code.claude.com) | ✓ | ✓ | ✓ |
| [Codex](https://developers.openai.com/codex) | ✓ | ✓ | ✓ |
| 下面列出的 CLI | 实验性 | 实验性 | 实验性 |

✓：已用真实账号测试。实验性：按厂商的文档接入，还没有用真实账号验证。

- **国内：** Qwen Code（阿里）、Kimi Code、CodeBuddy Code（腾讯）、TRAE CLI（字节）、Qoder CLI、MiniMax Code
- **国外：** GitHub Copilot CLI、Antigravity、Gemini CLI、Grok Build（原 Cursor）、OpenCode、Muse Code、Devin CLI、Kiro CLI、Cline、Kilo Code、Factory Droid、Auggie、goose、Junie、Mistral Vibe、IBM Bob、GitLab Duo
- **其他：** 任何[支持 ACP 的 CLI](docs/guide.zh-CN.md#其他-cli)，填写启动命令即可

## 使用前须知

- Agent 以你的系统用户身份运行，可以在项目里运行任何命令。权限在**设置 → 权限**中调整。请仅用于可信项目。[安全 →](docs/guide.zh-CN.md#安全)
- 看板没有登录验证，默认仅限本机访问，开启远程访问后除外。
- Cast 是早期版本。[当前限制 →](docs/guide.zh-CN.md#当前限制)
- 与 Anthropic、OpenAI 无隶属关系，也未获其认可或支持。

## 更多

[使用指南](docs/guide.zh-CN.md) · [安全政策](SECURITY.md) · [更新记录](https://github.com/castores-dev/Cast/releases) · [Issues](https://github.com/castores-dev/Cast/issues) · [开发](docs/guide.zh-CN.md#开发) · [MIT 许可证](LICENSE)
