# 随时唤起 Covey（全局快捷键 + 菜单栏 / 托盘图标）

实现：`packages/desktop/quick-access.js`（主进程）、`frontend/src/components/settings/QuickAccessSection.tsx`（设置 → 通用 → 随时唤起）。
快捷提问的小窗口是另一个快捷键，见 `docs/desktop-quick-ask.md`。
设置保存在 `userData/quick-access.json`：`{ shortcutEnabled, shortcut, trayEnabled, askEnabled, askShortcut }`，默认 `CommandOrControl+Shift+Space`（macOS 是 ⌘⇧Space，Windows 是 Ctrl+Shift+Space），快捷键和图标默认都开。

行为：
- 按快捷键：显示主窗口并新建对话（与菜单“新任务”相同）；Covey 已在前台时再按一次会收起（macOS 隐藏应用；Windows 开着托盘时隐藏窗口，否则最小化）。
- 菜单栏 / 托盘菜单：新对话、快捷提问、显示 Covey、退出 Covey。Windows / Linux 单击图标显示窗口，右键出菜单。
- Windows / Linux 开着托盘图标时，关闭窗口不退出，从托盘或快捷键再打开；关掉图标后恢复原来的“关窗口即退出”。
- 冲突：`globalShortcut.register` 失败时提示“已被其他应用占用”，保留原来的快捷键，不保存新值。系统和常用组合（⌘Q、⌘Space、Alt+Tab、Alt+F4 等）直接拒绝。注意：macOS 不一定能察觉所有被其他应用占用的组合，此时注册会“成功”但按下去由先注册的应用响应。

## 手动验证（需要真实系统，自动测试覆盖不到）

1. `npm start` 启动后，菜单栏（macOS 右上角）/ 托盘（Windows 右下角）出现 Covey 线稿图标；macOS 深色和浅色菜单栏下颜色会自动跟着变。
2. 切到别的应用，按 ⌘⇧Space（Windows：Ctrl+Shift+Space）：Covey 出现在最前面，并打开新对话。再按一次：Covey 收起。
3. 点菜单栏图标 → “新对话”、“显示 Covey”、“退出 Covey” 各试一次。Windows 再试单击图标、关闭窗口后从托盘打开。
4. 设置 → 通用 → 随时唤起：点快捷键框，按一个被占用的组合（比如在装了 Alfred / Raycast 的 Mac 上按它们的快捷键），应看到红色提示且旧快捷键仍可用；按 ⌃⌥C 之类的组合，新快捷键立即生效；点 ↺ 恢复默认。
5. 关掉“全局快捷键”后按快捷键应无反应；关掉“在菜单栏显示图标”后图标立即消失。退出并重新打开 Covey，这些设置应保持。
6. 切换界面语言（中 / 英），托盘菜单文字跟着变。

npm start 运行的是 Electron.app，菜单栏图标的悬停提示仍是 Covey，但系统里显示的应用名可能是 Electron；打包版没有这个问题。
