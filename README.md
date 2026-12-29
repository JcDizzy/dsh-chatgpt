# ChatGPT for DSH

在 DeepSeek Harness 的模型设置里登录 ChatGPT，直接从会话的模型选择器使用订阅支持的模型。DSH 负责工具调用、流式输出、附件、推理等级和用量统计。插件只注册名为 `chatgpt` 的提供商，不修改现有 API Key 提供商，不开启推理代理。

这是独立社区插件，适用于本人使用的本地 DSH 实例。已针对 DSH Web **0.4.0-rc.1** 验证。插件声明兼容同一 0.4 系列，后续版本需要复测。桌面端独立安装包、Windows 和 macOS 尚未实机验证。

## 安装与登录

在安装包所在目录执行以下命令。已运行的 Web 主机请在装好插件后重新启动。

```sh
dsh plugin --profile web add ./dsh-chatgpt-0.1.1.tgz
dsh web
```

使用运行 DSH 所需的 Node.js 和 pnpm，安装时需要从 npm 获取依赖。保留本地安装包，方便 DSH 重新解析文件依赖。使用其他配置时要安装到实际启动的 profile。

1. 打开左下角的账号菜单，进入 **设置 → 模型**，滚动到页面底部的 **ChatGPT**。也可以从插件配置打开。
2. 点击 **使用 ChatGPT 登录**，在打开的新标签页中完成授权，再返回 DSH。登录五分钟超时。不要复制发送授权地址或回调地址。
3. 允许使用订阅后，在工作区的对话输入框旁选择 **ChatGPT** 分组中的模型。不自动更改你当前选用的模型。未授权订阅时，可选择 **启用 ChatGPT 订阅** 再授权，或使用 DSH 已有的其他提供商。
4. 需要时打开 **允许辅助任务和独立调用**。默认禁止无会话请求及 DSH 标记为生成标题、自动审核等辅助用途的调用。关闭时依然允许正常会话和会话上下文压缩，子智能体等以普通会话形式执行的任务也可能消耗额度。可在 DSH 的辅助模型设置中选用其他提供商。

登录失败时检查系统浏览器、网络和 DSH 凭据服务。模型列表按账号授权动态获取，获取失败可点击 **刷新模型**。明确收到订阅或应用限额错误后会暂停当前提供商的推理，先查看 [ChatGPT 用量](https://chatgpt.com/settings/usage)，恢复后点击 **刷新模型** 再试。不会切换到付费 API Key。

## SSH 端口转发

从 v0.1.1 开始，本机浏览器通过 HTTP 回环地址打开 DSH 时，登录直接复用 Web 端口。开发机无需图形桌面，也无需额外转发 OAuth 端口。

例如，在本机运行以下命令，将本机 8080 转发到开发机的 38194 端口，按需替换用户名、主机和端口。

```sh
ssh -L 127.0.0.1:8080:127.0.0.1:38194 user@server
```

在这个 SSH 会话里启动 DSH。

```sh
dsh web --host 127.0.0.1 --port 38194 --no-open
```

将终端输出的 DSH 登录地址中的主机和端口改为 `127.0.0.1:8080`，保留原有路径和参数，在本机浏览器打开。保持 SSH 连接并允许弹窗。授权完成时浏览器回到 `http://127.0.0.1:8080/auth/callback`，开发机校验 state 并使用 PKCE 交换凭据。仅在登录期间处理这个回调。不要公开转发端口或分享带参数的地址。

使用 `localhost` 时也要确保隧道监听 IPv4 的 `127.0.0.1`。HTTPS 或非回环地址沿用开发机系统浏览器模式。可选的额度查询读取开发机上的 Codex 登录。

## 可选的 Codex 额度

**默认关闭。** 只登录 ChatGPT 即可推理，不需要安装 Codex CLI。官方用量链接始终可用。

启用 **显示本机 Codex 额度** 会读取 DSH 主机当前用户的 `~/.codex/auth.json`，仅将 Codex 访问令牌和可选的账号 ID 用于向固定地址 `https://chatgpt.com/backend-api/wham/usage` 发起 GET 请求。插件不启动 CLI，不写回文件，不刷新 Codex 登录，也不会把这份凭据用于推理。暂不读取系统钥匙串或自定义 `CODEX_HOME`。文件缺失、格式不符、登录过期或服务拒绝时，可直接打开官方用量页。

- 设置卡展示服务实际返回的窗口、各自剩余百分比、本地重置时间，以及可用时的积分。不会把缺失数据当作零，也不会把积分折算为金额。
- 选择 ChatGPT 模型后，输入栏显示各窗口中最低的剩余比例。悬停查看明细，点击刷新。仅在设置卡或相应输入栏可见时自动检查，间隔约五分钟。关闭开关即清除插件的内存快照。
- 这是参考 [CC Switch](https://github.com/farion1231/cc-switch) 的非公开接口，可能变更或停用。**本机 Codex 账号和工作区可能不同于 DSH 登录的账号和工作区**。即使相同，订阅窗口和本应用的授权限额也可能不同。仅在你信任这台主机、安装的插件并接受相关风险时启用。无法保证使用非公开接口的账号风险为零。

## 数据与退出

- 使用 OpenAI 的 [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) 动态注册客户端和 PKCE。校验回调、签名、身份和授权范围。登录凭据保存在主机的 DSH 凭据服务中，按 profile 隔离。凭据后端可能使用本地文件，请保护 DSH 主目录。令牌不会通过插件的状态接口发回浏览器。
- [模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) 使用官方 `https://api.openai.com/v1/models` 和 `/v1/responses`，采用流式请求并设置 `store: false`。选择 ChatGPT 时，对话、使用的附件和工具信息会发送给 OpenAI。DSH 自身的会话存储和日志策略仍然生效。
- 当前每个 profile 只保留一个注册身份。**退出登录** 会中止当前插件请求、尝试撤销远端授权并清除本机令牌，保留注册标识供同账号重新授权。若远端撤销失败，请在 ChatGPT 设置中检查已连接应用。需要另一个账号时使用独立的 DSH profile。
- 卸载前先退出登录，单独卸载不会执行远端撤销。随后执行 `dsh plugin --profile web remove dsh-chatgpt` 并重启。

## 构建与测试

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm pack
```

`npm pack` 自动执行 TypeScript 构建和客户端打包。开发依赖锁定在 package-lock.json。运行时复用 DSH 提供的 Cordis、React、PiAiAdapter 和 pi-ai，只额外依赖 jose 和 zod。测试使用模拟凭据和临时目录，覆盖登录回调、续期并发、权限、模型目录、流式工具及图片、限额、退出、用量解析和界面状态。测试不会登录真实 OpenAI 账号，也不验证特定套餐的可用性。

MIT 授权。OAuth 代码和部分测试改编自 [Fanch-hui/dsh-plugin-chatgpt-siwc](https://github.com/Fanch-hui/dsh-plugin-chatgpt-siwc) 0.9.11，版权声明见 LICENSE。新项目没有复用原插件的凭据或配置。
