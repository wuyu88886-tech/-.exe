# 总后台 + 子后台 付费订阅授权体系 部署、迁移与验收指南

## 1. 环境变量配置（`.env` / Secrets）

请勿将密钥或管理员密码写入前端代码或客户端安装包：

- `SAAS_DATA_KEY`：租户敏感联系方式（手机号、邮箱）AES-256-GCM 加密密钥（建议 64 位十六进制随机串）。
- `SAAS_CMD_SECRET`：远程指令 HMAC-SHA256 签名密钥（随机长字符串）。

> 若未配置，服务端将自动使用内存随机密钥（重启后失效，仅建议本地开发测试使用）；生产环境务必固定配置。

## 2. 数据库迁移与备份

1. **备份现有数据库**：
   ```bash
   cp data/dispatch-system.sqlite data/dispatch-system.sqlite.bak.$(date +%Y%m%d%H%M%S)
   ```
2. **执行迁移**（幂等安全，可重复执行；服务启动时也会自动加载）：
   ```bash
   npx tsx scripts/seed-saas.ts
   ```
   或直接对 SQLite 执行 `sql/saas_licensing_schema.sql`。
3. **回滚步骤**：
   停止服务后，将备份文件覆盖回 `data/dispatch-system.sqlite`，删除 `.wal` / `.shm` 缓存文件并重启服务。

## 3. 访问入口

- **平台总后台**：`/` → 登录后点击导航「授权订阅」
  - 包含：租户管理、套餐管理、远程控制、用量统计、续费订单、操作日志、全局策略
- **客户子后台**：`/tenant`
  - 包含：登录页、订阅状态、采集任务、续费申请、账号安全（改密/设备解绑）、到期提示页、消息通知
- **原有功能零破坏**：`/` 外置采集台、`tikleap.com` 今日数据提取、`/staff` 员工手机端、`/installer` 安装包中心均保持完整可用。

## 4. 油猴脚本与采集程序授权接入

- 独立采集程序引入 `server/agentAuthClient.ts` 中的 `AgentAuthClient`，传入 `serverUrl`、`agentToken`、`deviceId`。
- 浏览器油猴脚本绑定子后台授权令牌：在已安装脚本的浏览器控制台执行：
  ```js
  window.setGlTenantToken('<租户专属 Agent Token>')
  ```
  此后脚本每 45 秒向 `/api/agent/policy` 校验授权状态（严格以服务端 `serverTimeMs` 为准）；到期、暂停、禁用或超离线宽限期将立即停止滚动与自动化。

## 5. 本地启动与生产部署

- **本地开发**：`npm run dev`
- **构建与类型检查**：`npm run lint && npm run build`
- **生产启动**：`npm start`（`NODE_ENV=production node server.ts`）

## 6. 12 项核心验收测试清单

1. 总后台创建月套餐并开通子后台账号，记录一次性返回的 `agentToken`。
2. 访问 `/tenant` 使用子后台账号登录，查看套餐、到期时间、今日/本月用量并启动采集任务。
3. 将到期时间调整为 1 天后并点击「巡检到期提醒」，子后台「消息通知」收到到期提醒。
4. 将到期时间调整为过去或点击「到期」，确认任务自动冻结、登录返回 `ERR_TENANT_EXPIRED`、提示「订阅已到期，请联系平台续费」。
5. 总后台执行「续费」，确认账号恢复为 `ACTIVE`，子后台重新可登录并启动任务。
6. 总后台执行「暂停 / 禁用」指令，确认 `/api/agent/policy` 与任务接口立即拒绝运行。
7. 总后台执行「重置令牌」，确认旧 `agentToken` 返回 `401 ERR_TOKEN_INVALID`，旧设备变为 `revoked`，新令牌可重新绑定设备。
8. 总后台执行「清零凭证」，确认密码哈希清空、旧密码/旧会话/旧令牌/设备全部失效，账号变为 `PENDING_REPROVISION`，默认保留业务数据；点击「重新开通」后可恢复使用。
9. 使用子后台 Token 访问 `/api/admin/*` 返回 `403`，任务/数据查询强制携带 `tenant_id`，无法越权访问其他租户。
10. 修改客户端本地系统时间后调用 `/api/tasks/authorization`，确认后端严格以服务器时间判断。
11. 模拟网络中断超过 `offlineGraceMinutes` 后，`AgentAuthClient` 自动触发停止回调，恢复网络后重新同步状态。
12. 总后台「操作日志」中可查询上述全部关键操作的记录与变更前后快照。
