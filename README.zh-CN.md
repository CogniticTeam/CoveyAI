<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" width="72" alt="Covey 标志">
</picture>

# Covey

能聊天，也能在你的文件里动手做事的 AI 助手，每一步都看得见。

[**下载 macOS 和 Windows 版**](https://cogniticteam.com/products/tora/#download) · [iPhone 和 iPad](https://apps.apple.com/app/id6835101484) · [网页版](https://cogniticteam.com/tochat/) · [更新日志](https://cogniticteam.com/changelog/)

[English](README.md) · **简体中文** · [繁體中文](README.zh-TW.md)

</div>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-zh-CN-dark.webp">
  <img src="docs/images/task-zh-CN-light.webp" alt="Covey 桌面端完成任务后的界面：修复说明和改动的文件列表">
</picture>
</p>

日常提问和电脑上的实际工作，都可以交给 Covey。说清楚要做什么，它会阅读项目、修改文件、运行命令和测试，最后列出改动。你可以登录 Covey 账号使用官方模型，也可以接入自己已有的模型服务。

## 能做什么

- **在你的文件夹里工作。** 阅读代码和文档，修改文件，在你选定的文件夹里运行命令。改过的文件会列出来，可以逐行查看。
- **动手之前先问你。** 修改文件、运行命令是否需要批准，由你决定。收到请求时，也可以直接告诉它换个做法。
- **可以退回去。** 改动文件之前会保存检查点，随时能把文件夹恢复到之前的状态。
- **模型由你选。** 可以用自己的密钥接入 OpenAI、Anthropic、Gemini、DeepSeek、OpenRouter 等服务，可以使用 ChatGPT 订阅，也可以通过 Ollama、LM Studio 或 vLLM 使用本地模型。
- **按你的习惯做事。** 把做法写成技能，安装插件，或通过 MCP 服务器连接其他工具。
- **处理办公文件。** 可以创建、读取和修改 Word、Excel 和 PowerPoint 文件，并在对话旁边预览。
- **查资料并注明来源。** 深度研究会多轮搜索和阅读网页，再写成报告，引用的都是读过的网页。
- **按计划运行。** 设置定期任务，有空时再看结果。
- **经你允许后操作 Mac。** Covey 可以在其他应用里点击和输入。每个应用单独批准，随时可以停止。

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/approve-zh-CN-dark.webp">
        <img src="docs/images/approve-zh-CN-light.webp" alt="运行命令之前的批准请求">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/covey-zh-CN-dark.webp">
        <img src="docs/images/covey-zh-CN-light.webp" alt="Covey 把会议记录整理成行动项表格">
      </picture>
    </td>
  </tr>
  <tr>
    <td>Corvo 模式用于构建和写代码。图中的命令正在等你批准。</td>
    <td>Covey 模式用于聊天和日常工作。在侧栏顶部切换模式。</td>
  </tr>
</table>

<sub>截图是真实界面，对话内容为示例。</sub>

## 在哪里用

| | 功能 | 要求 |
|---|---|---|
| **桌面端** | 完整功能：聊天、文件、终端、浏览器、自动化 | macOS 13 及以上（Apple 芯片或 Intel），或 64 位 Windows 10、11 |
| **iPhone 和 iPad** | 使用官方模型聊天、语音输入、图片和文件、图像生成 | iOS 或 iPadOS 26。中国大陆 App Store 暂未上架 |
| **网页版** | 在浏览器里聊天，无需安装 | 较新的浏览器 |
| **命令行** | 在终端里使用同一个引擎 | Node.js，从本仓库运行 |

使用同一个账号，套餐和额度会在各设备间保持一致。聊天记录只保存在各自的设备上。

Windows 安装包暂未签名，命令沙箱和电脑操作功能也暂不支持 Windows，详见 [Windows 版说明](https://cogniticteam.com/products/tora/#windows)。

## 从源码运行

需要 Git 和 [Node.js 24](https://nodejs.org/)。

```bash
git clone https://github.com/CogniticTeam/CoveyAI.git
cd CoveyAI
npm ci
npm ci --prefix packages/desktop/frontend
npm run build:ui -w @tora/desktop
npm start
```

第一次运行 `npm start` 会下载 Electron，可能需要几分钟。桌面端打开后需要登录 Covey 账号。

### 命令行

命令行不需要 Covey 账号。配置向导会询问模型服务并测试连接：

```bash
npm run covey -- config
npm run covey
```

要在其他项目里使用，请在那个文件夹里运行入口文件：

```bash
cd /path/to/your/project
node /path/to/CoveyAI/packages/cli/src/index.js
```

> [!WARNING]
> 交互式会话在修改文件或运行命令前会先问你。`npm run covey -- "修好测试"` 这样的一次性任务默认**不会**询问。加上 `--permission explore` 可以限制为只读。

更多命令和设置见[命令行指南](docs/guide/cli.zh-CN.md)。

### iPhone 和 iPad

需要一台装有 Xcode 27.1 或更高版本的 Mac。

```bash
bash ios/prepare-qq-sdk.sh
open ios/Covey.xcodeproj
```

第一条命令下载 QQ 登录 SDK，并用固定的校验值核对。然后在 Xcode 里选择模拟器，运行 `Covey` scheme。

## 架构

桌面端会在你的电脑上启动一个小型服务，只能通过 `127.0.0.1` 访问。智能体引擎在这个服务里运行，界面与它通信。使用自定义模型时，请求从你的电脑直接发往该模型服务；使用官方模型时，请求经过 Covey 账号服务。

| 目录 | 内容 |
|---|---|
| [`packages/core`](packages/core) | 智能体引擎：模型协议、工具、权限、上下文、检查点。没有 npm 依赖 |
| [`packages/desktop`](packages/desktop) | Electron 应用，界面在 `frontend`，使用 React 和 Vite |
| [`packages/cli`](packages/cli) | 命令行 |
| [`packages/auth-worker`](packages/auth-worker) | 账号服务：登录、套餐、官方模型。线上运行的是更新的版本，不包含在这里 |
| [`ios`](ios) | SwiftUI 应用 |
| [`scripts`](scripts) | 测试、检查和打包 |
| [`docs`](docs) | 使用指南和设计说明 |

官网和网页版聊天界面单独维护，不在本仓库中。

**关于 `tora` 这个名字。** Covey 以前叫 Tora。`@tora/core` 等包名、`~/.tora` 数据目录、`TORA_*` 环境变量和 `TORA.md` 沿用旧名，已有的安装和数据才能继续使用。

## 文档

- [命令行指南](docs/guide/cli.zh-CN.md)：配置、命令、权限
- [扩展 Covey](docs/guide/extending.zh-CN.md)：项目指令、斜杠命令、钩子、MCP、自定义工具、语言服务
- [插件](docs/desktop-plugins.md)：安装和编写插件
- [iOS 说明](ios/README.md)：行为、测试和限制

## 帮助与反馈

- **使用问题**：[Discussions](https://github.com/CogniticTeam/CoveyAI/discussions)
- **报告故障、提出建议**：[提交 Issue](https://github.com/CogniticTeam/CoveyAI/issues/new/choose)
- **账号和订阅**：[support@cogniticteam.com](mailto:support@cogniticteam.com)
- **服务状态**：[api.cogniticteam.com](https://api.cogniticteam.com/)

想贡献代码或文档，请先阅读[贡献指南](CONTRIBUTING.zh-CN.md)。

## 报告安全问题

请不要公开提交 Issue。发邮件到 [support@cogniticteam.com](mailto:support@cogniticteam.com)，主题注明“安全”，写明受影响的版本和复现步骤。请不要附上密码、密钥或他人的数据。

## 致谢

桌面端界面最初复制自 [AgentScope](https://github.com/agentscope-ai/agentscope) 的网页界面，该项目采用 Apache-2.0 许可证。

## 许可证

本仓库采用 [GNU Affero General Public License v3.0](LICENSE)。
