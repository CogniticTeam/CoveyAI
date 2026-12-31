[简体中文](#covey-desktop-v121) · [English](#english)

# Covey Desktop v1.2.1

- 新增“项目”。写下目标，关联文件夹，Covey 会把较大的事分给多个线程同时进行，并在项目对话里汇报结果。线程默认在文件夹的副本里工作，改动放回原文件夹前会按你设置的权限确认，最近一次放入可以撤销。项目里的线程共享记忆和文件。
- 更新不再强制。有新版本时，侧栏账号上方会出现下载按钮，下载和重启都由你决定。重启会中断任务或命令时，Covey 会先问你。
- 服务器、较长的构建和测试可以在后台继续运行，输入框上方能看到它们，也可以随时停止。退出 Covey 时它们会一起结束。
- 子代理可以在后台工作，主任务不用等它们。
- 在 macOS 上，沙箱里的命令需要联网时会单独询问，可以只允许这一次，也可以在这段对话里一直允许。
- 长任务更稳定：对话很长时会先整理再继续；回答中途断开会自动接着写；计划有进展时，任务不会因为步数上限停下。使用自己的 API Key 时，自动接着写会产生新的请求，由你的服务商计费。
- 创建和更新计划不再需要确认。
- 模型超过 3 分钟没有新内容时，Covey 会提示你，你可以停下后继续。
- “清空所有会话”只删除对话。API Key、技能、登录状态和设置都会保留，项目里的对话也会保留。
- 你在设置里保存的 API Key 如果出现在工具结果中，会自动遮住。
- 使用官方 DeepSeek 模型时，如果在同一段对话里连续 4 次（原为 7 次）或累计 10 次辱骂 AI，这段对话会关闭。历史仍可查看和导出，账号和其他对话不受影响。
- 跨年倒计时和零点祝福。

macOS 通用安装包支持 macOS 13 及以上版本，适用于 Apple 芯片和 Intel 芯片，已通过 Developer ID 签名和 Apple 公证。Windows 提供未签名的 x64 安装包，使用 Bash 工具需安装 Git for Windows。已安装 1.1.4 及以上版本的用户可以在应用内直接更新；1.1.3 及更早版本请从官网下载安装一次。

[官网下载](https://cogniticteam.com/products/tora/#download)

## English

- New: Projects. Write down a goal and link your folders, and Covey splits larger work into threads that run side by side and reports back in the project's chat. Threads work in a copy of the folder by default. Changes go back to the original folder under the permissions you chose, and the latest one can be undone. Threads in a project share memory and files.
- Updates are no longer forced. When there is a new version, a download button appears above your account in the sidebar. You decide when to download and when to restart, and Covey asks first if a restart would interrupt tasks or commands.
- Servers, long builds and tests can keep running in the background. You can see them above the composer and stop them at any time. They end when you quit Covey.
- Sub-agents can work in the background while the main task goes on.
- On macOS, a sandboxed command that needs the network now asks for it separately. You can allow it once or for the whole conversation.
- Long tasks are more reliable: very long conversations are condensed before going on, a reply that breaks off continues by itself, and a task no longer stops at the step limit while its plan is moving forward. With your own API key, continuing a reply sends a new request that your provider bills.
- Creating and updating a plan no longer needs a confirmation.
- If a model sends nothing new for 3 minutes, Covey tells you, and you can stop and go on.
- "Clear all sessions" now deletes conversations only. API keys, skills, sign-ins and settings are kept, and so are conversations inside projects.
- API keys saved in your settings are now masked when they appear in tool results.
- With the official DeepSeek models, a conversation closes after 4 abusive messages to the AI in a row (previously 7) or 10 in total. Its history can still be read and exported, and your account and other conversations are not affected.
- A New Year countdown and a greeting at midnight.

The universal macOS installer supports macOS 13 or later on Apple silicon and Intel, and is signed with Developer ID and notarized by Apple. The Windows x64 installer is unsigned. Bash tools require Git for Windows. If you have 1.1.4 or later, update from within the app; from 1.1.3 or earlier, download and install this version from the website once.

[Download from the official website](https://cogniticteam.com/products/tora/#download)
