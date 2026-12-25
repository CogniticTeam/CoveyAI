# Harness 模拟评测

脚本化的本地假模型驱动真实的桌面 ASAPI 运行链路（会话、权限、日志、续跑都走产品代码），不发任何网络请求，不读取真实 `~/.tora`。每个场景在独立子进程、独立数据目录和独立工作区中运行，结束即删除。

```sh
node scripts/eval-harness/run.mjs                      # 开发集
node scripts/eval-harness/run.mjs --set all --repeat 3 --out report.json
node scripts/eval-harness/run.mjs --root /path/to/other/checkout --set all   # 用同一套场景评测另一个版本
```

需要监听本机端口。假模型只能依据请求里实际出现的内容行动，因此结果说明 **harness 是否提供了条件**，不说明真实模型会不会照做；真实模型效果须另测。

- `scenarios-dev.mjs`：开发时使用。
- `scenarios-holdout.mjs`：在产品改动之前写好，改动期间不运行，最后才跑。
- 完成与否由独立检查文件和状态判定，不看模型自称。Token 用固定副本估算，不随产品实现变化。
