# Deepy 余额

在输入框工具栏右侧显示当前模型对应账户的余额，切换模型供应商后会跟着变。

## 功能

- 位置：输入框右下角工具栏，模型选择器左边，显示成一个小胶囊
- 跟着当前会话选的模型走：
  - provider 是 DeepSeek 账户（deepseek-account）时，显示 DeepSeek 账户余额（主钱包 + 赠送余额）
  - 第三方 provider 时，去查那家自己的余额接口
- 刷新：点击胶囊手动刷新；每 30 秒自动刷新一次；窗口重新聚焦时也刷新
- 登录态：DeepSeek 账户未登录时显示「登录后显示余额」
- 失败时显示「余额读取失败」（鼠标悬停能看到是哪家、刷新提示）

## 数据来源

DeepSeek 账户：用 DSH 自带的账户接口，和「设置 → 账户」同一个数据源。

- 登录态：accountUi 服务的账户快照
- 余额：remote.account.getBalance，金额格式与设置页一致（两位小数，不足一分显示 <¥0.01）

第三方供应商：由本机小进程 balance-helper.cjs（127.0.0.1:18769）代理查询。
它读当前 profile 的 cordis.patch.yml 里 llm-pi-ai 配置的 providers（baseURL、apiKeyEnv），
Key 取自进程环境变量或 .dsh/.credentials.yaml 的 refs，支持这几种接口：

- Sub2API 网关：GET {baseURL 的域名}/v1/usage（Bearer key），读 balance / remaining / unit
- new-api / one-api：GET {baseURL}/dashboard/billing/subscription 减去 billing/usage
- DeepSeek 官方 API Key：GET /user/balance

查不到（Key 无效或这家没有余额接口）就显示「余额读取失败」。

## 目录

- client.js —— 界面与逻辑，注册到 conversation.input.right 槽位
- balance-helper.cjs —— 第三方供应商余额代理，常驻 127.0.0.1:18769
- index.js —— Host 半边，DSH 启动时拉起 balance-helper.cjs
- locale/ —— 插件名称与描述
- icon.svg —— 插件图标
