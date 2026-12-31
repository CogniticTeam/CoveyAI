# Covey iOS

原生 SwiftUI 纯聊天应用，最低 iOS 18，支持 iPhone/iPad。iOS 26 起使用系统 Liquid Glass；iOS 18 的替代外观与能力差异集中在 `Covey/OlderSystems.swift`（磨砂材质、自绘底栏、无本地语音识别）。新代码用到 iOS 26 的接口时，从这里走，不要直接调用。展开态手机按实际窗口与系统状态区几何适配，不依赖机型名称，也不绘制假时钟或网络状态。不需要 Mac 互联。

## 本轮交互与功能

App 已加入与桌面对应的 15 项真实语言/地区选项，默认跟随系统，可在设置中切换并本地保存。输入区略增高，提示为“输入文字或按住说话”。详见 [本地化说明](LOCALIZATION.md)。

Covey 的桌面对话身份与通用原则已接入实际模型请求，移除文件修改、终端和仓库任务等说明；详见 [移动端 Covey 提示词](COVEY_PROMPT.md)。

移动端已接入原生语音录制、DeepSeek 云端转写及按模型能力开放的图片/视频/文件上传。模型选择器采用真实品牌图标，思考档位标为“思考强度”。格式限制、协议和验证边界见 [移动端媒体输入](MEDIA_INPUT.md) 与 [DeepSeek 服务接入](DEEPSEEK_SERVICES.md)。 双方互发语音消息的对话方式见 [以语音形式对话](VOICE_MESSAGES.md)。

- 首次启动侧栏关闭；普通窗口左侧 72pt、Duo 展开态左侧 96pt 内右拖打开，整个侧栏可左拖收起，展开态顶部工具栏也支持横拖。展开态手机与 iPad 打开后使用双栏，窄窗口使用抽屉。
- Duo 保留系统原生状态胶囊。iOS 27.1 起读取原生 Reserved Regions，按实际遮挡和所在栏计算顶栏避让；画布仍铺满，旋转后同时处理左侧系统区域。更早的系统保留安全区回退。
- iPhone Duo 折叠形态（iOS 27.1+ 公开 API，读取 `GeometryProxy.reservedRegions(kind: .division)`，不读取铰链）：书本式半折叠时历史与聊天分居折痕两侧、无法收起；笔记本式半折叠时消息在折痕上方、输入框在下方，键盘使剩余空间不足时回退为普通布局；平放时恢复原布局。内屏横竖两个方向（951 / 669 pt）均为双栏，宽窗口默认显示历史并记住用户的收起选择；外屏、分屏半宽窗口使用抽屉。
- 折叠连续性：会话、草稿、附件、模型和生成任务都由 App 级 `AppModel` 持有，布局变化不会重发请求；输入框在视图重建时恢复光标与选区，窗口换屏时系统结束的编辑会恢复；窗口宽度变化时以顶部段落为锚点保持阅读位置。外接键盘 Shift-Return 换行。可从其他 App 拖入已支持类型的图片和文件。
- 多窗口：未启用独立多窗口。所有窗口共享同一个 `AppModel`（同一会话与草稿），实现每窗口独立状态需要拆分 AppModel，风险较高，暂不实施。
- 模型选择为统一的“全部模型”列表，使用“官方／自定义／ChatGPT”标签标注来源。
- 当前 App 窗口统一处理空白点击收键盘，覆盖聊天、登录、搜索、模型表单和弹层；输入框内的光标、文本选择、按钮与验证网页保持各自交互。模型选择位于输入框左下角，思考开关及档位位于模型选择器内，使用原生 Liquid Glass。
- 模型选择器内提供同风格的思考强度控制，模型按钮右侧为联网搜索；空草稿右侧为语音入口，文字或附件草稿切换为发送，附件入口位于其左侧。语音支持按住说话、松手转写发送和上滑取消，使用黑白波形反馈。顶栏的新对话与侧栏按钮同尺寸，设置入口位于侧栏。
- 使用原生 Liquid Glass、系统主题、页面动画和支持设备上的语义触感。减少动态设置下不强制页面动效；不支持振动的设备正常退化。
- 所有模型来源都要求已验证的 Covey 登录；登录/注册是全屏根流程，没有访客入口。
- 登录成功后，会话令牌与账号摘要保存在仅本机可用、关闭 iCloud 同步的系统 Keychain 中，不保存登录密码。下次打开会自动读取并静默确认有效性，成功后直接恢复聊天与本机历史，无需再次填写账号或验证码；模型目录加载不再阻塞启动页。设备锁定时等待系统受保护数据可用后恢复。主动退出或服务端确认登录失效会清除会话；暂时断网保留凭据，可重试恢复。
- 登录、注册、重置密码和发送验证码都不需要人机验证。
- 官方模型包括 DeepSeek 和 Claude，可选模型取决于套餐和地区；目录不可用或权限不足时显示真实错误，不替换成其他官方模型。
- 不再提供添加自定义模型的入口；以前添加的模型仍可使用。
- ChatGPT 账户接入包括设备码授权、取消、凭据刷新、真实模型目录、Responses 流式对话和断开连接。凭据按 Covey 身份隔离存于 Keychain，不托管到 Covey 云端。
- ChatGPT 订阅额度不是 API 余额。现有接入没有提供剩余额度查询，界面不伪造数值；实际可用性与限流由上游响应决定。

## 测试入口

在仓库根目录运行原生 Foundation 核心测试（需要 Xcode 工具链）：

```bash
bash ios/test-core.sh
```

