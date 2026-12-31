# Covey Desktop 系统权限

Covey 只申请它真正用到的权限。首次打开（登录后）会弹出一个简短的引导，每项一行，点哪项就只请求哪项；
点「稍后」也会记下，不再弹。之后在 **设置 → 权限与隐私** 查看每项状态，并一键允许或打开对应的系统设置页。

| 权限 | 平台 | 用在哪里 | 能否由应用弹窗请求 | 做法 |
| --- | --- | --- | --- | --- |
| 通知 | macOS | 任务完成 / 失败 / 需要处理、账户消息 | 能（UNUserNotificationCenter，原生插件 `covey_permissions.node`） | 首启引导里请求；拒绝后只给「打开系统设置」 |
| 麦克风 | macOS | 语音输入 | 能（`systemPreferences.askForMediaAccess`） | 首启引导里请求；用语音输入时也会按需请求 |
| 辅助功能 | macOS | 授给电脑控制助手「Covey Computer Use」（没有助手的开发运行时授给 Covey）。让 Covey 操作电脑（Computer 工具：点击、输入、按键；工具用 `AXIsProcessTrusted` 检测，不发 Apple 事件）；快捷提问读取选中的文字 | 不能。系统只弹一次提示，开关必须由用户在系统设置里打开 | 见下面「电脑控制的引导」 |
| 屏幕录制 | macOS | 同样授给「Covey Computer Use」。Computer 工具截屏、快捷提问的「截图」 | 不能。`CGRequestScreenCaptureAccess` 只弹一次提示 | 同上 |
| 自动化 → System Events | macOS | Computer 工具的 windows / window_*（列出、聚焦、移动、调整窗口） | 能，但只有一次（`AEDeterminePermissionToAutomateTarget`，原生插件）；拒绝后只能去设置 | 只在设置里列出；没问过时弹系统窗，拒绝过就打开「隐私与安全性 → 自动化」 |
| 通知、麦克风 | Windows | 同上 | 不能（Windows 没有请求接口，一般默认开启） | 只在设置里列出，打开 `ms-settings:` 对应页 |

不在列表里的：文稿 / 桌面 / 下载等文件夹由 macOS 在 Covey 第一次读取时自动询问，应用无法提前请求；
完全磁盘访问、摄像头、定位、开机启动都没有用到，不申请。

打包版的 `entitlements.mac.plist` 必须带 `com.apple.security.device.audio-input`：开启 hardened runtime 后，
没有它系统会直接拒绝麦克风、不弹窗。同理必须带 `com.apple.security.automation.apple-events`，Info.plist 里要有
`NSAppleEventsUsageDescription`（package.json 的 `build.mac.extendInfo`），否则签名版拿不到「自动化」授权。

## 电脑控制的引导

「点击和输入」（辅助功能）和「查看屏幕」（屏幕录制）都开给独立签名的 **Covey Computer Use**，不是 Covey。
状态只有主进程一份（`packages/desktop/computer-access.js`），四处界面都读它：

- **首次引导**：「操作电脑」一行，点「设置」打开引导小窗。
- **对话里的权限卡**：Computer 工具缺权限时任务停在原处，输入框上方出现卡片；开好后任务自己继续。
  选「稍后」（或 10 分钟没人理）就放行任务，同一轮里不再问；停止任务时卡片一起消失。没有动画。
- **设置 → 权限与隐私 → 操作电脑**：两项状态、系统设置里对应的页名、「去开启」。
- **引导小窗**（`computer-permission-guide.js`）：停在系统设置旁边，一次展开一项；检测到开启后打勾、
  打开下一项的设置页，全部开好自动关闭。用户拖动过小窗就不再跟随。

### 助手为什么要拷到外面运行

安装包里的助手在 `Covey.app/Contents/Helpers`。从那里直接运行时，macOS 27.3 查「辅助功能」认助手自己，
查「屏幕录制」却把它算成外层的 Covey（tccd 日志：`kTCCServiceScreenCapture, from Sub:{com.cocode.desktop}`）。
系统设置里开的是「Covey Computer Use」，所以用户开了也永远查不到（v1.1.6、v1.1.7 都有这个问题）。
同一份签名程序放到任何 `.app` 外面，两项都认助手自己。

因此 `computer-helper-app.js` 在启动助手前把它原样拷到 `userData/computer-use/` 再运行：签名不变，已有授权继续有效；
内容变了或被删掉时自动补拷。套接字名带内容指纹，更新后不会连到还没退出的旧助手。

在运行的助手看不到录屏开关的变化（打开、关掉都是），所以另起一份 `--check-status` 读真实状态：
读到已打开就重启助手，读到已关掉就显示「已关闭」并重启助手。打开设置页、首次引导或切回 Covey 时都会核对一次。

