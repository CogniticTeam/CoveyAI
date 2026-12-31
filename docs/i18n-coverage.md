# 每种语言用在哪里

2026-12-29 起除中文和英文外有阿、西、法、俄四种，在下面每一处都有，条数按一种语言计。界面词条少量按复数形式增加，所以各语言略有不同。

## Desktop 与网页版（同一套界面）

| 位置 | 条数 | 词条 | 网页版 |
|---|---|---|---|
| 登录、注册、通行密钥、账户限制与申诉 | 187 | `authFlow` `enforcement` | 有 |
| 设置（通用、外观、账户、记忆、高级、关于） | 325 | `settings` | 有，少几项电脑功能 |
| 提醒、快捷键、按住说话、合盖运行、权限、操作电脑 | 120 | `alertSettings` `quickAccess` `pushToTalk` `power` `permissions` `computerAccess` `computerOverlay` | 只有提醒 |
| 订阅、付款、额度、里程碑、赞助者 | 193 | `subscription` `quotaSettings` `usageMilestone` `sponsors` | 有 |
| 模型与密钥 | 163 | `modelSection` `llm-select` `codex` `credential` | 只有 DeepSeek |
| 聊天页：欢迎语、输入框、队列、附件、语音、临时对话、确认卡 | 258 | `chat` `textInput` `messageQueue` `attachments` `voice` `temporaryChat` `confirmCard` `permission-mode` `workspaceMode` `applicationModes` 等 | 有 |
| 回答：操作行、失败原因、工具过程、深度研究、代码块 | 350 | `messageBubble` `tool` `research` `markdown` | 有 |
| 图片：生成、浏览、36 个灵感的标题和描述 | 218 | `images` | 有 |
| 侧边面板：改动、检查点、钩子、终端、浏览器、预览、任务 | 277 | `review` `panel` `livePreview` `browserPanel` `checkpointPanel` `hooksPanel` `terminalPanel` 等 | 没有浏览器和终端 |
| 技能、插件、MCP、集成 | 244 | `skill` `desktopPlugins` `integrations` `discovery` `mcp` | 有技能 |
| 自动化 | 57 | `schedule` | 有 |
| 知识库 | 101 | `knowledge` 等 | 没有 |
| 搜索、分享、导出、导入、账户消息、Office 文件 | 163 | `conversationSearch` `shareLinks` `conversationExport` `sessionImport` `inbox` `officeFile` | 没有导入 |
| 更新、更新说明的外框、语言选择、连接服务、通用按钮 | 149 | `appUpdate` `releaseNotes` `languageDialog` `setup` `common` 等 | 部分 |

只在 Desktop 主进程里显示（`packages/desktop/native-texts/`）：菜单、托盘、对话框和地区提示 62 条，macOS 权限引导 33 条，操作电脑的浮层 27 条，系统通知 57 条（网页版的通知也用这一份），合盖运行的密码提示 2 条。网页版自己另有 19 条（启动失败、断网、读取文件失败）。

## iOS

应用界面 1,233 条、图片灵感 48 条、公式朗读 60 条、Siri 快捷指令 5 条、系统权限说明 3 条、分享扩展 21 条、小组件 13 条。

## 官网

所有公开页面共 546 条。

## 各处都还不是这些语言的文字

- 服务端发来的：邮件、账户消息、接口错误、浏览器里的登录结果页、付款页。显示英文（账户消息按原文）。
- Desktop 更新说明；官网的研究文章正文、更新日志、AI 模型使用准则和四份协议。显示英文。
- 内核的错误详情用中文写成。中文界面照原文显示；其他语言显示一句对应的译文，后面附上模型服务自己的原话（`lib/plainError.ts`）。
- 交给模型看的说明，以及深度研究报告里的“来源”“未标注来源”（中、日、英三种）。
- macOS 自己画的按钮，以及“允许使用麦克风”的说明。

## 校对情况

西、法、俄由另一名校对者通读改正过；阿拉伯语由译者自己通读。都没有经过母语者确认。
