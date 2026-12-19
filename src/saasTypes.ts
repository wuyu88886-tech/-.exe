export type TenantStatus =
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'EXPIRED'
  | 'DISABLED'
  | 'PENDING_REPROVISION';

export type PlanStatus = 'active' | 'disabled';

export type PaymentMethod =
  | 'manual'
  | 'bank_transfer'
  | 'usdt'
  | 'alipay'
  | 'wechat'
  | 'other';

export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'rejected'
  | 'refunded'
  | 'cancelled';

export type RemoteCommandType =
  | 'START'
  | 'PAUSE'
  | 'STOP'
  | 'DISABLE'
  | 'KICK'
  | 'RESET_TOKEN'
  | 'CLEAR_CREDENTIALS';

export type RemoteCommandStatus =
  | 'pending'
  | 'delivered'
  | 'executed'
  | 'failed'
  | 'expired';

export type SaasErrorCode =
  | 'OK'
  | 'ERR_BAD_REQUEST'
  | 'ERR_UNAUTHORIZED'
  | 'ERR_FORBIDDEN'
  | 'ERR_NOT_FOUND'
  | 'ERR_CONFLICT'
  | 'ERR_RATE_LIMITED'
  | 'ERR_INVALID_CREDENTIALS'
  | 'ERR_TENANT_EXPIRED'
  | 'ERR_TENANT_SUSPENDED'
  | 'ERR_TENANT_DISABLED'
  | 'ERR_CREDENTIAL_CLEARED'
  | 'ERR_TOKEN_INVALID'
  | 'ERR_DEVICE_LIMIT_EXCEEDED'
  | 'ERR_DEVICE_REVOKED'
  | 'ERR_DAILY_LIMIT_EXCEEDED'
  | 'ERR_MONTHLY_LIMIT_EXCEEDED'
  | 'ERR_OUTSIDE_ALLOWED_HOURS'
  | 'ERR_REMOTE_PAUSED'
  | 'ERR_FEATURE_DISABLED'
  | 'ERR_NETWORK_GRACE_EXCEEDED';

export interface PlanFeatureFlags {
  userscript: boolean;
  staffAccounts: boolean;
  exportData: boolean;
  modules: string[];
}

export interface SaasPlan {
  id: number;
  name: string;
  durationMonths: number;
  price: number;
  dailyLimit: number;
  monthlyLimit: number;
  maxConcurrentTasks: number;
  batchSizeLimit: number;
  maxDevices: number;
  featureFlags: PlanFeatureFlags;
  status: PlanStatus;
  createdAt: number;
  updatedAt: number;
}

export interface GlobalCollectionPolicy {
  allowedWindowStart: string;     // HH:mm e.g. "00:00"
  allowedWindowEnd: string;       // HH:mm e.g. "23:59"
  forbiddenWindows: Array<{ start: string; end: string; label?: string }>;
  maxDailyRunMinutes: number;
  taskIntervalSeconds: number;
  randomDelayMinMs: number;
  randomDelayMaxMs: number;
  maxGlobalConcurrency: number;
  maxRequestsPerMinute: number;
  defaultOfflineGraceMinutes: number;
  defaultDataRetentionDays: number;
  expirePolicy: 'freeze_only' | 'auto_clear_after_retention';
  webhookUrl: string;
  pollIntervalSeconds: number;
}

export interface TenantDeviceItem {
  id: number;
  tenantId: number;
  deviceId: string;
  deviceName: string;
  os: string;
  appVersion: string;
  lastSeenAt: number | null;
  lastStatus: string;
  currentTask: string;
  lastError: string;
  status: 'active' | 'revoked';
  createdAt: number;
}

export interface SaasTenantSummary {
  id: number;
  tenantName: string;
  displayName?: string;
  avatarUrl?: string;
  contactName: string;
  contactPhoneMasked: string;
  contactEmailMasked: string;
  username: string;
  status: TenantStatus;
  planId: number | null;
  planName: string;
  planLimits?: {
    dailyLimit: number;
    monthlyLimit: number;
    maxConcurrentTasks: number;
    batchSizeLimit: number;
    maxDevices: number;
    featureFlags: PlanFeatureFlags;
  };
  startAt: number | null;
  expireAt: number | null;
  remainingDays: number;
  lastLoginAt: number | null;
  lastAuthOkAt: number | null;
  offlineGraceMinutes: number;
  dataRetentionDays: number;
  credentialCleared: boolean;
  remotePaused: boolean;
  activeDeviceCount: number;
  todayCollectedCount: number;
  monthCollectedCount: number;
  monthFailedCount: number;
  paymentStatus: PaymentStatus | 'none';
  createdAt: number;
  updatedAt: number;
}

export interface SubscriptionOrder {
  id: number;
  tenantId: number;
  tenantName?: string;
  tenantUsername?: string;
  planId: number | null;
  planName?: string;
  orderNo: string;
  amount: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  proofRef: string;
  paidAt: number | null;
  startAt: number | null;
  expireAt: number | null;
  durationMonths: number;
  operatorId: number | null;
  remark: string;
  createdAt: number;
}

export interface UsageRecordItem {
  id: number;
  tenantId: number;
  tenantName?: string;
  date: string;
  collectedCount: number;
  processedCount: number;
  assignedCount: number;
  failedCount: number;
  taskDurationSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface RemoteCommandItem {
  id: number;
  tenantId: number;
  tenantName?: string;
  commandType: RemoteCommandType;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  signature: string;
  expiresAt: number;
  status: RemoteCommandStatus;
  issuedBy: number | null;
  issuedAt: number;
  executedAt: number | null;
  result: string;
  createdAt: number;
}

export interface AuditLogItem {
  id: number;
  operatorType: 'admin' | 'tenant' | 'agent' | 'system';
  operatorId: number | null;
  tenantId: number | null;
  tenantName?: string;
  action: string;
  beforeData: string;
  afterData: string;
  ipAddress: string;
  userAgent: string;
  createdAt: number;
}

export interface NotificationItem {
  id: number;
  tenantId: number;
  type: string;
  title: string;
  content: string;
  status: 'unread' | 'read';
  readAt: number | null;
  createdAt: number;
}

export interface TenantTaskItem {
  id: number;
  tenantId: number;
  taskName: string;
  targetRegion: string;
  minTodayDiamonds: number;
  batchSize: number;
  status: 'running' | 'paused' | 'stopped' | 'frozen';
  collectedCount: number;
  failedCount: number;
  lastHeartbeatAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskAuthorizationResult {
  allowed: boolean;
  code: SaasErrorCode;
  message: string;
  serverTimeMs: number;
  expireAt: number | null;
  remainingDays: number;
  status: TenantStatus;
  remotePaused: boolean;
  offlineGraceMinutes: number;
  pollIntervalSeconds: number;
  todayCollected: number;
  dailyLimit: number;
  monthCollected: number;
  monthlyLimit: number;
  maxConcurrentTasks: number;
  batchSizeLimit: number;
  featureFlags: PlanFeatureFlags;
  policy: GlobalCollectionPolicy;
}
