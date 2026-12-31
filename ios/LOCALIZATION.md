# App 语言与输入区

应用提供 9 种语言，即联合国的六种官方语言：英语（美国、英国）、简体中文、繁体中文（中国香港、中国台湾）、阿拉伯语、法语、俄语、西班牙语。2026-12-29 前另有 29 种，已移除。从“设置 → 通用 → 语言”进入 iOS 的 App 设置选择语言（`UIPrefersShowingLanguageSettings` 让只有一种首选语言的手机也显示这一项）。手机的语言不在其中时，用系统偏好列表里下一种支持的语言，都没有就用美式英语；单条缺失的文案也回退到英语。

es 采用通用西班牙语；地区不同的同一语言共用一套。阿拉伯语从右到左：内容左右对换，页头和历史侧栏保持原位（既有设计）；译文以拉丁字母开头时前面加 U+200F，否则整句会按从左到右排列。

界面文本、运行时错误、无障碍标签及相机/麦克风权限说明使用静态本地资源，不在使用时调用翻译服务。聊天正文、会话标题、用户起的模型名称和提供方诊断保留原文。系统键盘和相机的系统界面继续由 iOS 的语言偏好控制。

输入区文字与按住说话区域最小高度由 44 pt 提高为 52 pt，中文提示为“输入文字或按住说话”。其他语言使用等义短提示，单行缩放以适应小屏幕。切换语言不重建聊天根视图，也不清空草稿。

月份、时间和插值数字使用界面语言，数字一律写作 0–9（`AppLanguage.locale`）。验证码将 Unicode 十进制数字规范为接口要求的 ASCII 六位数字。

`L10n` 使用带位置编号的参数，保留用户输入原文并阻止把参数内容再次当作格式指令。支持语言与资源路径定义在 `Services/AppLanguage.swift`；`Resources/*.lproj/Localizable.strings` 和 `InfoPlist.strings` 为实际随 App 发布的翻译表。

### 复数

带数量的文案在表里可以有额外写法：`原键#one` 和 `原键#few`，由 `AppLanguage.pluralForm` 按 Unicode CLDR 规则选择，没有时用原键的文字。只有 `Int` 参数参与判断；一条文案里取第一个整数。俄语必须两种都有，原键写 5、11、20 这类数量的形式。阿拉伯语只有 `#few`（3–10）。

### 其他表

- `ImageIdeas.strings`：灵感图片的标题和提示词，只有阿、西、法、俄有；中英文仍在 `ImageIdeas.json`。服务端的模板列表只有中英文，其他语言改用 App 自带的同名译文。
- `MathSpeech.strings`：朗读公式的用词，只有阿、西、法、俄有；中英文仍在 `MathSpeech.swift`。
- `CoveyWidgets`、`CoveyShare` 各有自己的表，每种语言都要齐。

### 不翻译的内容

协议与隐私政策全文（网页）、服务端下发的文字（公告、客服消息、模型目录名称等）、给模型的系统提示、通行密钥网页。消息中心可以译成的语言由服务端随消息列表给出（`translationLanguages`），没有给出时用 `AppModel.inboxLanguages` 里原有的 12 种。

## 维护

Google 登录资源包在签名前同步裁剪到 App 支持的语言。更新 GoogleSignIn SDK 时，按实际资源路径同步更新 ios/scripts/google-signin-localizations.xcfilelist。

- `localization-manifest.json` 记录静态源文案、上下文和特意不本地化的协议/系统提示文本。
- `python3 ios/scripts/check-localizations.py` 检查全部翻译的完整性、格式参数、复数、权限文本、小组件、分享扩展和快捷指令及 Swift 调用的键。SwiftSyntax 来自现有 Xcode 工具链，无额外解析器依赖。
- 清单中标有 `"retired": true` 的文案已没有代码使用，阿、西、法、俄不含这些键。重新使用时要去掉标记并补齐译文，检查脚本会提示。
- `python3 ios/scripts/translate-localizations.py --locale en-GB` 只用于最早的 5 套表：优先复用桌面译文，再补齐该语言缺失的移动端条目。仅用于开发时生成静态资源，需要已有 DeepSeek 凭证；App 运行时不使用此脚本。
- `thinking.off` 区分“关闭思考”状态与“关闭窗口”操作，避免把 Off 翻译为 Close。

源文案新增后，必须更新清单、翻译表并运行检查，不能依赖中文硬编码作为其他语言的正常回退。
