# 界面字体

2026-12-24 由用户选定：中文 IBM Plex Sans SC / TC，英文 Instrument Sans，代码 JetBrains Mono。均为 SIL OFL 1.1，许可证在 `packages/desktop/frontend/public/licenses/`，随应用打包。

| 位置 | 作用 |
|---|---|
| `packages/desktop/frontend/src/styles/fonts.css` | Desktop 字体栈的唯一定义处，只由 `main.tsx` 引入 |
| `packages/desktop/frontend/public/fonts/` | 生成的 woff2 分包和 `fonts.css`，不要手改 |
| `scripts/fonts/build-ui-fonts.py` | 从官方原始文件重新生成，地址和校验值在 `sources.json` |
| `scripts/test-ui-fonts.mjs` | `npm run test:ui:fonts` |

规则：

- 界面用 `font-sans`，代码、命令、路径、密钥和配置用 `font-code`。`font-mono` 是历史类名，等同界面字体。
- 字母和数字用英文字体，汉字和全角标点用中文字体。中文界面的破折号、省略号跟随中文，弯引号跟随英文。
- 繁体界面优先用繁体字形（香港也用台湾字形，IBM Plex 没有单独的香港版）。
- 常用字各一个文件，生僻字按需加载。字体没有的字、表情和符号回退到系统字体。
- IBM 保留了字体名 “Plex”，子集属于修改版，内部字体名必须是 Covey Han。

## 只用于 Desktop

2026-12-24 用户决定：新字体只接入 Desktop，iOS、网页聊天和官网保持原来的字体。

`/tochat` 与 Desktop 共用组件和 `index.css`，所以字体栈只由 Desktop 的 `main.tsx` 引入。不要把 `styles/fonts.css` 移进 `index.css`。
