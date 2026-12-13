# Covey Desktop 系统权限

Covey 只申请它真正用到的权限。首次打开（登录后）会弹出一个简短的引导，说明用途，用户点「继续」后依次弹出系统请求；
点「以后再说」也会记下，不再弹。之后在 **设置 → 通用 → 权限** 查看每项状态，并一键允许或打开对应的系统设置页。

| 权限 | 平台 | 用在哪里 | 能否由应用弹窗请求 | 做法 |
| --- | --- | --- | --- | --- |
| 通知 | macOS | 任务完成 / 失败 / 需要处理、账户消息 | 能（UNUserNotificationCenter，原生插件 `covey_permissions.node`） | 首启引导里请求；拒绝后只给「打开系统设置」 |
| 麦克风 | macOS | 语音输入 | 能（`systemPreferences.askForMediaAccess`） | 首启引导里请求（可取消勾选）；用语音输入时也会按需请求 |
| 辅助功能 | macOS | 让 Covey 操作电脑（Computer 工具：合成鼠标键盘、读窗口） | 不能。系统只弹一次提示，开关必须由用户在系统设置里打开 | 只在设置里列出；按钮触发系统提示并打开「隐私与安全性 → 辅助功能」 |
| 屏幕录制 | macOS | Computer 工具截屏 | 不能。`CGRequestScreenCaptureAccess` 只弹一次提示 | 同上，打开「隐私与安全性 → 屏幕与系统录音」 |
| 通知、麦克风 | Windows | 同上 | 不能（Windows 没有请求接口，一般默认开启） | 只在设置里列出，打开 `ms-settings:` 对应页 |

不在列表里的：文稿 / 桌面 / 下载等文件夹由 macOS 在 Covey 第一次读取时自动询问，应用无法提前请求；
完全磁盘访问、摄像头、定位、开机启动都没有用到，不申请。

打包版的 `entitlements.mac.plist` 必须带 `com.apple.security.device.audio-input`：开启 hardened runtime 后，
没有它系统会直接拒绝麦克风、不弹窗。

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
   ```
   通知没有 `tccutil` 项：在 系统设置 → 通知 里找到 Covey，右键或选中后删除（或卸载后重装）即可回到「尚未询问」。
2. 带参数启动，让引导重新出现一次：
   ```bash
   open -a Covey --args --covey-reset-permission-onboarding
   ```
3. 登录后：约 1 秒后出现「让 Covey 及时提醒你」。点「继续」→ 先弹「“Covey”想给你发送通知」，选择后再弹麦克风请求。
4. 打开 设置 → 通用 → 权限：通知 / 麦克风显示「已允许」或「未允许」；拒绝过的按钮是「打开系统设置」。
5. 点「辅助功能」的按钮：第一次会出现系统提示，同时打开 隐私与安全性 → 辅助功能。打开 Covey 的开关后切回 Covey，状态自动变为「已允许」。
6. 屏幕录制同上。
7. 重启 Covey：引导不再出现。

开发版（`npm start`）把上面命令里的 `com.cocode.desktop` 换成 `com.github.Electron`。

## 测试

- `node --test packages/desktop/test/permissions.test.mjs`：主进程状态、请求、拒绝后不重复弹窗、只打开固定设置页。
- `node --test scripts/test-permissions-logic.mjs`：引导判定、依次请求、设置按钮。
- `npm run test:ui:permissions`：无头 Chrome，假权限桥，中英文浅深色（`TORA_SCREENSHOT_DIR` 保存截图）。