| 状态 | 含义 | 界面给的下一步 |
| --- | --- | --- |
| `missing` | 没开启（macOS 不区分没问过和拒绝） | 打开系统设置；25 秒没变化自动展开「没有生效？」 |
| `waiting` | 已带用户到系统设置，正在等 | 「等待开启」，持续检查 3 分钟，小窗关掉也继续 |
| `revoked` | 以前开过，现在没了 | 提示已被关闭，重新开启 |
| `wrongApp` | 开给了 Covey | 提示改为开启 Covey Computer Use |
| `restarting` / `restart` | 开关已打开，助手要重启才生效 | 自动重启最多 2 次，仍不行给「重启」按钮 |
| `unavailable` | 检测失败：连续几次读不到助手 | 重启 |

系统设置里的页名、按钮名直接读系统设置自己的文案（系统语言）。macOS 27.3 起「辅助功能」页改为
「System & App Protection Override」，只能点「＋」添加：小窗改为写明两步，按钮会先拷贝助手路径。
引导只申请权限、打开设置页、提供拖拽和路径，开关始终由用户自己打开。

「以前开过」只记两个布尔值，在 `userData/computer-use/grants.json`（0600）。

## 开发运行的限制

`npm start` 运行的是 `node_modules/electron/dist/Electron.app`，macOS 按它的 bundle id `com.github.Electron` 记录权限，
所以系统弹窗和系统设置里显示的名字是 **Electron**，引导和设置里也会提示这一点。签名打包版的 bundle id 是
`com.cocode.desktop`，显示为 **Covey**。通知授权需要打包、签名的 .app：npm 装的 Electron.app 是临时签名（adhoc），macOS 对它的通知请求直接返回
`UNErrorDomain 1`（不允许），不弹窗、状态一直是「尚未询问」。界面会把这一点说明出来（结果 `devBuild`），
按钮也不再显示「允许」。原生插件不可用时通知状态显示「未知」。

从终端运行 `npm start` 时，macOS 把麦克风、辅助功能、屏幕录制记在启动它的终端 App 名下，
弹窗和系统设置里看到的可能是「终端」。

每次点击都有反馈：请求中按钮显示「正在请求…」；结束后在该项下面显示结果和下一步
（已允许 / 你拒绝了 / 系统没有弹窗 / 已打开系统设置 / 超时 …）。系统没有弹窗的项本次运行内改为「打开系统设置」，
请求最长等 2 分钟。

## 手动验证（签名打包版）

真实的系统弹窗无法自动化验证，按下面步骤手动试：

1. 先重置 Covey 的权限记录（打包版的 bundle id）：
   ```bash
   tccutil reset Microphone com.cocode.desktop
   tccutil reset Accessibility com.cocode.desktop
   tccutil reset ScreenCapture com.cocode.desktop
   tccutil reset AppleEvents com.cocode.desktop
   ```
   通知没有 `tccutil` 项：在 系统设置 → 通知 里找到 Covey，右键或选中后删除（或卸载后重装）即可回到「尚未询问」。
2. 带参数启动，让引导重新出现一次：
   ```bash
   open -a Covey --args --covey-reset-permission-onboarding
   ```
3. 登录后：约 1 秒后出现「系统权限」。逐行点「允许」，每次只弹一个系统请求。
4. 打开 设置 → 权限与隐私：通知 / 麦克风显示「已允许」或「未允许」；拒绝过的按钮是「打开系统设置」。
5. 让 Covey 操作电脑（例如「截一张屏」）：对话里出现权限卡，点「去开启」。小窗停在系统设置旁边；按提示打开「Covey Computer Use」，
   应自动打勾、进入「查看屏幕」并打开那一页；两项都开好后小窗关闭、任务自己继续。
6. 在系统设置里关掉其中一项，再让 Covey 操作电脑：权限卡应写「已关闭」。
6a. 点「自动化（System Events）」的按钮：弹出「“Covey”想要控制“System Events”」，允许后状态变为「已允许」；拒绝后再点会打开 隐私与安全性 → 自动化。
7. 重启 Covey：引导不再出现。

电脑控制助手在开发版里用 `npm --prefix packages/desktop run build:helper:dev` 构建的「Covey Computer Use Dev」（单独的 bundle id，
要单独授权一次）。macOS 每个 bundle id 只留一条授权，不分开的话，临时签名的开发版和正式版会互相顶掉授权：开关开着却读到未开启。

开发版（`npm start`）把上面命令里的 `com.cocode.desktop` 换成 `com.github.Electron`。

## 测试

- `node --test packages/desktop/test/permissions.test.mjs`：主进程状态、请求、拒绝后不重复弹窗、只打开固定设置页。
- `node --test packages/desktop/test/computer-access.test.mjs packages/desktop/test/computer-helper-app.test.mjs packages/desktop/test/computer-permission-guide.test.mjs`：电脑控制权限的状态判断、等待与放行、引导小窗。
- `node --test scripts/test-permissions-logic.mjs`：引导判定、设置按钮、各语言文案。
- `npm run test:ui:permissions`：无头 Chrome，模拟的权限状态；首次引导、设置、对话权限卡、引导小窗的每种状态，简中 / 繁中 / 英文、浅深色（`TORA_SCREENSHOT_DIR` 保存截图）。
