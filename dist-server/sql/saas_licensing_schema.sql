-- ============================================================================
-- 金狮优选传媒 · “总后台 + 子后台”付费订阅授权体系 数据库迁移脚本 (SQLite)
-- 适用库：data/dispatch-system.sqlite (与原有表完全隔离、零破坏兼容)
-- 版本：v1.0.0
-- 说明：执行前请先备份 data/dispatch-system.sqlite；所有表均使用 IF NOT EXISTS
--       支持幂等重复执行。
-- ============================================================================

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- 1. 套餐表 (plans)
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  duration_months INTEGER NOT NULL DEFAULT 1,
  price REAL NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL DEFAULT 500,
  monthly_limit INTEGER NOT NULL DEFAULT 10000,
  max_concurrent_tasks INTEGER NOT NULL DEFAULT 1,
  batch_size_limit INTEGER NOT NULL DEFAULT 30,
  max_devices INTEGER NOT NULL DEFAULT 2,
  feature_flags TEXT NOT NULL DEFAULT '{}', -- JSON: { userscript, staffAccounts, exportData, modules: [] }
  status TEXT NOT NULL DEFAULT 'active',     -- active | disabled
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 2. 子后台租户表 (tenants)
CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',    -- AES-256-GCM 加密或脱敏存储
  contact_email TEXT NOT NULL DEFAULT '',    -- AES-256-GCM 加密或脱敏存储
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '',    -- scrypt 哈希；执行 CLEAR_CREDENTIALS 后清空
  status TEXT NOT NULL DEFAULT 'ACTIVE',     -- ACTIVE | SUSPENDED | EXPIRED | DISABLED | PENDING_REPROVISION
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  start_at INTEGER,
  expire_at INTEGER,
  last_login_at INTEGER,
  last_auth_ok_at INTEGER,                   -- 最近一次服务端授权通过时间，用于防本地改时钟
  offline_grace_minutes INTEGER NOT NULL DEFAULT 15,
  data_retention_days INTEGER NOT NULL DEFAULT 30,
  credential_cleared INTEGER NOT NULL DEFAULT 0, -- 0=正常, 1=已清零待重新开通
  remote_paused INTEGER NOT NULL DEFAULT 0,      -- 总后台远程暂停标记
  remote_kicked_at INTEGER,                      -- 最近强制下线时间
  token_version INTEGER NOT NULL DEFAULT 1,      -- 令牌版本，用于 RESET_TOKEN/CLEAR_CREDENTIALS 全局失效
  agent_token_hash TEXT NOT NULL DEFAULT '',     -- 采集程序授权令牌 SHA-256 哈希
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);
CREATE INDEX IF NOT EXISTS idx_tenants_expire_at ON tenants(expire_at);

-- 3. 设备绑定表 (tenant_devices)
CREATE TABLE IF NOT EXISTS tenant_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL DEFAULT '',
  last_seen_at INTEGER,
  last_status TEXT NOT NULL DEFAULT 'idle',
  current_task TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',     -- active | revoked
  created_at INTEGER NOT NULL,
  UNIQUE(tenant_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_td_tenant ON tenant_devices(tenant_id, status);

-- 4. 订阅与续费记录表 (subscriptions)
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  order_no TEXT NOT NULL UNIQUE,
  amount REAL NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'manual', -- manual | bank_transfer | usdt | alipay | wechat | other
  payment_status TEXT NOT NULL DEFAULT 'paid',   -- pending | paid | rejected | refunded | cancelled
  proof_ref TEXT NOT NULL DEFAULT '',            -- 付款凭证描述或加密引用（禁止保存银行卡号/支付密码）
  paid_at INTEGER,
  start_at INTEGER,
  expire_at INTEGER,
  duration_months INTEGER NOT NULL DEFAULT 1,
  operator_id INTEGER,
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_tenant ON subscriptions(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_status ON subscriptions(payment_status);

-- 5. 用量统计表 (usage_records)
CREATE TABLE IF NOT EXISTS usage_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  date TEXT NOT NULL,                            -- YYYY-MM-DD (服务端UTC/本地统一日期)
  collected_count INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  assigned_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  task_duration_seconds INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(tenant_id, date)
);
CREATE INDEX IF NOT EXISTS idx_usage_tenant_date ON usage_records(tenant_id, date DESC);

-- 6. 远程指令表 (remote_commands)
CREATE TABLE IF NOT EXISTS remote_commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  command_type TEXT NOT NULL,     -- START | PAUSE | STOP | DISABLE | KICK | RESET_TOKEN | CLEAR_CREDENTIALS
  payload TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL UNIQUE,
  signature TEXT NOT NULL,        -- HMAC-SHA256 签名，防篡改
  expires_at INTEGER NOT NULL,    -- 指令过期时间戳
  status TEXT NOT NULL DEFAULT 'pending', -- pending | delivered | executed | failed | expired
  issued_by INTEGER,
  issued_at INTEGER NOT NULL,
  executed_at INTEGER,
  result TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rc_tenant_status ON remote_commands(tenant_id, status, expires_at);

-- 7. 操作日志表 (audit_logs)
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_type TEXT NOT NULL,    -- admin | tenant | agent | system
  operator_id INTEGER,
  tenant_id INTEGER,
  action TEXT NOT NULL,
  before_data TEXT NOT NULL DEFAULT '',
  after_data TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_logs(tenant_id, created_at DESC);

-- 8. 通知表 (notifications)
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type TEXT NOT NULL,             -- expire_7d | expire_3d | expire_1d | expire_0d | expired | command | order | system
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  dedupe_key TEXT NOT NULL DEFAULT '', -- 防止同一天重复生成提醒
  status TEXT NOT NULL DEFAULT 'unread', -- unread | read
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_tenant ON notifications(tenant_id, created_at DESC);

-- 9. 租户会话与令牌表 (tenant_sessions) — 支持有效期、刷新、撤销、强制下线
CREATE TABLE IF NOT EXISTS tenant_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT NOT NULL DEFAULT '',
  token_version INTEGER NOT NULL DEFAULT 1,
  device_id TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ts_tenant ON tenant_sessions(tenant_id, revoked_at);

-- 10. 全局采集策略配置表 (global_policies)
CREATE TABLE IF NOT EXISTS global_policies (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 11. 租户独立数据空间表 (tenant_streamers) — 严格通过 tenant_id 隔离，避免污染原有主库
CREATE TABLE IF NOT EXISTS tenant_streamers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  streamer_uid TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  today_diamonds INTEGER NOT NULL DEFAULT 0,
  today_earnings REAL NOT NULL DEFAULT 0,
  today_revenue REAL NOT NULL DEFAULT 0,
  qualification TEXT NOT NULL DEFAULT 'pending', -- pending | invitable | advanced_invitable | rejected
  dispatch_status TEXT NOT NULL DEFAULT 'pending_assign',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(tenant_id, streamer_uid)
);
CREATE INDEX IF NOT EXISTS idx_tstr_tenant ON tenant_streamers(tenant_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tstr_tenant_uid_ci ON tenant_streamers(tenant_id, lower(trim(streamer_uid)));

-- 12. 租户采集任务表 (tenant_tasks)
CREATE TABLE IF NOT EXISTS tenant_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  task_name TEXT NOT NULL,
  target_region TEXT NOT NULL DEFAULT 'https://www.tikleap.com',
  min_today_diamonds INTEGER NOT NULL DEFAULT 0,
  batch_size INTEGER NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'stopped', -- running | paused | stopped | frozen
  collected_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ttask_tenant ON tenant_tasks(tenant_id, status);

-- 13. 登录失败限流表 (login_attempts)
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
