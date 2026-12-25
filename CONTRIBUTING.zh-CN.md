# 参与 Covey 开发

[English](CONTRIBUTING.md) · **简体中文**

欢迎报告故障、改进文档、贡献代码，中文或英文都可以。如果是较大的功能或架构调整，请先[提交 Issue](https://github.com/CogniticTeam/CoveyAI/issues/new/choose)，一起确定做法。

- [报告问题](#报告问题)
- [准备环境](#准备环境)
- [了解目录](#了解目录)
- [修改代码](#修改代码)
- [检查改动](#检查改动)
- [提交 Pull Request](#提交-pull-request)

## 报告问题

先搜索已有的 Issue，再使用 [Issue 表单](https://github.com/CogniticTeam/CoveyAI/issues/new/choose)。请写明 Covey 版本、操作系统、操作步骤、你期待的结果和实际结果。更多要求见 [Issues 提交注意事项](.github/ISSUE_GUIDELINES.md)。使用方面的问题请到 [Discussions](https://github.com/CogniticTeam/CoveyAI/discussions)。

发布截图和日志之前，请去掉 API Key、令牌、邮箱和私人对话。

**安全问题请私下报告。** 不要公开提交 Issue。发邮件到 [support@cogniticteam.com](mailto:support@cogniticteam.com)，主题注明“安全”，写明受影响的版本和复现步骤。

## 准备环境

需要：

- Git
- [Node.js 24](https://nodejs.org/) 和 npm，与 CI 使用的版本一致
- Google Chrome 或 Chromium，仅界面测试需要
- 装有 Xcode 27.1 或更高版本的 Mac，仅 iOS 应用需要

先在 GitHub 上 fork 本仓库，再克隆你的 fork：

```bash
git clone https://github.com/<your-name>/CoveyAI.git
cd CoveyAI
npm ci
npm ci --prefix packages/desktop/frontend
npm run build:ui -w @tora/desktop
```

界面有自己的 `package-lock.json`，所以要单独运行一次 `npm ci`。

启动桌面端：

```bash
npm start
```

第一次启动会下载 Electron，打开后需要登录 Covey 账号。如果只想开发引擎、不登录账号，可以使用命令行：

```bash
npm run covey -- --help
```

Covey 的数据保存在 `~/.tora`。开发时如果不想动到自己的数据，把 `TORA_HOME` 指向另一个文件夹。在 macOS 或 Linux 的终端里：

```bash
TORA_HOME="$PWD/.tmp/tora" npm run covey
```

不需要 Apple 签名或公证凭据，安装包由维护者构建。

## 了解目录

| 目录 | 内容 | 测试 |
|---|---|---|
| `packages/core` | 智能体引擎、模型协议、工具、本地服务 | `packages/core/test` |
| `packages/cli` | 命令行 | `packages/cli/test` |
| `packages/desktop` | Electron 主进程 | `packages/desktop/test` |
| `packages/desktop/frontend` | React 界面 | `scripts/test-*-ui.mjs` |
| `packages/auth-worker` | 账号服务 | `packages/auth-worker/test` |
| `ios` | SwiftUI 应用 | `ios/Tests`、`ios/InteractionTests` |

`packages/core` 和 `packages/cli` 没有 npm 依赖，请保持这一点。在其他地方新增依赖时，请在 Pull Request 里说明理由。

带有 `tora` 的名称来自产品的旧名。数据目录、包名、环境变量和应用标识都依赖它们，请不要改名。

## 修改代码

1. 从最新的 `main` 创建分支。分支名简短并带前缀，例如 `fix/session-search`、`feat/export-pdf`、`docs/cli-guide`。
2. 每个分支只解决一个问题，不要夹带无关的格式调整和重构。
3. 修复故障或新增行为时，请补上测试。
4. 提交信息先用一句短话说明改了什么，例如 `Keep the draft when a session is reopened`。

### 界面文案

用户能看到的每一处文字，都需要简体中文、繁体中文和英文。文件位于 `packages/desktop/frontend/src/i18n/locales`：

- `zh.json`、`zh-TW.json` 和 `en.json` 是完整文案，新增的键要同时加到这三个文件。
- `zh-HK.json` 和 `en-GB.json` 只保存与 `zh-TW.json`、`en.json` 不同的条目。

系统菜单和通知使用 `packages/desktop/native-locales.json`。iOS 请按照 [ios/LOCALIZATION.md](ios/LOCALIZATION.md) 操作。

### 界面改动

优先使用已有组件，并检查浅色模式、深色模式和窄窗口。请在 Pull Request 里附上修改前后的截图，使用示例数据，不要出现真实账号或对话。

### 在 macOS 上启动 Electron 的测试

必须加上 `--use-mock-keychain`，保留真实的 `HOME`，并用 `TORA_HOME` 和 `--user-data-dir` 隔离数据。如果 `HOME` 指向临时文件夹，macOS 会找不到登录钥匙串，并提示重置。万一看到“Keychain Not Found”，请点 **Cancel**，不要点 **Reset**。

## 检查改动

每次修改代码后都要运行：

```bash
npm test
npm run build:ui -w @tora/desktop
npm run lint
npm run verify:secrets
```

`npm test` 覆盖引擎、命令行和桌面端逻辑。它使用临时文件夹和模拟的模型服务，不需要 API Key。在 Linux 上请先安装 `bubblewrap`，命令沙箱的测试会用到。`build:ui` 同时会做 TypeScript 类型检查。`lint` 目前会报出界面代码里的一些已有问题，请与 `main` 对比，不要新增问题。

再按改动内容运行：

| 改动 | 命令 |
|---|---|
| 界面文案 | `node --test scripts/test-multilingual.mjs scripts/test-traditional-language.mjs` |
| 聊天输入、语言选择、任务显示 | `npm run test:ui:critical` |
| 界面的其他部分 | 对应的 `npm run test:ui:…` 脚本，运行 `npm run` 可列出全部 |
| 界面打包体积 | `npm run test:bundle` |
| 模型协议 | `npm run test:providers` |
| 桌面端导航和窗口安全 | `npm run test:desktop-security` |
| 账号服务 | `npm run test:worker` |
| iOS 逻辑 | `bash ios/test-core.sh` |

运行界面测试之前请先构建界面。测试会在后台使用 Chrome，如果 Chrome 不在常见位置，请设置 `TORA_CHROME_PATH`。

修改文档时，请确认链接有效，并实际运行过文中的命令。README 有英文、简体中文和繁体中文三份，请一起更新。如果只能写其中一种，请在 Pull Request 里说明。

## 提交 Pull Request

把分支推送到你的 fork，然后向 `main` 提交 Pull Request。说明中请写清楚：

- **原因**：为什么需要这项改动，有相关 Issue 请附上链接
- **变化**：哪些行为和以前不同
- **验证**：运行了哪些命令，哪些情况没能测试
- **截图**：界面改动必须附上
- **兼容性**：如果改动了存储的数据、设置或 API，说明已有数据会怎样

维护者会审查改动，可能会请你调整。请用新的提交来修改，方便对照审查。

### 不要提交的内容

API Key、密码、令牌、`.env` 或 `.dev.vars` 文件、用户数据、`node_modules`、构建产物和安装包。安装一次本地钩子，就能在每次提交前自动扫描凭据：

```bash
npm run hooks:secret-scan
```

如果凭据已经进入提交，请立即撤销它。在之后的提交里删除，并不能让它重新变得安全。

## 许可证

本仓库采用 [AGPL-3.0](LICENSE)。

合并你的第一个 Pull Request 之前，请先阅读[贡献者授权协议](CLA.zh-CN.md)，并在 Pull Request 中发表以下评论：

> I have read the Covey Contributor License Agreement and I agree to it.

作品仍归你所有。协议也允许项目以后用其他许可证发布你的贡献，包括专有许可证。只需要同意一次。
