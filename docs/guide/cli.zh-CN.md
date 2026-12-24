# 命令行指南

[English](cli.md) · **简体中文**

命令行与 Covey 桌面端使用同一个引擎。不需要 Covey 账号，只需要一个模型服务。请先按照 [README](../../README.zh-CN.md#从源码运行) 安装依赖。

示例使用 `npm run covey --`，它始终在 CoveyAI 文件夹里工作。要处理其他项目，请进入那个文件夹，用同样的参数运行 `node /path/to/CoveyAI/packages/cli/src/index.js`。

## 连接模型

```bash
npm run covey -- config          # 配置向导
npm run covey -- config --list   # 查看当前设置，密钥会隐藏
npm run covey -- models          # 查找本机的 Ollama、LM Studio 或 vLLM
```

向导把设置保存到 `~/.tora/config.json`。环境变量的优先级高于这个文件：

| 变量 | 含义 |
|---|---|
| `TORA_BASE_URL` | 模型服务地址，例如 `https://api.deepseek.com/v1` |
| `TORA_API_KEY` | API Key |
| `TORA_MODEL` | 模型名称 |
| `TORA_PROTOCOL` | `openai_chat`、`openai_responses`、`anthropic_messages` 或 `gemini_generate` |
| `TORA_HOME` | 数据目录，代替 `~/.tora` |

## 运行任务

```bash
npm run covey                                         # 交互式会话
npm run covey -- "说明这个项目如何启动"                  # 一次性任务
npm run covey -- --permission explore "检查测试代码"    # 只读
npm run covey -- sessions                             # 列出历史会话
npm run covey -- -s <id> "继续"                        # 继续某个会话
```

运行 `npm run covey -- --help` 查看全部选项。

## 权限

| 模式 | 行为 |
|---|---|
| `default` | 自由读取，修改文件或运行命令前先询问。交互式会话默认使用 |
| `accept_edits` | 修改文件也不再询问 |
| `explore` | 只读 |
| `dont_ask` | 需要询问的操作一律拒绝 |
| `bypass` | 不询问。一次性任务默认使用，除非你指定其他模式 |

用 `--permission` 设置本次运行的模式，或在会话中用 `/mode` 切换，后者会保存下来。你设为禁止的规则在任何模式下都有效。

除 `bypass` 外，命令都在沙箱中运行：只能写入工作目录，并且不能联网。沙箱支持 macOS，以及安装了 `bubblewrap` 的 Linux，暂不支持 Windows。

## 会话中的命令

| 命令 | 作用 |
|---|---|
| `/new`、`/sessions`、`/load <id>` | 新建、列出、打开会话 |
| `/model <名称>` | 切换模型 |
| `/mode [模式]` | 查看或切换权限模式 |
| `/rules` | 查看和编辑允许的操作 |
| `/checkpoints`、`/restore <轮号>` | 列出检查点，把文件夹恢复到某个检查点 |
| `/compact` | 立即压缩上下文 |
| `/repomap`、`/index [关键词]` | 查看代码概要，重建或搜索代码索引 |
| `/commands`、`/hooks`、`/lsp`、`/tools` | 查看可用内容 |
| `/export [md\|json]` | 把会话保存到当前文件夹 |
| `/help`、`/exit` | 帮助、退出 |

`/restore` 会覆盖改过的文件，并删除检查点之后新建的文件。
