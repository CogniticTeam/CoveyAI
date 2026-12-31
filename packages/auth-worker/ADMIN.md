# Covey 消息与账户管理

后台页面地址：<https://cogniticteam.com/admin>，由独立维护的官网托管，页面源码不包含在本开源仓库中。页面通过跨域请求调用 `https://api.cogniticteam.com/admin/*` 的 Worker 接口；旧 Worker 页面地址自动跳转到官网。管理员输入 Worker 的 `ADMIN_TOKEN` 管理密钥登录。密钥只保留在当前页面内存中，刷新或退出后需重新输入；不要放入客户端、仓库或分享给普通用户。

后台支持按用户名/邮箱/用户 ID 搜索、定向/全体消息、封禁原因、封禁和解封。消息存入 D1，用户从账户菜单的「消息」查看，打开单条消息后标为已读。`admin_audit` 保存管理操作记录。

「已发送消息」支持编辑未撤回消息的标题与正文，也支持确认后撤回。编辑会在同一 D1 事务中更新消息批次及已有收件副本、清理旧译文并写入审计；勾选了「新用户可收到消息」的批次，后续注册用户也会收到新内容。消息 ID、创建时间和已读状态保留，在线客户端通过实时事件刷新，离线客户端恢复后同步。新消息以 `batch_id` 标记发送批次，群发整批撤回；既有无批次的历史消息逐条编辑或撤回，避免误操作同名通知。撤回软删除并保留审计，用户列表、未读计数、详情、翻译接口均排除撤回内容。已阅读的旧内容和用户自行保存的副本无法收回。

实时同步使用 `ACCOUNT_EVENTS` Durable Object 的 WebSocket 休眠连接。客户端用登录令牌换取有效期 30 秒的一次性连接票据；封禁不销毁会话，保留状态和消息通道，因此解封后能自动恢复。模型、语音、账户修改等接口会拒绝封禁账户。新版桌面客户端同时暂停运行中的 Agent 并锁定本地写入和新任务；断线时短轮询补偿，恢复连接后同步状态。

## 部署

发送给「全部账户」时，可勾选「新用户可收到消息」（默认关闭）。启用的通知保存在 `message_campaigns`，通过 D1 注册触发器在新用户创建的同一事务中投递一次；不追溯投递未勾选的历史消息。定向消息禁止启用。撤回同时关闭后续投递并隐藏已投递副本；即使当前没有账户，也可发布和撤回面向新用户的通知。无需更新客户端即可接收新用户消息。

```sh
npx wrangler secret put ADMIN_TOKEN --config packages/auth-worker/wrangler.toml
npx wrangler deploy --dry-run --config packages/auth-worker/wrangler.toml
npx wrangler deploy --config packages/auth-worker/wrangler.toml
```

`ADMIN_TOKEN` 应使用至少 32 字节密码学随机值。既有 `RESEND_API_KEY`、`ZHIPU_API_KEY` 继续通过 Worker Secrets 管理。首次部署自动添加消息、管理审计、连接票据表以及账户封禁字段；部署前应导出 D1 备份。请将备份存放于仓库外，并限制文件访问权限。

## 本地验收

用隔离数据库启动 Wrangler，调用 `/health` 初始化表，然后导入 `test/admin-fixture.sql`：

```sh
npx wrangler dev --config packages/auth-worker/wrangler.toml --port 8791 --persist-to /private/tmp/tora-admin-worker-test-20260921 --var ADMIN_TOKEN:local-test-admin
curl http://127.0.0.1:8791/health
npx wrangler d1 execute DB --local --config packages/auth-worker/wrangler.toml --persist-to /private/tmp/tora-admin-worker-test-20260921 --file packages/auth-worker/test/admin-fixture.sql
node packages/auth-worker/test/admin-integration.mjs
node scripts/test-account-ui.mjs
```

本地 fixture 不得用于线上。`scripts/test-account-live.mjs` 需要显式环境开关及仓库外管理凭证文件，只创建随机测试账户、对该账户定向发送和封禁，不向真实用户发送消息，并在 finally 中清理测试数据。

## 消息翻译

每条消息可按应用语言中英互译，同时翻译标题和正文，并可切回原文。同语言或无可识别文字的消息不会请求模型。中英混合内容根据正文的主要文字判定语言，链接、代码和常见产品名不计入判定。

Worker 的 `/account/messages/translate` 仅接受消息 ID 和 `zh` / `en`，校验当前用户的消息归属。固定使用官方 DeepSeek 模型 `deepseek-flash`（关闭思考、JSON 输出），地址和密钥取自模型目录里该模型所在的渠道，与官方聊天共用，在管理后台轮换密钥后翻译随之生效；该模型或渠道停用、没有密钥时返回 `TRANSLATION_UNAVAILABLE`。不再使用智谱和 `MESSAGE_TRANSLATION_API_KEY`。译文按消息和目标语言缓存在 D1，每账户每小时最多 30 次未缓存调用，不扣除用户积分。可运行 `node --test packages/auth-worker/test/message-translation.test.mjs` 验证语言组合、权限、缓存、限流及上游错误处理。

## 赞助者名单与首次同意

桌面应用账户菜单提供「本月赞助者名单」和「赞助」。`GET /supporters?page=N` 需要有效账户会话，Worker 使用 `AFD_USER_ID` 与 `AFD_TOKEN` 请求爱发电开放 API 的 `query-sponsor`，按 `last_pay_time` 仅保留北京时间当月最近赞助过的用户；签名在服务端计算，客户端仅收到昵称、月份及分页信息，不收到密钥、爱发电用户 ID 或赞助金额。爱发电按建立赞助关系的时间分页，较早建立关系但本月再次赞助的用户可能位于后续页面，因此客户端保留「加载更多」。每个 Worker 实例短暂缓存结果，避免重复请求上游。设置 Secret 时不要把值写进代码、命令行参数或仓库：

```sh
npx wrangler secret put AFD_USER_ID --config packages/auth-worker/wrangler.toml
npx wrangler secret put AFD_TOKEN --config packages/auth-worker/wrangler.toml
```

首次使用的桌面用户会在登录和账户实时连接之前分别确认用户协议、隐私政策及跨境传输。跨境传输使用独立复选框；同意状态只保存在本机的 `tora:first-use-consent:v1`，未同意不会进入登录或工作区。拒绝会退出应用。政策内容链接到官网，政策变更需要评估是否提升同意记录版本并再次征得同意。

## 更新与客户端发布

正式安装包启动时立即检查 GitHub 最新正式 Release。确认新版后显示不可跳过的更新界面，并阻止新任务；无新版或检查暂时不可用时不弹窗。macOS 打开官网 `https://cogniticteam.com/#download`，用户下载 DMG 并替换；Windows 使用 electron-updater 下载，完成后要求重启安装，失败可重试。开发模式不执行版本检查。

后端发布不会改变用户已安装的客户端。消息入口、实时封禁、原生菜单和强制更新界面需要使用本次客户端代码重新构建并发布后生效。