此脚本直接编译实际服务、存储和布局策略源码并运行 XCTest，不启动模拟器，也不包含 SwiftUI 界面测试。测试数据和构建缓存位于 `$TMPDIR`，不会使用真实账号或修改用户聊天库。

原生触控回归（需要安装 iOS 模拟器运行时）：

```bash
python3 ios/test-interactions.py
```

脚本将当前 SwiftUI 源码复制到临时工程，以隔离账号、数据库和 HTTP fixture 运行。覆盖大范围横拖、历史纵向滚动、空白收键盘、复制、草稿保留和全部模型列表，截图保存在输出的 xcresult 中。测试 Host 不会进入正式 App；平板模拟器只用于验证展开态策略，不能替代 Duo 的系统状态胶囊真机验收。

登录恢复用例使用系统 Keychain，并在独立服务名和访问组内进行“登录→终止进程→重开→退出／会话失效”的回归。测试工程使用本地 ad-hoc 模拟器签名，不使用开发者证书或正式应用的 Keychain 访问组；登录 HTTP 仍由隔离响应提供，不访问真实账户。

后端与桌面回归使用 Node.js 24：

```bash
node --test packages/auth-worker/test/auth-passkeys.test.mjs packages/auth-worker/test/review-regressions.test.mjs packages/auth-worker/test/tochat.test.mjs
```

```bash
node --test packages/desktop/frontend/src/utils/authStore.test.mjs
```

`auth-passkeys.test.mjs` 回归旧 Worker 的路由与存量数据保护。线上的通行密钥接口见 `packages/auth-worker/regional-layers/passkeys/README.md`；App 端实现在 `Covey/Passkeys.swift`，与 Desktop 共用 `cogniticteam.com` 的通行密钥。

## 已进行的验证与明确限制

本轮本地验证包括：

- Native 核心测试：登录门槛、身份隔离、持久化、服务商、ChatGPT 授权与刷新、SSE、侧栏拖动、窗口布局、取消、图片存储、并发登录恢复，以及媒体输入能力、真实附件内容编码和语音网关契约等。当前测试数量以 `test-core.sh` 的执行结果为准。
- Worker 测试：登录/注册、验证码用途及重放保护、限流、旧数据库、停用 Passkey 路由等。
- 桌面认证 10 项测试：完整凭据提交、IPC 调用者校验、取消/换号/卸载竞态，以及成功动画期间凭据失效不能放行工作区。
- 桌面 TypeScript 检查和 Vite 构建；使用真实桌面页面与真实 Worker 路由的隔离本地预览完成密码登录、退出、邮箱注册、OTP 提交及账号设置检查。测试数据库在内存，邮件边界使用本地邮箱 fixture，不发送真实邮件。该 fixture 不提供账号实时通知 Durable Object，通知 WebSocket 会重连失败；这部分不作为已通过的桌面端到端验证。
- 全部 Swift 源码语法检查；窗口探针、液态玻璃、触感和弹层 API 使用真实 iOS SDK 作类型检查。

2026-12-22 在 Xcode 27.3 / iOS 27.2 的 iPhone Duo 模拟器上实测外屏、内屏、书本式与笔记本式半折叠、右侧分屏、拼音输入中折叠、生成中 30 余次折叠（模型请求始终 1 次）。调试参数 `--window-geometry-metrics` 打印窗口与折痕区域，`python3 ios/test-interactions.py --build-only` 只构建隔离测试 Host 以便手动启动，`--docked-history-default` 使用正式的双栏默认值。

**这些结果不等于 Duo 真机验收。** 2026-11-14 收尾时已恢复完整 iOS 模拟器构建，并增加上述 XCTest UI 交互回归；本机运行时为 iOS 26.5，Duo 的 iOS 27.1 保留区域分支目前经过 SDK 编译和几何策略测试，仍需在 Duo 设备或对应运行时确认系统胶囊、旋转和分屏效果。

ChatGPT 的真实个人账户授权、服务在目标网络上的可达性和实际推理尚未联调；契约测试只替代外部 HTTP 响应，不能保证上游接受任意客户端或所有订阅均可用。

## 发布边界

- 配套 Worker 保留已有验证码池、账号会话与凭据表，不通过删库实现功能退役。
- 桌面登录现在使用完整 profile 提交的专用 IPC。主进程、preload 与前端必须配套发布；不能仅把新前端热更到不提供此接口的旧壳层。
- 官方服务地址仍作为旧配置/历史 owner 的一部分读取；隐藏编辑入口不会迁移、合并或删除旧服务的聊天记录。

## 测量流畅度

`InteractionTests/PerformanceBench.swift` 在隔离测试 Host 里驱动真实界面（侧边栏、打字、切换页面、滚动、一段长回复），输出每一帧占用主线程的时间。先构建 Release Host 并安装，再连着控制台启动：

```sh
python3 ios/test-interactions.py --build-only --configuration Release --destination 'platform=iOS Simulator,name=iPhone 18 Pro'
xcrun simctl launch --console booted com.cogniticteam.tora.interactionhost --bench --images-fixture --template-samples
```

加上 `--bench-dictation` 只测小麦克风录音：宿主打开长对话后等待，由人或工具点麦克风，测 6 秒后再点取消。

只适合在同一台电脑上先后对比两个版本，`minstr`（执行的指令数）受电脑忙闲影响最小。模拟器按 60 Hz 刷新，不能说明真机的 120 Hz；真机 120 Hz 时每帧只有 8.3 毫秒。
