# 扩展 Covey

[English](extending.md) · **简体中文**

个人设置保存在 `~/.tora`，单个项目的设置保存在该项目的 `.tora` 文件夹里。

技能和插件在 Covey 桌面端管理。编写插件请看[插件说明](../desktop-plugins.md)。

## 项目指令

在项目里放一个 `TORA.md` 或 `AGENTS.md`，写明项目约定，Covey 会在每次任务开始时读取。它也会读取 `CLAUDE.md`、`.cursorrules` 和 `.github/copilot-instructions.md`。每个文件默认最多读取 6,000 个字符。

## 斜杠命令

斜杠命令是保存好的提示词。新建 `~/.tora/commands/review.md`，或项目里的 `.tora/commands/review.md`：

```markdown
---
description: 审查改动
---
请审查这些改动，重点关注边界情况：$ARGUMENTS
```

然后输入 `/review 最近一次提交`。项目命令会覆盖同名的个人命令。

## MCP 服务器

在 Covey 桌面端打开**设置 → 集成**。本机服务器（stdio）和远程服务器（Streamable HTTP）都支持。也可以写进 `~/.tora/config.json`：

```json
{
  "mcpServers": {
    "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] }
  }
}
```

## 钩子

钩子在固定时机运行你自己的命令：`UserPromptSubmit`、`PreToolUse`、`PostToolUse` 或 `Stop`。个人钩子写在 `~/.tora/hooks.json`：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write",
        "hooks": [{ "type": "command", "command": "node ~/.tora/guard.js", "timeout": 10 }]
      }
    ]
  }
}
```

命令从标准输入收到事件的 JSON，可以这样回应：

| 回应 | 效果 |
|---|---|
| `{"decision":"allow"}`、`"deny"` 或 `"ask"`，可附 `"reason"` | 决定是否执行。`PreToolUse` 的拒绝在完全访问权限下也有效 |
| `{"updatedInput":{…}}` | 修改工具的参数 |
| `{"additionalContext":"…"}` 或纯文本 | 给模型补充信息 |
| 退出码 2 | 阻止操作，标准错误的内容作为原因 |

在 `Stop` 命令上设置 `"required": true`，可以把检查设为完成条件：

```json
{ "Stop": [{ "command": "npm test", "timeout": 90, "required": true }] }
```

在 Covey 桌面端，再加上 `"repair": true`，检查失败（退出码 1）时会交回 Covey 修复，最多三次。

项目里的 `.tora/hooks.json` 在你信任该文件夹之前**不会**运行，因为克隆来的仓库可能包含任意命令。

## 自定义工具

Covey 桌面端会加载 `~/.tora/tools/*.js` 里的 JavaScript 工具：

```js
export default {
  name: 'HelloTool',
  description: '打个招呼',
  parameters: { type: 'object', properties: {} },
  async execute(args, ctx) { return 'hi'; }
};
```

项目里的 `.tora/tools` 只有在你把项目的绝对路径加入 `~/.tora/config.json` 的 `trustProjectToolsFor` 之后才会加载。这与信任钩子是分开的。

## 语言服务

Covey 用自带的代码索引查找定义和引用。需要更精确的结果时，在 `~/.tora/config.json` 里连接语言服务：

```json
{
  "lspServers": {
    ".py": { "command": "pyright-langserver", "args": ["--stdio"] },
    ".ts": {
      "command": "/path/to/typescript-language-server",
      "args": ["--stdio"],
      "initializationOptions": { "tsserver": { "path": "/path/to/typescript/lib/tsserver.js" } }
    }
  }
}
```

使用 TypeScript 时，除非项目里已经安装了 TypeScript，否则请设置 `tsserver.path`。语言服务出错时，Covey 会改用自带的索引，并显示原因。
