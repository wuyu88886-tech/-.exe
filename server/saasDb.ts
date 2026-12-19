import { createRequire } from 'module';
import type BetterSqlite3 from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AuditLogItem,
  GlobalCollectionPolicy,
  NotificationItem,
  PaymentMethod,
  PaymentStatus,
  PlanFeatureFlags,
  PlanStatus,
  RemoteCommandItem,
  RemoteCommandStatus,
  RemoteCommandType,
  SaasErrorCode,
  SaasPlan,
  SaasTenantSummary,
  SubscriptionOrder,
  TaskAuthorizationResult,
  TenantDeviceItem,
  TenantStatus,
  TenantTaskItem,
  UsageRecordItem,
} from '../src/saasTypes.ts';

const require = createRequire(import.meta.url);

// ==================== 错误类型 ====================

export class SaasApiError extends Error {
  public readonly statusCode: number;
  public readonly code: SaasErrorCode;

  constructor(code: SaasErrorCode, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

// ==================== 加密 / 哈希 / 签名工具 ====================

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function getDataEncryptionKey(): Buffer {
  const raw = (process.env.SAAS_DATA_KEY || '').trim();
  if (!raw) return EPHEMERAL_FALLBACK_KEY;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.createHash('sha256').update(raw).digest();
}

const EPHEMERAL_CMD_SECRET = crypto.randomBytes(32).toString('hex');

function getCommandSigningSecret(): string {
  return (process.env.SAAS_CMD_SECRET || '').trim() || EPHEMERAL_CMD_SECRET;
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  if (!storedHash || !password) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}

function encryptPii(plaintext: string): string {
  const clean = (plaintext || '').trim();
  if (!clean) return '';
  if (clean.startsWith('enc:v1:')) return clean;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getDataEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptPii(ciphertext: string): string {
  if (!ciphertext) return '';
  if (!ciphertext.startsWith('enc:v1:')) return ciphertext;
  try {
    const [, , ivHex, tagHex, encHex] = ciphertext.split(':');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getDataEncryptionKey(),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(encHex, 'hex')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

export function maskPhone(phone: string): string {
  const plain = decryptPii(phone);
  if (!plain) return '';
  if (plain.length <= 4) return '****';
  return `${plain.slice(0, 3)}****${plain.slice(-2)}`;
}

export function maskEmail(email: string): string {
  const plain = decryptPii(email);
  if (!plain || !plain.includes('@')) return plain ? '***' : '';
  const [name, domain] = plain.split('@');
  const safeName = name.length <= 2 ? `${name[0] || '*'}*` : `${name.slice(0, 2)}***`;
  return `${safeName}@${domain}`;
}

export function signRemoteCommand(params: {
  tenantId: number;
  commandType: RemoteCommandType;
  idempotencyKey: string;
  expiresAt: number;
  payloadJson: string;
}): string {
  const message = `${params.tenantId}|${params.commandType}|${params.idempotencyKey}|${params.expiresAt}|${params.payloadJson}`;
  return crypto
    .createHmac('sha256', getCommandSigningSecret())
    .update(message)
    .digest('hex');
}

export function verifyRemoteCommandSignature(cmd: {
  tenantId: number;
  commandType: RemoteCommandType;
  idempotencyKey: string;
  expiresAt: number;
  payloadJson: string;
  signature: string;
}): boolean {
  const expected = signRemoteCommand({
    tenantId: cmd.tenantId,
    commandType: cmd.commandType,
    idempotencyKey: cmd.idempotencyKey,
    expiresAt: cmd.expiresAt,
    payloadJson: cmd.payloadJson,
  });
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(cmd.signature || '', 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ==================== 日期工具 ====================

export function addNaturalMonths(startMs: number, months: number): number {
  const d = new Date(startMs);
  const day = d.getDate();
  d.setMonth(d.getMonth() + Math.max(1, Math.floor(months)));
  if (d.getDate() < day) {
    d.setDate(0);
  }
  return d.getTime();
}

export function formatDateKey(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function formatMonthPrefix(ms: number): string {
  return formatDateKey(ms).slice(0, 7);
}

export function computeRemainingDays(expireAt: number | null, nowMs: number): number {
  if (!expireAt) return 0;
  const diff = expireAt - nowMs;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (24 * 3600 * 1000));
}

function parseHhMmToMinutes(hhmm: string): number | null {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function isMinuteInRange(cur: number, start: number, end: number): boolean {
  if (start <= end) return cur >= start && cur <= end;
  return cur >= start || cur <= end; // wraps midnight
}

// ==================== 默认配置 ====================

export const DEFAULT_GLOBAL_POLICY: GlobalCollectionPolicy = {
  allowedWindowStart: '00:00',
  allowedWindowEnd: '23:59',
  forbiddenWindows: [],
  maxDailyRunMinutes: 1440,
  taskIntervalSeconds: 30,
  randomDelayMinMs: 800,
  randomDelayMaxMs: 3200,
  maxGlobalConcurrency: 10,
  maxRequestsPerMinute: 60,
  defaultOfflineGraceMinutes: 15,
  defaultDataRetentionDays: 30,
  expirePolicy: 'freeze_only',
  webhookUrl: '',
  pollIntervalSeconds: 45,
};

function sanitizeFeatureFlags(raw: unknown): PlanFeatureFlags {
  if (typeof raw === 'string') {
    try {
      return sanitizeFeatureFlags(JSON.parse(raw));
    } catch {
      return { userscript: true, staffAccounts: false, exportData: true, modules: ['collector', 'dispatch'] };
    }
  }
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const modules = Array.isArray(obj.modules)
    ? obj.modules.map((m) => String(m || '').trim()).filter(Boolean)
    : ['collector', 'dispatch'];
  return {
    userscript: obj.userscript !== false,
    staffAccounts: Boolean(obj.staffAccounts),
    exportData: obj.exportData !== false,
    modules,
  };
}

function createCompatibleSqliteDb(dbPath: string): BetterSqlite3.Database {
  try {
    const DatabaseConstructor = require('better-sqlite3') as typeof BetterSqlite3;
    const db = new DatabaseConstructor(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return db;
  } catch {
    const nodeSqlite = require('node:sqlite') as {
      DatabaseSync: new (filename: string) => {
        exec: (sql: string) => void;
        prepare: (sql: string) => {
          get: (...args: unknown[]) => unknown;
          all: (...args: unknown[]) => unknown[];
          run: (...args: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
        };
      };
    };
    const raw = new nodeSqlite.DatabaseSync(dbPath);
    raw.exec('PRAGMA journal_mode = WAL;');
    raw.exec('PRAGMA foreign_keys = ON;');

    let txDepth = 0;
    const shim = {
      exec: (sql: string) => raw.exec(sql),
      pragma: (stmt: string) => raw.exec(`PRAGMA ${stmt};`),
      prepare: (sql: string) => {
        const st = raw.prepare(sql);
        return {
          get: (...args: unknown[]) => st.get(...args),
          all: (...args: unknown[]) => st.all(...args),
          run: (...args: unknown[]) => {
            const res = st.run(...args);
            return {
              changes: Number(res.changes),
              lastInsertRowid: Number(res.lastInsertRowid),
            };
          },
        };
      },
      transaction: <F extends (...args: never[]) => unknown>(fn: F) => {
        return ((...args: Parameters<F>): ReturnType<F> => {
          const isOuter = txDepth === 0;
          txDepth += 1;
          if (isOuter) raw.exec('BEGIN IMMEDIATE;');
          try {
            const out = fn(...args) as ReturnType<F>;
            txDepth -= 1;
            if (isOuter) raw.exec('COMMIT;');
            return out;
          } catch (err) {
            txDepth -= 1;
            if (isOuter) {
              try {
                raw.exec('ROLLBACK;');
              } catch {
                // ignore rollback failure
              }
            }
            throw err;
          }
        }) as unknown as BetterSqlite3.Transaction<F>;
      },
    };
    return shim as unknown as BetterSqlite3.Database;
  }
}

function generateOrderNo(): string {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `GL${ts}${rand}`;
}

// ==================== SaaS 授权与订阅数据库服务 ====================

export class SaasDatabaseService {
  private db: BetterSqlite3.Database;
  private schemaPath: string;

  constructor(dataDir: string, rootDir: string) {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbPath = path.join(dataDir, 'dispatch-system.sqlite');
    this.schemaPath = path.join(rootDir, 'sql', 'saas_licensing_schema.sql');
    this.db = createCompatibleSqliteDb(dbPath);
    this.initSchemaAndDefaults();
  }

  private initSchemaAndDefaults(): void {
    if (fs.existsSync(this.schemaPath)) {
      const sql = fs.readFileSync(this.schemaPath, 'utf-8');
      this.db.exec(sql);
    }

    const now = Date.now();
    // 默认套餐（仅在空表时初始化）
    const planCountRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM plans`).get() as { cnt: number };
    if ((planCountRow?.cnt || 0) === 0) {
      const insertPlan = this.db.prepare(`
        INSERT INTO plans (
          name, duration_months, price, daily_limit, monthly_limit,
          max_concurrent_tasks, batch_size_limit, max_devices, feature_flags, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `);
      insertPlan.run(
        '月度体验版',
        1,
        299,
        300,
        6000,
        1,
        30,
        1,
        JSON.stringify({ userscript: true, staffAccounts: false, exportData: true, modules: ['collector'] }),
        now,
        now
      );
      insertPlan.run(
        '季度专业版',
        3,
        799,
        1000,
        25000,
        2,
        30,
        3,
        JSON.stringify({ userscript: true, staffAccounts: true, exportData: true, modules: ['collector', 'dispatch'] }),
        now,
        now
      );
      insertPlan.run(
        '年度旗舰版',
        12,
        2699,
        5000,
        120000,
        5,
        30,
        10,
        JSON.stringify({ userscript: true, staffAccounts: true, exportData: true, modules: ['collector', 'dispatch', 'analytics'] }),
        now,
        now
      );
    }

    // 默认全局策略
    const existingPolicy = this.db
      .prepare(`SELECT value FROM global_policies WHERE key = 'collection_policy'`)
      .get() as { value: string } | undefined;
    if (!existingPolicy) {
      this.db
        .prepare(`INSERT INTO global_policies (key, value, updated_at) VALUES ('collection_policy', ?, ?)`)
        .run(JSON.stringify(DEFAULT_GLOBAL_POLICY), now);
    }
  }

  public checkpointWal(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore
    }
  }

  // ==================== 审计日志 ====================

  public writeAuditLog(params: {
    operatorType: 'admin' | 'tenant' | 'agent' | 'system';
    operatorId?: number | null;
    tenantId?: number | null;
    action: string;
    beforeData?: unknown;
    afterData?: unknown;
    ipAddress?: string;
    userAgent?: string;
  }): void {
    const safeSerialize = (val: unknown): string => {
      if (val === undefined || val === null) return '';
      if (typeof val === 'string') return val.slice(0, 2000);
      try {
        return JSON.stringify(val).slice(0, 2000);
      } catch {
        return '';
      }
    };
    this.db
      .prepare(`
        INSERT INTO audit_logs (
          operator_type, operator_id, tenant_id, action, before_data, after_data, ip_address, user_agent, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        params.operatorType,
        params.operatorId ?? null,
        params.tenantId ?? null,
        params.action,
        safeSerialize(params.beforeData),
        safeSerialize(params.afterData),
        (params.ipAddress || '').slice(0, 128),
        (params.userAgent || '').slice(0, 300),
        Date.now()
      );
  }

  public listAuditLogs(params: { tenantId?: number; action?: string; limit?: number }): AuditLogItem[] {
    const limit = Math.min(300, Math.max(10, Math.floor(params.limit || 100)));
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (params.tenantId) {
      clauses.push('a.tenant_id = ?');
      args.push(params.tenantId);
    }
    if (params.action) {
      clauses.push('a.action LIKE ?');
      args.push(`%${params.action.trim()}%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT a.*, t.tenant_name
        FROM audit_logs a
        LEFT JOIN tenants t ON t.id = a.tenant_id
        ${where}
        ORDER BY a.created_at DESC
        LIMIT ?
      `)
      .all(...args, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      operatorType: r.operator_type as AuditLogItem['operatorType'],
      operatorId: r.operator_id !== null ? Number(r.operator_id) : null,
      tenantId: r.tenant_id !== null ? Number(r.tenant_id) : null,
      tenantName: String(r.tenant_name || ''),
      action: String(r.action || ''),
      beforeData: String(r.before_data || ''),
      afterData: String(r.after_data || ''),
      ipAddress: String(r.ip_address || ''),
      userAgent: String(r.user_agent || ''),
      createdAt: Number(r.created_at || 0),
    }));
  }

  // ==================== 通知与到期提醒 ====================

  public createNotification(params: {
    tenantId: number;
    type: string;
    title: string;
    content: string;
    dedupeKey?: string;
  }): boolean {
    const dedupe = (params.dedupeKey || '').trim();
    if (dedupe) {
      const exists = this.db
        .prepare(`SELECT id FROM notifications WHERE tenant_id = ? AND dedupe_key = ? LIMIT 1`)
        .get(params.tenantId, dedupe);
      if (exists) return false;
    }
    this.db
      .prepare(`
        INSERT INTO notifications (tenant_id, type, title, content, dedupe_key, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'unread', ?)
      `)
      .run(params.tenantId, params.type, params.title, params.content, dedupe, Date.now());
    return true;
  }

  public listNotifications(tenantId: number, limit = 50): NotificationItem[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM notifications
        WHERE tenant_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: Number(r.tenant_id),
      type: String(r.type || ''),
      title: String(r.title || ''),
      content: String(r.content || ''),
      status: r.status === 'read' ? 'read' : 'unread',
      readAt: r.read_at ? Number(r.read_at) : null,
      createdAt: Number(r.created_at || 0),
    }));
  }

  public markNotificationRead(tenantId: number, notificationId: number): void {
    this.db
      .prepare(`
        UPDATE notifications
        SET status = 'read', read_at = ?
        WHERE id = ? AND tenant_id = ?
      `)
      .run(Date.now(), notificationId, tenantId);
  }

  // ==================== 全局采集策略 ====================

  public getGlobalPolicy(): GlobalCollectionPolicy {
    const row = this.db
      .prepare(`SELECT value FROM global_policies WHERE key = 'collection_policy'`)
      .get() as { value: string } | undefined;
    if (!row?.value) return { ...DEFAULT_GLOBAL_POLICY };
    try {
      const parsed = JSON.parse(row.value) as Partial<GlobalCollectionPolicy>;
      return {
        ...DEFAULT_GLOBAL_POLICY,
        ...parsed,
        forbiddenWindows: Array.isArray(parsed.forbiddenWindows) ? parsed.forbiddenWindows : [],
      };
    } catch {
      return { ...DEFAULT_GLOBAL_POLICY };
    }
  }

  public updateGlobalPolicy(
    patch: Partial<GlobalCollectionPolicy>,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): GlobalCollectionPolicy {
    const before = this.getGlobalPolicy();
    const merged: GlobalCollectionPolicy = {
      ...before,
      allowedWindowStart: String(patch.allowedWindowStart ?? before.allowedWindowStart).trim() || '00:00',
      allowedWindowEnd: String(patch.allowedWindowEnd ?? before.allowedWindowEnd).trim() || '23:59',
      forbiddenWindows: Array.isArray(patch.forbiddenWindows) ? patch.forbiddenWindows.slice(0, 10) : before.forbiddenWindows,
      maxDailyRunMinutes: Math.min(1440, Math.max(10, Math.floor(Number(patch.maxDailyRunMinutes ?? before.maxDailyRunMinutes)))),
      taskIntervalSeconds: Math.min(3600, Math.max(5, Math.floor(Number(patch.taskIntervalSeconds ?? before.taskIntervalSeconds)))),
      randomDelayMinMs: Math.max(0, Math.floor(Number(patch.randomDelayMinMs ?? before.randomDelayMinMs))),
      randomDelayMaxMs: Math.max(100, Math.floor(Number(patch.randomDelayMaxMs ?? before.randomDelayMaxMs))),
      maxGlobalConcurrency: Math.min(100, Math.max(1, Math.floor(Number(patch.maxGlobalConcurrency ?? before.maxGlobalConcurrency)))),
      maxRequestsPerMinute: Math.min(600, Math.max(5, Math.floor(Number(patch.maxRequestsPerMinute ?? before.maxRequestsPerMinute)))),
      defaultOfflineGraceMinutes: Math.min(240, Math.max(1, Math.floor(Number(patch.defaultOfflineGraceMinutes ?? before.defaultOfflineGraceMinutes)))),
      defaultDataRetentionDays: Math.min(365, Math.max(1, Math.floor(Number(patch.defaultDataRetentionDays ?? before.defaultDataRetentionDays)))),
      expirePolicy: patch.expirePolicy === 'auto_clear_after_retention' ? 'auto_clear_after_retention' : 'freeze_only',
      webhookUrl: String(patch.webhookUrl ?? before.webhookUrl).trim().slice(0, 500),
      pollIntervalSeconds: Math.min(120, Math.max(15, Math.floor(Number(patch.pollIntervalSeconds ?? before.pollIntervalSeconds)))),
    };
    if (merged.randomDelayMaxMs < merged.randomDelayMinMs) {
      merged.randomDelayMaxMs = merged.randomDelayMinMs;
    }

    this.db
      .prepare(`
        INSERT INTO global_policies (key, value, updated_at)
        VALUES ('collection_policy', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `)
      .run(JSON.stringify(merged), Date.now());

    this.writeAuditLog({
      operatorType: 'admin',
      operatorId: operatorId ?? null,
      action: 'GLOBAL_POLICY_UPDATE',
      beforeData: before,
      afterData: merged,
      ipAddress,
      userAgent,
    });
    return merged;
  }

  // ==================== 套餐管理 ====================

  private mapPlanRow(r: Record<string, unknown>): SaasPlan {
    return {
      id: Number(r.id),
      name: String(r.name || ''),
      durationMonths: Number(r.duration_months || 1),
      price: Number(r.price || 0),
      dailyLimit: Number(r.daily_limit || 0),
      monthlyLimit: Number(r.monthly_limit || 0),
      maxConcurrentTasks: Number(r.max_concurrent_tasks || 1),
      batchSizeLimit: Number(r.batch_size_limit || 30),
      maxDevices: Number(r.max_devices || 1),
      featureFlags: sanitizeFeatureFlags(r.feature_flags),
      status: r.status === 'disabled' ? 'disabled' : 'active',
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    };
  }

  public listPlans(onlyActive = false): SaasPlan[] {
    const sql = onlyActive
      ? `SELECT * FROM plans WHERE status = 'active' ORDER BY price ASC, id ASC`
      : `SELECT * FROM plans ORDER BY price ASC, id ASC`;
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPlanRow(r));
  }

  public getPlanById(planId: number): SaasPlan | null {
    const row = this.db.prepare(`SELECT * FROM plans WHERE id = ?`).get(planId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapPlanRow(row) : null;
  }

  public createPlan(
    input: {
      name: string;
      durationMonths: number;
      price: number;
      dailyLimit: number;
      monthlyLimit: number;
      maxConcurrentTasks: number;
      batchSizeLimit: number;
      maxDevices: number;
      featureFlags?: Partial<PlanFeatureFlags>;
      status?: PlanStatus;
    },
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): SaasPlan {
    const name = String(input.name || '').trim();
    if (!name) throw new SaasApiError('ERR_BAD_REQUEST', '套餐名称不能为空');
    const exists = this.db.prepare(`SELECT id FROM plans WHERE name = ?`).get(name);
    if (exists) throw new SaasApiError('ERR_CONFLICT', '已存在同名套餐', 409);

    const now = Date.now();
    const flags = sanitizeFeatureFlags(input.featureFlags);
    const res = this.db
      .prepare(`
        INSERT INTO plans (
          name, duration_months, price, daily_limit, monthly_limit,
          max_concurrent_tasks, batch_size_limit, max_devices, feature_flags, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        name,
        Math.max(1, Math.floor(Number(input.durationMonths) || 1)),
        Math.max(0, Number(input.price) || 0),
        Math.max(1, Math.floor(Number(input.dailyLimit) || 500)),
        Math.max(1, Math.floor(Number(input.monthlyLimit) || 10000)),
        Math.max(1, Math.floor(Number(input.maxConcurrentTasks) || 1)),
        Math.min(100, Math.max(1, Math.floor(Number(input.batchSizeLimit) || 30))),
        Math.max(1, Math.floor(Number(input.maxDevices) || 1)),
        JSON.stringify(flags),
        input.status === 'disabled' ? 'disabled' : 'active',
        now,
        now
      );

    const created = this.getPlanById(Number(res.lastInsertRowid))!;
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      action: 'PLAN_CREATE',
      afterData: created,
      ipAddress,
      userAgent,
    });
    return created;
  }

  public updatePlan(
    planId: number,
    patch: Partial<{
      name: string;
      durationMonths: number;
      price: number;
      dailyLimit: number;
      monthlyLimit: number;
      maxConcurrentTasks: number;
      batchSizeLimit: number;
      maxDevices: number;
      featureFlags: Partial<PlanFeatureFlags>;
      status: PlanStatus;
    }>,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): SaasPlan {
    const before = this.getPlanById(planId);
    if (!before) throw new SaasApiError('ERR_NOT_FOUND', '套餐不存在', 404);
    const nextName = patch.name !== undefined ? String(patch.name).trim() || before.name : before.name;
    const nextFlags = patch.featureFlags
      ? sanitizeFeatureFlags({ ...before.featureFlags, ...patch.featureFlags })
      : before.featureFlags;
    const now = Date.now();

    this.db
      .prepare(`
        UPDATE plans SET
          name = ?, duration_months = ?, price = ?, daily_limit = ?, monthly_limit = ?,
          max_concurrent_tasks = ?, batch_size_limit = ?, max_devices = ?, feature_flags = ?,
          status = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextName,
        Math.max(1, Math.floor(Number(patch.durationMonths ?? before.durationMonths))),
        Math.max(0, Number(patch.price ?? before.price)),
        Math.max(1, Math.floor(Number(patch.dailyLimit ?? before.dailyLimit))),
        Math.max(1, Math.floor(Number(patch.monthlyLimit ?? before.monthlyLimit))),
        Math.max(1, Math.floor(Number(patch.maxConcurrentTasks ?? before.maxConcurrentTasks))),
        Math.min(100, Math.max(1, Math.floor(Number(patch.batchSizeLimit ?? before.batchSizeLimit)))),
        Math.max(1, Math.floor(Number(patch.maxDevices ?? before.maxDevices))),
        JSON.stringify(nextFlags),
        patch.status === 'disabled' ? 'disabled' : patch.status === 'active' ? 'active' : before.status,
        now,
        planId
      );

    const after = this.getPlanById(planId)!;
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      action: 'PLAN_UPDATE',
      beforeData: before,
      afterData: after,
      ipAddress,
      userAgent,
    });
    return after;
  }

  // ==================== 到期扫描与提醒 ====================

  public runExpiryAndReminderSweep(): { expiredCount: number; remindersSent: number } {
    const now = Date.now();
    const todayKey = formatDateKey(now);
    const activeRows = this.db
      .prepare(`SELECT id, tenant_name, username, status, expire_at FROM tenants WHERE expire_at IS NOT NULL`)
      .all() as Array<{ id: number; tenant_name: string; username: string; status: TenantStatus; expire_at: number }>;

    let expiredCount = 0;
    let remindersSent = 0;

    for (const row of activeRows) {
      const expireAt = Number(row.expire_at);
      if (expireAt <= now) {
        if (row.status === 'ACTIVE' || row.status === 'SUSPENDED') {
          this.db.transaction(() => {
            this.db
              .prepare(`UPDATE tenants SET status = 'EXPIRED', remote_paused = 1, updated_at = ? WHERE id = ?`)
              .run(now, row.id);
            this.db
              .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
              .run(now, row.id);
            this.db
              .prepare(`UPDATE tenant_tasks SET status = 'frozen', updated_at = ? WHERE tenant_id = ? AND status IN ('running','paused')`)
              .run(now, row.id);
          })();
          this.createNotification({
            tenantId: row.id,
            type: 'expired',
            title: '订阅已到期 · 采集任务已冻结',
            content: '您的账号订阅已到期，正在运行的采集任务已自动停止并冻结，请联系平台续费恢复。',
            dedupeKey: `expired:${todayKey}`,
          });
          this.writeAuditLog({
            operatorType: 'system',
            tenantId: row.id,
            action: 'TENANT_AUTO_EXPIRED',
            beforeData: { status: row.status },
            afterData: { status: 'EXPIRED', expireAt },
          });
          expiredCount += 1;
        }
        continue;
      }

      if (row.status !== 'ACTIVE') continue;
      const daysLeft = computeRemainingDays(expireAt, now);
      if (daysLeft === 7 || daysLeft === 3 || daysLeft === 1 || daysLeft === 0) {
        const typeKey = `expire_${daysLeft}d`;
        const title =
          daysLeft === 0
            ? '订阅今日到期提醒'
            : `订阅将于 ${daysLeft} 天后到期`;
        const created = this.createNotification({
          tenantId: row.id,
          type: typeKey,
          title,
          content: `您的订阅到期时间为 ${new Date(expireAt).toLocaleString('zh-CN')}，请及时续费以免采集任务中断。`,
          dedupeKey: `${typeKey}:${todayKey}`,
        });
        if (created) remindersSent += 1;
      }
    }

    return { expiredCount, remindersSent };
  }

  // ==================== 租户管理 (Total Admin) ====================

  private getTenantUsageStats(tenantId: number, nowMs = Date.now()): {
    todayCollected: number;
    monthCollected: number;
    monthFailed: number;
  } {
    const todayKey = formatDateKey(nowMs);
    const monthPrefix = `${formatMonthPrefix(nowMs)}%`;
    const todayRow = this.db
      .prepare(`SELECT collected_count FROM usage_records WHERE tenant_id = ? AND date = ?`)
      .get(tenantId, todayKey) as { collected_count: number } | undefined;
    const monthRow = this.db
      .prepare(`
        SELECT COALESCE(SUM(collected_count), 0) AS col_sum, COALESCE(SUM(failed_count), 0) AS fail_sum
        FROM usage_records WHERE tenant_id = ? AND date LIKE ?
      `)
      .get(tenantId, monthPrefix) as { col_sum: number; fail_sum: number } | undefined;
    return {
      todayCollected: Number(todayRow?.collected_count || 0),
      monthCollected: Number(monthRow?.col_sum || 0),
      monthFailed: Number(monthRow?.fail_sum || 0),
    };
  }

  private mapTenantRow(r: Record<string, unknown>, nowMs = Date.now()): SaasTenantSummary {
    const id = Number(r.id);
    const expireAt = r.expire_at ? Number(r.expire_at) : null;
    const usage = this.getTenantUsageStats(id, nowMs);
    const devRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM tenant_devices WHERE tenant_id = ? AND status = 'active'`)
      .get(id) as { cnt: number };
    const orderRow = this.db
      .prepare(`SELECT payment_status FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(id) as { payment_status: PaymentStatus } | undefined;

    const plan = r.plan_id ? this.getPlanById(Number(r.plan_id)) : null;

    return {
      id,
      tenantName: String(r.tenant_name || ''),
      contactName: String(r.contact_name || ''),
      contactPhoneMasked: maskPhone(String(r.contact_phone || '')),
      contactEmailMasked: maskEmail(String(r.contact_email || '')),
      username: String(r.username || ''),
      status: String(r.status || 'ACTIVE') as TenantStatus,
      planId: r.plan_id ? Number(r.plan_id) : null,
      planName: plan?.name || '未分配套餐',
      planLimits: plan
        ? {
            dailyLimit: plan.dailyLimit,
            monthlyLimit: plan.monthlyLimit,
            maxConcurrentTasks: plan.maxConcurrentTasks,
            batchSizeLimit: plan.batchSizeLimit,
            maxDevices: plan.maxDevices,
            featureFlags: plan.featureFlags,
          }
        : undefined,
      startAt: r.start_at ? Number(r.start_at) : null,
      expireAt,
      remainingDays: computeRemainingDays(expireAt, nowMs),
      lastLoginAt: r.last_login_at ? Number(r.last_login_at) : null,
      lastAuthOkAt: r.last_auth_ok_at ? Number(r.last_auth_ok_at) : null,
      offlineGraceMinutes: Number(r.offline_grace_minutes || 15),
      dataRetentionDays: Number(r.data_retention_days || 30),
      credentialCleared: Number(r.credential_cleared || 0) === 1,
      remotePaused: Number(r.remote_paused || 0) === 1,
      activeDeviceCount: Number(devRow?.cnt || 0),
      todayCollectedCount: usage.todayCollected,
      monthCollectedCount: usage.monthCollected,
      monthFailedCount: usage.monthFailed,
      paymentStatus: orderRow?.payment_status || 'none',
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    };
  }

  public listTenants(filters?: { status?: string; search?: string }): SaasTenantSummary[] {
    this.runExpiryAndReminderSweep();
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (filters?.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      args.push(filters.status);
    }
    if (filters?.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      clauses.push('(lower(tenant_name) LIKE ? OR lower(username) LIKE ? OR lower(contact_name) LIKE ?)');
      args.push(q, q, q);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM tenants ${where} ORDER BY created_at DESC`)
      .all(...args) as Array<Record<string, unknown>>;
    const now = Date.now();
    return rows.map((r) => this.mapTenantRow(r, now));
  }

  public getTenantDetail(tenantId: number): {
    tenant: SaasTenantSummary;
    devices: TenantDeviceItem[];
    recentOrders: SubscriptionOrder[];
    recentCommands: RemoteCommandItem[];
    tasks: TenantTaskItem[];
  } {
    this.runExpiryAndReminderSweep();
    const row = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    return {
      tenant: this.mapTenantRow(row),
      devices: this.listTenantDevices(tenantId),
      recentOrders: this.listOrders({ tenantId, limit: 20 }),
      recentCommands: this.listRemoteCommands({ tenantId, limit: 30 }),
      tasks: this.listTenantTasks(tenantId),
    };
  }

  public createTenant(
    input: {
      tenantName: string;
      contactName?: string;
      contactPhone?: string;
      contactEmail?: string;
      username: string;
      password: string;
      planId: number;
      startAt?: number;
      expireAt?: number;
      durationMonths?: number;
      amount?: number;
      paymentMethod?: PaymentMethod;
      proofRef?: string;
      remark?: string;
      offlineGraceMinutes?: number;
      dataRetentionDays?: number;
    },
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): { tenant: SaasTenantSummary; agentToken: string; order: SubscriptionOrder } {
    const tenantName = String(input.tenantName || '').trim();
    const username = String(input.username || '').trim();
    const password = String(input.password || '').trim();
    if (!tenantName || !username || password.length < 6) {
      throw new SaasApiError('ERR_BAD_REQUEST', '租户名称、登录账号不能为空，且初始密码至少 6 位');
    }
    const existing = this.db.prepare(`SELECT id FROM tenants WHERE lower(username) = lower(?)`).get(username);
    if (existing) throw new SaasApiError('ERR_CONFLICT', '该登录账号已存在', 409);

    const plan = this.getPlanById(Number(input.planId));
    if (!plan) throw new SaasApiError('ERR_BAD_REQUEST', '请选择有效套餐');

    const policy = this.getGlobalPolicy();
    const now = Date.now();
    const startAt = input.startAt ? Number(input.startAt) : now;
    const durationMonths = Math.max(1, Math.floor(Number(input.durationMonths || plan.durationMonths || 1)));
    const expireAt = input.expireAt ? Number(input.expireAt) : addNaturalMonths(startAt, durationMonths);
    const agentToken = `glt_${crypto.randomBytes(24).toString('hex')}`;
    const orderNo = generateOrderNo();

    let newTenantId = 0;
    let newOrderId = 0;

    this.db.transaction(() => {
      const res = this.db
        .prepare(`
          INSERT INTO tenants (
            tenant_name, contact_name, contact_phone, contact_email, username, password_hash,
            status, plan_id, start_at, expire_at, last_auth_ok_at, offline_grace_minutes,
            data_retention_days, credential_cleared, remote_paused, token_version, agent_token_hash,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, 0, 0, 1, ?, ?, ?, ?)
        `)
        .run(
          tenantName,
          String(input.contactName || '').trim(),
          encryptPii(String(input.contactPhone || '')),
          encryptPii(String(input.contactEmail || '')),
          username,
          hashPasswordScrypt(password),
          plan.id,
          startAt,
          expireAt,
          now,
          Math.max(1, Math.floor(Number(input.offlineGraceMinutes ?? policy.defaultOfflineGraceMinutes))),
          Math.max(1, Math.floor(Number(input.dataRetentionDays ?? policy.defaultDataRetentionDays))),
          sha256Hex(agentToken),
          operatorId ?? null,
          now,
          now
        );
      newTenantId = Number(res.lastInsertRowid);

      const orderRes = this.db
        .prepare(`
          INSERT INTO subscriptions (
            tenant_id, plan_id, order_no, amount, payment_method, payment_status,
            proof_ref, paid_at, start_at, expire_at, duration_months, operator_id, remark, created_at
          ) VALUES (?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          newTenantId,
          plan.id,
          orderNo,
          Math.max(0, Number(input.amount ?? plan.price)),
          input.paymentMethod || 'manual',
          String(input.proofRef || '').trim().slice(0, 500),
          now,
          startAt,
          expireAt,
          durationMonths,
          operatorId ?? null,
          String(input.remark || '开通新租户').trim().slice(0, 500),
          now
        );
      newOrderId = Number(orderRes.lastInsertRowid);
    })();

    this.createNotification({
      tenantId: newTenantId,
      type: 'system',
      title: '账号开通成功',
      content: `已开通【${plan.name}】，有效期至 ${new Date(expireAt).toLocaleString('zh-CN')}。`,
    });

    const tenant = this.getTenantDetail(newTenantId).tenant;
    const order = this.listOrders({ tenantId: newTenantId, limit: 1 })[0];
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId: newTenantId,
      action: 'TENANT_CREATE',
      afterData: { tenantName, username, planId: plan.id, startAt, expireAt, orderNo, orderId: newOrderId },
      ipAddress,
      userAgent,
    });
    return { tenant, agentToken, order };
  }

  public updateTenant(
    tenantId: number,
    patch: Partial<{
      tenantName: string;
      contactName: string;
      contactPhone: string;
      contactEmail: string;
      planId: number;
      startAt: number;
      expireAt: number;
      offlineGraceMinutes: number;
      dataRetentionDays: number;
      status: TenantStatus;
    }>,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): SaasTenantSummary {
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const before = this.mapTenantRow(raw);
    const now = Date.now();

    this.db
      .prepare(`
        UPDATE tenants SET
          tenant_name = ?,
          contact_name = ?,
          contact_phone = ?,
          contact_email = ?,
          plan_id = ?,
          start_at = ?,
          expire_at = ?,
          offline_grace_minutes = ?,
          data_retention_days = ?,
          status = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.tenantName !== undefined ? String(patch.tenantName).trim() || before.tenantName : before.tenantName,
        patch.contactName !== undefined ? String(patch.contactName).trim() : before.contactName,
        patch.contactPhone !== undefined ? encryptPii(patch.contactPhone) : String(raw.contact_phone || ''),
        patch.contactEmail !== undefined ? encryptPii(patch.contactEmail) : String(raw.contact_email || ''),
        patch.planId !== undefined ? Number(patch.planId) : before.planId,
        patch.startAt !== undefined ? Number(patch.startAt) : before.startAt,
        patch.expireAt !== undefined ? Number(patch.expireAt) : before.expireAt,
        patch.offlineGraceMinutes !== undefined
          ? Math.max(1, Math.floor(Number(patch.offlineGraceMinutes)))
          : before.offlineGraceMinutes,
        patch.dataRetentionDays !== undefined
          ? Math.max(1, Math.floor(Number(patch.dataRetentionDays)))
          : before.dataRetentionDays,
        patch.status || before.status,
        now,
        tenantId
      );

    const after = this.getTenantDetail(tenantId).tenant;
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: 'TENANT_UPDATE',
      beforeData: { tenantName: before.tenantName, planId: before.planId, expireAt: before.expireAt, status: before.status },
      afterData: { tenantName: after.tenantName, planId: after.planId, expireAt: after.expireAt, status: after.status },
      ipAddress,
      userAgent,
    });
    return after;
  }

  public renewTenant(
    tenantId: number,
    input: {
      planId?: number;
      startAt?: number;
      expireAt?: number;
      durationMonths?: number;
      amount?: number;
      paymentMethod?: PaymentMethod;
      proofRef?: string;
      remark?: string;
    },
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): { tenant: SaasTenantSummary; order: SubscriptionOrder } {
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const planId = Number(input.planId || raw.plan_id || 0);
    const plan = this.getPlanById(planId);
    if (!plan) throw new SaasApiError('ERR_BAD_REQUEST', '请选择有效套餐');

    const now = Date.now();
    const curExpire = raw.expire_at ? Number(raw.expire_at) : 0;
    const baseStart = input.startAt ? Number(input.startAt) : Math.max(now, curExpire);
    const durationMonths = Math.max(1, Math.floor(Number(input.durationMonths || plan.durationMonths || 1)));
    const newExpire = input.expireAt ? Number(input.expireAt) : addNaturalMonths(baseStart, durationMonths);
    const orderNo = generateOrderNo();

    this.db.transaction(() => {
      const nextStatus: TenantStatus =
        Number(raw.credential_cleared || 0) === 1 ? 'PENDING_REPROVISION' : 'ACTIVE';
      this.db
        .prepare(`
          UPDATE tenants SET
            plan_id = ?,
            start_at = COALESCE(start_at, ?),
            expire_at = ?,
            status = ?,
            remote_paused = CASE WHEN ? = 'ACTIVE' THEN 0 ELSE remote_paused END,
            updated_at = ?
          WHERE id = ?
        `)
        .run(plan.id, baseStart, newExpire, nextStatus, nextStatus, now, tenantId);

      this.db
        .prepare(`
          INSERT INTO subscriptions (
            tenant_id, plan_id, order_no, amount, payment_method, payment_status,
            proof_ref, paid_at, start_at, expire_at, duration_months, operator_id, remark, created_at
          ) VALUES (?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          tenantId,
          plan.id,
          orderNo,
          Math.max(0, Number(input.amount ?? plan.price)),
          input.paymentMethod || 'manual',
          String(input.proofRef || '').trim().slice(0, 500),
          now,
          baseStart,
          newExpire,
          durationMonths,
          operatorId ?? null,
          String(input.remark || '手动续费').trim().slice(0, 500),
          now
        );
    })();

    this.createNotification({
      tenantId,
      type: 'order',
      title: '续费成功',
      content: `已续费【${plan.name}】${durationMonths} 个月，最新到期时间：${new Date(newExpire).toLocaleString('zh-CN')}。`,
    });

    const tenant = this.getTenantDetail(tenantId).tenant;
    const order = this.listOrders({ tenantId, limit: 1 })[0];
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: 'TENANT_RENEW',
      beforeData: { expireAt: raw.expire_at, status: raw.status },
      afterData: { planId: plan.id, durationMonths, newExpire, orderNo, amount: order.amount },
      ipAddress,
      userAgent,
    });
    return { tenant, order };
  }

  public setTenantStatus(
    tenantId: number,
    nextStatus: TenantStatus,
    reason: string,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): SaasTenantSummary {
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const now = Date.now();
    this.db.transaction(() => {
      const pauseFlag = nextStatus === 'ACTIVE' ? 0 : 1;
      this.db
        .prepare(`UPDATE tenants SET status = ?, remote_paused = ?, updated_at = ? WHERE id = ?`)
        .run(nextStatus, pauseFlag, now, tenantId);
      if (nextStatus !== 'ACTIVE') {
        this.db
          .prepare(`UPDATE tenant_tasks SET status = 'frozen', updated_at = ? WHERE tenant_id = ? AND status = 'running'`)
          .run(now, tenantId);
      }
      if (nextStatus === 'DISABLED' || nextStatus === 'EXPIRED') {
        this.db
          .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
          .run(now, tenantId);
      }
    })();

    const after = this.getTenantDetail(tenantId).tenant;
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: `TENANT_STATUS_${nextStatus}`,
      beforeData: { status: raw.status },
      afterData: { status: nextStatus, reason },
      ipAddress,
      userAgent,
    });
    return after;
  }

  public resetTenantPassword(
    tenantId: number,
    newPassword: string,
    opts?: { reprovisionActive?: boolean; expireAt?: number; planId?: number },
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): { tenant: SaasTenantSummary; agentToken?: string } {
    if (!newPassword || newPassword.trim().length < 6) {
      throw new SaasApiError('ERR_BAD_REQUEST', '新密码长度至少为 6 位');
    }
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const now = Date.now();
    let newAgentToken: string | undefined;

    this.db.transaction(() => {
      if (opts?.reprovisionActive) {
        newAgentToken = `glt_${crypto.randomBytes(24).toString('hex')}`;
        const nextExpire = opts.expireAt || (raw.expire_at && Number(raw.expire_at) > now ? Number(raw.expire_at) : addNaturalMonths(now, 1));
        this.db
          .prepare(`
            UPDATE tenants SET
              password_hash = ?, credential_cleared = 0, status = 'ACTIVE', remote_paused = 0,
              plan_id = COALESCE(?, plan_id), expire_at = ?,
              agent_token_hash = ?, token_version = token_version + 1, updated_at = ?
            WHERE id = ?
          `)
          .run(hashPasswordScrypt(newPassword.trim()), opts.planId ?? null, nextExpire, sha256Hex(newAgentToken), now, tenantId);
      } else {
        this.db
          .prepare(`
            UPDATE tenants SET password_hash = ?, credential_cleared = 0, token_version = token_version + 1, updated_at = ?
            WHERE id = ?
          `)
          .run(hashPasswordScrypt(newPassword.trim()), now, tenantId);
      }
      this.db
        .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
        .run(now, tenantId);
    })();

    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: opts?.reprovisionActive ? 'TENANT_REPROVISION' : 'TENANT_RESET_PASSWORD',
      afterData: { credentialCleared: false, reprovisioned: Boolean(opts?.reprovisionActive) },
      ipAddress,
      userAgent,
    });
    return { tenant: this.getTenantDetail(tenantId).tenant, agentToken: newAgentToken };
  }

  public clearTenantCredentials(
    tenantId: number,
    opts: { reason?: string; deleteBusinessData?: boolean },
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): SaasTenantSummary {
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const now = Date.now();
    const deleteData = Boolean(opts.deleteBusinessData);

    this.db.transaction(() => {
      // 1. 清空密码哈希、采集授权令牌、提升令牌版本、标记待重新开通
      this.db
        .prepare(`
          UPDATE tenants SET
            password_hash = '',
            agent_token_hash = '',
            credential_cleared = 1,
            status = 'PENDING_REPROVISION',
            remote_paused = 1,
            remote_kicked_at = ?,
            token_version = token_version + 1,
            updated_at = ?
          WHERE id = ?
        `)
        .run(now, now, tenantId);

      // 2. 撤销全部会话与刷新令牌
      this.db
        .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
        .run(now, tenantId);

      // 3. 撤销并解绑全部设备
      this.db
        .prepare(`UPDATE tenant_devices SET status = 'revoked', token_hash = '' WHERE tenant_id = ?`)
        .run(tenantId);

      // 4. 停止全部运行中的任务
      this.db
        .prepare(`UPDATE tenant_tasks SET status = 'stopped', updated_at = ? WHERE tenant_id = ?`)
        .run(now, tenantId);

      // 5. 业务数据默认保留，仅当总后台显式勾选 deleteBusinessData 时才清理
      if (deleteData) {
        this.db.prepare(`DELETE FROM tenant_streamers WHERE tenant_id = ?`).run(tenantId);
        this.db.prepare(`DELETE FROM tenant_tasks WHERE tenant_id = ?`).run(tenantId);
      }
    })();

    this.issueRemoteCommand({
      tenantId,
      commandType: 'CLEAR_CREDENTIALS',
      payload: { reason: opts.reason || '总后台执行凭证清零' },
      issuedBy: operatorId,
      ipAddress,
      userAgent,
      skipStateSideEffect: true,
    });

    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: 'TENANT_CLEAR_CREDENTIALS',
      beforeData: { status: raw.status, credentialCleared: raw.credential_cleared },
      afterData: { status: 'PENDING_REPROVISION', credentialCleared: true, deleteBusinessData: deleteData, reason: opts.reason || '' },
      ipAddress,
      userAgent,
    });
    return this.getTenantDetail(tenantId).tenant;
  }

  public resetTenantAgentToken(
    tenantId: number,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): { agentToken: string; tenant: SaasTenantSummary } {
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    const now = Date.now();
    const newToken = `glt_${crypto.randomBytes(24).toString('hex')}`;

    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE tenants SET agent_token_hash = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?`)
        .run(sha256Hex(newToken), now, tenantId);
      this.db
        .prepare(`UPDATE tenant_devices SET status = 'revoked', token_hash = '' WHERE tenant_id = ?`)
        .run(tenantId);
      this.db
        .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
        .run(now, tenantId);
    })();

    this.issueRemoteCommand({
      tenantId,
      commandType: 'RESET_TOKEN',
      payload: { reason: '令牌已重置，旧设备已失效' },
      issuedBy: operatorId,
      ipAddress,
      userAgent,
      skipStateSideEffect: true,
    });

    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: 'TENANT_RESET_TOKEN',
      afterData: { tokenRotated: true },
      ipAddress,
      userAgent,
    });
    return { agentToken: newToken, tenant: this.getTenantDetail(tenantId).tenant };
  }

  public kickTenant(
    tenantId: number,
    reason: string,
    operatorId?: number,
    ipAddress?: string,
    userAgent?: string
  ): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE tenants SET remote_kicked_at = ?, remote_paused = 1, token_version = token_version + 1, updated_at = ? WHERE id = ?`)
        .run(now, now, tenantId);
      this.db
        .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
        .run(now, tenantId);
      this.db
        .prepare(`UPDATE tenant_tasks SET status = 'paused', updated_at = ? WHERE tenant_id = ? AND status = 'running'`)
        .run(now, tenantId);
    })();

    this.issueRemoteCommand({
      tenantId,
      commandType: 'KICK',
      payload: { reason },
      issuedBy: operatorId,
      ipAddress,
      userAgent,
      skipStateSideEffect: true,
    });
  }

  // ==================== 远程指令 ====================

  public issueRemoteCommand(params: {
    tenantId: number;
    commandType: RemoteCommandType;
    payload?: Record<string, unknown>;
    ttlSeconds?: number;
    issuedBy?: number;
    ipAddress?: string;
    userAgent?: string;
    skipStateSideEffect?: boolean;
  }): RemoteCommandItem {
    const tenant = this.db.prepare(`SELECT id, status FROM tenants WHERE id = ?`).get(params.tenantId) as
      | { id: number; status: TenantStatus }
      | undefined;
    if (!tenant) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);

    const now = Date.now();
    const expiresAt = now + Math.max(30, Math.min(86400, Number(params.ttlSeconds || 600))) * 1000;
    const payloadObj = params.payload || {};
    const payloadJson = JSON.stringify(payloadObj);
    const idempotencyKey = crypto.randomBytes(16).toString('hex');
    const signature = signRemoteCommand({
      tenantId: params.tenantId,
      commandType: params.commandType,
      idempotencyKey,
      expiresAt,
      payloadJson,
    });

    const res = this.db
      .prepare(`
        INSERT INTO remote_commands (
          tenant_id, command_type, payload, idempotency_key, signature,
          expires_at, status, issued_by, issued_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `)
      .run(
        params.tenantId,
        params.commandType,
        payloadJson,
        idempotencyKey,
        signature,
        expiresAt,
        params.issuedBy ?? null,
        now,
        now
      );

    if (!params.skipStateSideEffect) {
      if (params.commandType === 'PAUSE') {
        this.db.prepare(`UPDATE tenants SET remote_paused = 1, updated_at = ? WHERE id = ?`).run(now, params.tenantId);
        this.db.prepare(`UPDATE tenant_tasks SET status = 'paused', updated_at = ? WHERE tenant_id = ? AND status = 'running'`).run(now, params.tenantId);
      } else if (params.commandType === 'STOP') {
        this.db.prepare(`UPDATE tenants SET remote_paused = 1, updated_at = ? WHERE id = ?`).run(now, params.tenantId);
        this.db.prepare(`UPDATE tenant_tasks SET status = 'stopped', updated_at = ? WHERE tenant_id = ? AND status IN ('running','paused')`).run(now, params.tenantId);
      } else if (params.commandType === 'START') {
        this.db.prepare(`UPDATE tenants SET remote_paused = 0, updated_at = ? WHERE id = ? AND status = 'ACTIVE'`).run(now, params.tenantId);
      } else if (params.commandType === 'DISABLE') {
        this.setTenantStatus(params.tenantId, 'DISABLED', '远程禁用指令', params.issuedBy, params.ipAddress, params.userAgent);
      }
    }

    this.writeAuditLog({
      operatorType: 'admin',
      operatorId: params.issuedBy,
      tenantId: params.tenantId,
      action: `REMOTE_CMD_${params.commandType}`,
      afterData: { commandId: Number(res.lastInsertRowid), idempotencyKey, payload: payloadObj },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return this.listRemoteCommands({ tenantId: params.tenantId, limit: 1 })[0];
  }

  public listRemoteCommands(params?: {
    tenantId?: number;
    onlyPending?: boolean;
    limit?: number;
  }): RemoteCommandItem[] {
    const now = Date.now();
    // Mark expired pending commands
    this.db
      .prepare(`UPDATE remote_commands SET status = 'expired' WHERE status IN ('pending','delivered') AND expires_at < ?`)
      .run(now);

    const clauses: string[] = [];
    const args: unknown[] = [];
    if (params?.tenantId) {
      clauses.push('c.tenant_id = ?');
      args.push(params.tenantId);
    }
    if (params?.onlyPending) {
      clauses.push(`c.status IN ('pending','delivered') AND c.expires_at >= ?`);
      args.push(now);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(200, Math.max(1, Number(params?.limit || 50)));
    const rows = this.db
      .prepare(`
        SELECT c.*, t.tenant_name
        FROM remote_commands c
        LEFT JOIN tenants t ON t.id = c.tenant_id
        ${where}
        ORDER BY c.issued_at DESC
        LIMIT ?
      `)
      .all(...args, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(String(r.payload || '{}'));
      } catch {
        payload = {};
      }
      return {
        id: Number(r.id),
        tenantId: Number(r.tenant_id),
        tenantName: String(r.tenant_name || ''),
        commandType: r.command_type as RemoteCommandType,
        payload,
        idempotencyKey: String(r.idempotency_key || ''),
        signature: String(r.signature || ''),
        expiresAt: Number(r.expires_at || 0),
        status: r.status as RemoteCommandStatus,
        issuedBy: r.issued_by !== null ? Number(r.issued_by) : null,
        issuedAt: Number(r.issued_at || 0),
        executedAt: r.executed_at ? Number(r.executed_at) : null,
        result: String(r.result || ''),
        createdAt: Number(r.created_at || 0),
      };
    });
  }

  public reportCommandResult(tenantId: number, commandId: number, ok: boolean, resultText: string): void {
    const now = Date.now();
    this.db
      .prepare(`
        UPDATE remote_commands
        SET status = ?, executed_at = ?, result = ?
        WHERE id = ? AND tenant_id = ?
      `)
      .run(ok ? 'executed' : 'failed', now, String(resultText || '').slice(0, 500), commandId, tenantId);
  }

  // ==================== 订单与续费申请 ====================

  public listOrders(params?: { tenantId?: number; status?: string; limit?: number }): SubscriptionOrder[] {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (params?.tenantId) {
      clauses.push('s.tenant_id = ?');
      args.push(params.tenantId);
    }
    if (params?.status) {
      clauses.push('s.payment_status = ?');
      args.push(params.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(200, Math.max(1, Number(params?.limit || 100)));
    const rows = this.db
      .prepare(`
        SELECT s.*, t.tenant_name, t.username AS tenant_username, p.name AS plan_name
        FROM subscriptions s
        LEFT JOIN tenants t ON t.id = s.tenant_id
        LEFT JOIN plans p ON p.id = s.plan_id
        ${where}
        ORDER BY s.created_at DESC
        LIMIT ?
      `)
      .all(...args, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: Number(r.tenant_id),
      tenantName: String(r.tenant_name || ''),
      tenantUsername: String(r.tenant_username || ''),
      planId: r.plan_id ? Number(r.plan_id) : null,
      planName: String(r.plan_name || ''),
      orderNo: String(r.order_no || ''),
      amount: Number(r.amount || 0),
      paymentMethod: String(r.payment_method || 'manual') as PaymentMethod,
      paymentStatus: String(r.payment_status || 'pending') as PaymentStatus,
      proofRef: String(r.proof_ref || ''),
      paidAt: r.paid_at ? Number(r.paid_at) : null,
      startAt: r.start_at ? Number(r.start_at) : null,
      expireAt: r.expire_at ? Number(r.expire_at) : null,
      durationMonths: Number(r.duration_months || 1),
      operatorId: r.operator_id !== null ? Number(r.operator_id) : null,
      remark: String(r.remark || ''),
      createdAt: Number(r.created_at || 0),
    }));
  }

  public createOrder(
    input: {
      tenantId: number;
      planId: number;
      amount?: number;
      paymentMethod?: PaymentMethod;
      paymentStatus?: PaymentStatus;
      proofRef?: string;
      durationMonths?: number;
      remark?: string;
    },
    operatorType: 'admin' | 'tenant',
    operatorId?: number
  ): SubscriptionOrder {
    const plan = this.getPlanById(Number(input.planId));
    if (!plan) throw new SaasApiError('ERR_BAD_REQUEST', '套餐不存在');
    const tenant = this.db.prepare(`SELECT id FROM tenants WHERE id = ?`).get(input.tenantId);
    if (!tenant) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);

    const now = Date.now();
    const orderNo = generateOrderNo();
    const status: PaymentStatus =
      operatorType === 'tenant' ? 'pending' : input.paymentStatus || 'pending';
    const durationMonths = Math.max(1, Math.floor(Number(input.durationMonths || plan.durationMonths || 1)));

    const res = this.db
      .prepare(`
        INSERT INTO subscriptions (
          tenant_id, plan_id, order_no, amount, payment_method, payment_status,
          proof_ref, paid_at, duration_months, operator_id, remark, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.tenantId,
        plan.id,
        orderNo,
        Math.max(0, Number(input.amount ?? plan.price)),
        input.paymentMethod || 'manual',
        status,
        String(input.proofRef || '').trim().slice(0, 500),
        status === 'paid' ? now : null,
        durationMonths,
        operatorId ?? null,
        String(input.remark || '').trim().slice(0, 500),
        now
      );

    this.writeAuditLog({
      operatorType,
      operatorId,
      tenantId: input.tenantId,
      action: 'ORDER_CREATE',
      afterData: { orderId: Number(res.lastInsertRowid), orderNo, planId: plan.id, status, amount: input.amount ?? plan.price },
    });

    return this.listOrders({ tenantId: input.tenantId, limit: 1 })[0];
  }

  public updateOrderStatus(
    orderId: number,
    nextStatus: PaymentStatus,
    operatorId?: number,
    remark?: string
  ): SubscriptionOrder {
    const orderRow = this.db.prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(orderId) as
      | Record<string, unknown>
      | undefined;
    if (!orderRow) throw new SaasApiError('ERR_NOT_FOUND', '订单不存在', 404);
    const now = Date.now();
    this.db
      .prepare(`UPDATE subscriptions SET payment_status = ?, paid_at = COALESCE(paid_at, ?), remark = ? WHERE id = ?`)
      .run(nextStatus, nextStatus === 'paid' ? now : null, remark ?? String(orderRow.remark || ''), orderId);
    if (nextStatus === 'paid' && orderRow.payment_status !== 'paid') {
      this.renewTenant(
        Number(orderRow.tenant_id),
        {
          planId: Number(orderRow.plan_id),
          durationMonths: Number(orderRow.duration_months || 1),
          amount: Number(orderRow.amount || 0),
          paymentMethod: String(orderRow.payment_method || 'manual') as PaymentMethod,
          proofRef: String(orderRow.proof_ref || ''),
          remark: `订单 ${String(orderRow.order_no)} 确认收款开通`,
        },
        operatorId
      );
    }
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId: Number(orderRow.tenant_id),
      action: 'ORDER_STATUS_UPDATE',
      beforeData: { paymentStatus: orderRow.payment_status },
      afterData: { paymentStatus: nextStatus, orderId },
    });
    return this.listOrders({ tenantId: Number(orderRow.tenant_id), limit: 20 }).find((o) => o.id === orderId)!;
  }

  // ==================== 租户认证 / 登录限流 / 会话 ====================

  private checkLoginRateLimit(key: string): void {
    const row = this.db.prepare(`SELECT fail_count, locked_until FROM login_attempts WHERE key = ?`).get(key) as
      | { fail_count: number; locked_until: number }
      | undefined;
    if (row && row.locked_until > Date.now()) {
      const waitMin = Math.ceil((row.locked_until - Date.now()) / 60000);
      throw new SaasApiError('ERR_RATE_LIMITED', `登录失败次数过多，请在 ${waitMin} 分钟后重试`, 429);
    }
  }

  private recordLoginFailure(key: string): void {
    const now = Date.now();
    const row = this.db.prepare(`SELECT fail_count FROM login_attempts WHERE key = ?`).get(key) as
      | { fail_count: number }
      | undefined;
    const nextCount = Number(row?.fail_count || 0) + 1;
    const lockedUntil = nextCount >= 5 ? now + 15 * 60 * 1000 : 0;
    this.db
      .prepare(`
        INSERT INTO login_attempts (key, fail_count, locked_until, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET fail_count = excluded.fail_count, locked_until = excluded.locked_until, updated_at = excluded.updated_at
      `)
      .run(key, nextCount, lockedUntil, now);
  }

  private clearLoginFailures(key: string): void {
    this.db.prepare(`DELETE FROM login_attempts WHERE key = ?`).run(key);
  }

  public tenantLogin(params: {
    username: string;
    password: string;
    deviceId?: string;
    ipAddress?: string;
    userAgent?: string;
  }): {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    tenant: SaasTenantSummary;
  } {
    this.runExpiryAndReminderSweep();
    const cleanUser = String(params.username || '').trim();
    const limitKey = `tenant:${cleanUser.toLowerCase()}:${params.ipAddress || 'local'}`;
    this.checkLoginRateLimit(limitKey);

    const raw = this.db
      .prepare(`SELECT * FROM tenants WHERE lower(username) = lower(?) LIMIT 1`)
      .get(cleanUser) as Record<string, unknown> | undefined;

    if (!raw) {
      this.recordLoginFailure(limitKey);
      throw new SaasApiError('ERR_INVALID_CREDENTIALS', '账号或密码错误', 401);
    }

    if (Number(raw.credential_cleared || 0) === 1 || !String(raw.password_hash || '')) {
      throw new SaasApiError('ERR_CREDENTIAL_CLEARED', '该账号凭证已被平台清零，请联系总后台重新开通', 403);
    }
    if (!verifyPasswordScrypt(params.password, String(raw.password_hash))) {
      this.recordLoginFailure(limitKey);
      throw new SaasApiError('ERR_INVALID_CREDENTIALS', '账号或密码错误', 401);
    }

    const now = Date.now();
    const expireAt = raw.expire_at ? Number(raw.expire_at) : null;
    if (raw.status === 'DISABLED') {
      throw new SaasApiError('ERR_TENANT_DISABLED', '账号已被停用，请联系平台运营', 403);
    }
    if (raw.status === 'EXPIRED' || (expireAt && expireAt <= now)) {
      this.db.prepare(`UPDATE tenants SET status = 'EXPIRED', updated_at = ? WHERE id = ?`).run(now, Number(raw.id));
      throw new SaasApiError('ERR_TENANT_EXPIRED', '订阅已到期，请联系平台续费', 403);
    }
    if (raw.status === 'SUSPENDED') {
      throw new SaasApiError('ERR_TENANT_SUSPENDED', '账号已被暂停使用，请联系平台运营', 403);
    }
    if (raw.status === 'PENDING_REPROVISION') {
      throw new SaasApiError('ERR_CREDENTIAL_CLEARED', '账号待重新开通，请联系总后台', 403);
    }

    this.clearLoginFailures(limitKey);

    const accessToken = `tacc_${crypto.randomBytes(32).toString('hex')}`;
    const refreshToken = `tref_${crypto.randomBytes(32).toString('hex')}`;
    const sessionExpiresAt = now + 24 * 3600 * 1000; // 24h access token
    const tenantId = Number(raw.id);

    this.db
      .prepare(`
        INSERT INTO tenant_sessions (
          tenant_id, token_hash, refresh_token_hash, token_version, device_id, ip_address, user_agent, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        tenantId,
        sha256Hex(accessToken),
        sha256Hex(refreshToken),
        Number(raw.token_version || 1),
        String(params.deviceId || 'web'),
        String(params.ipAddress || ''),
        String(params.userAgent || '').slice(0, 300),
        sessionExpiresAt,
        now
      );

    this.db
      .prepare(`UPDATE tenants SET last_login_at = ?, last_auth_ok_at = ?, updated_at = ? WHERE id = ?`)
      .run(now, now, now, tenantId);

    this.writeAuditLog({
      operatorType: 'tenant',
      operatorId: tenantId,
      tenantId,
      action: 'TENANT_LOGIN',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      accessToken,
      refreshToken,
      expiresAt: sessionExpiresAt,
      tenant: this.getTenantDetail(tenantId).tenant,
    };
  }

  public validateTenantAccessToken(token: string): SaasTenantSummary | null {
    if (!token) return null;
    const now = Date.now();
    const row = this.db
      .prepare(`
        SELECT s.id AS session_id, s.expires_at, s.revoked_at, s.token_version AS s_ver,
               t.*
        FROM tenant_sessions s
        JOIN tenants t ON t.id = s.tenant_id
        WHERE s.token_hash = ?
        LIMIT 1
      `)
      .get(sha256Hex(token)) as Record<string, unknown> | undefined;

    if (!row) return null;
    if (row.revoked_at || Number(row.expires_at) < now) return null;
    if (Number(row.s_ver) !== Number(row.token_version)) return null;
    if (Number(row.credential_cleared || 0) === 1) return null;
    return this.mapTenantRow(row, now);
  }

  public tenantLogout(token: string): void {
    if (!token) return;
    this.db
      .prepare(`UPDATE tenant_sessions SET revoked_at = ? WHERE token_hash = ?`)
      .run(Date.now(), sha256Hex(token));
  }

  public changeTenantPassword(tenantId: number, oldPassword: string, newPassword: string): void {
    if (!newPassword || newPassword.trim().length < 6) {
      throw new SaasApiError('ERR_BAD_REQUEST', '新密码长度至少为 6 位');
    }
    const raw = this.db.prepare(`SELECT password_hash FROM tenants WHERE id = ?`).get(tenantId) as
      | { password_hash: string }
      | undefined;
    if (!raw || !verifyPasswordScrypt(oldPassword, raw.password_hash)) {
      throw new SaasApiError('ERR_INVALID_CREDENTIALS', '原密码校验失败', 400);
    }
    const now = Date.now();
    this.db
      .prepare(`UPDATE tenants SET password_hash = ?, updated_at = ? WHERE id = ?`)
      .run(hashPasswordScrypt(newPassword.trim()), now, tenantId);
    this.writeAuditLog({
      operatorType: 'tenant',
      operatorId: tenantId,
      tenantId,
      action: 'TENANT_CHANGE_PASSWORD',
    });
  }

  // ==================== 设备绑定与 Agent 鉴权 ====================

  public listTenantDevices(tenantId: number): TenantDeviceItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM tenant_devices WHERE tenant_id = ? ORDER BY last_seen_at DESC, created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: Number(r.tenant_id),
      deviceId: String(r.device_id || ''),
      deviceName: String(r.device_name || ''),
      os: String(r.os || ''),
      appVersion: String(r.app_version || ''),
      lastSeenAt: r.last_seen_at ? Number(r.last_seen_at) : null,
      lastStatus: String(r.last_status || 'idle'),
      currentTask: String(r.current_task || ''),
      lastError: String(r.last_error || ''),
      status: r.status === 'revoked' ? 'revoked' : 'active',
      createdAt: Number(r.created_at || 0),
    }));
  }

  public revokeTenantDevice(tenantId: number, deviceId: string, operatorType: 'admin' | 'tenant', operatorId?: number): void {
    this.db
      .prepare(`UPDATE tenant_devices SET status = 'revoked', token_hash = '' WHERE tenant_id = ? AND device_id = ?`)
      .run(tenantId, deviceId);
    this.writeAuditLog({
      operatorType,
      operatorId,
      tenantId,
      action: 'DEVICE_REVOKE',
      afterData: { deviceId },
    });
  }

  public validateAgentToken(agentToken: string): { tenantId: number; tenant: SaasTenantSummary } {
    if (!agentToken) {
      throw new SaasApiError('ERR_TOKEN_INVALID', '缺少采集授权令牌', 401);
    }
    const row = this.db
      .prepare(`SELECT * FROM tenants WHERE agent_token_hash = ? LIMIT 1`)
      .get(sha256Hex(agentToken)) as Record<string, unknown> | undefined;
    if (!row) {
      throw new SaasApiError('ERR_TOKEN_INVALID', '授权令牌失效或已重置', 401);
    }
    return { tenantId: Number(row.id), tenant: this.mapTenantRow(row) };
  }

  public registerOrCheckDevice(params: {
    tenantId: number;
    deviceId: string;
    deviceName?: string;
    os?: string;
    appVersion?: string;
    tokenHash?: string;
  }): TenantDeviceItem {
    const cleanDev = String(params.deviceId || '').trim();
    if (!cleanDev) throw new SaasApiError('ERR_BAD_REQUEST', '设备 ID 不能为空');
    const tenant = this.getTenantDetail(params.tenantId).tenant;
    const maxDevices = tenant.planLimits?.maxDevices || 1;
    const now = Date.now();

    const existing = this.db
      .prepare(`SELECT * FROM tenant_devices WHERE tenant_id = ? AND device_id = ?`)
      .get(params.tenantId, cleanDev) as Record<string, unknown> | undefined;

    if (existing && existing.status === 'active') {
      this.db
        .prepare(`UPDATE tenant_devices SET device_name = ?, os = ?, app_version = ?, last_seen_at = ? WHERE id = ?`)
        .run(
          String(params.deviceName || existing.device_name || cleanDev),
          String(params.os || existing.os || ''),
          String(params.appVersion || existing.app_version || ''),
          now,
          Number(existing.id)
        );
    } else {
      const cntRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM tenant_devices WHERE tenant_id = ? AND status = 'active'`)
        .get(params.tenantId) as { cnt: number };
      if (Number(cntRow?.cnt || 0) >= maxDevices) {
        throw new SaasApiError(
          'ERR_DEVICE_LIMIT_EXCEEDED',
          `绑定设备数已达套餐上限 (${maxDevices} 台)，请先解绑旧设备或升级套餐`,
          403
        );
      }
      if (existing) {
        this.db
          .prepare(`UPDATE tenant_devices SET status = 'active', device_name = ?, os = ?, app_version = ?, token_hash = ?, last_seen_at = ? WHERE id = ?`)
          .run(
            String(params.deviceName || cleanDev),
            String(params.os || ''),
            String(params.appVersion || ''),
            params.tokenHash || '',
            now,
            Number(existing.id)
          );
      } else {
        this.db
          .prepare(`
            INSERT INTO tenant_devices (
              tenant_id, device_id, device_name, os, app_version, token_hash, last_seen_at, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
          `)
          .run(
            params.tenantId,
            cleanDev,
            String(params.deviceName || cleanDev),
            String(params.os || ''),
            String(params.appVersion || ''),
            params.tokenHash || '',
            now,
            now
          );
      }
    }
    return this.listTenantDevices(params.tenantId).find((d) => d.deviceId === cleanDev)!;
  }

  // ==================== 核心授权校验 (服务器时间为唯一依据) ====================

  public evaluateTaskAuthorization(tenantId: number, deviceId?: string): TaskAuthorizationResult {
    this.runExpiryAndReminderSweep();
    const now = Date.now();
    const policy = this.getGlobalPolicy();
    const raw = this.db.prepare(`SELECT * FROM tenants WHERE id = ?`).get(tenantId) as
      | Record<string, unknown>
      | undefined;

    if (!raw) {
      return {
        allowed: false,
        code: 'ERR_NOT_FOUND',
        message: '租户账号不存在',
        serverTimeMs: now,
        expireAt: null,
        remainingDays: 0,
        status: 'DISABLED',
        remotePaused: true,
        offlineGraceMinutes: policy.defaultOfflineGraceMinutes,
        pollIntervalSeconds: policy.pollIntervalSeconds,
        todayCollected: 0,
        dailyLimit: 0,
        monthCollected: 0,
        monthlyLimit: 0,
        maxConcurrentTasks: 0,
        batchSizeLimit: 30,
        featureFlags: { userscript: false, staffAccounts: false, exportData: false, modules: [] },
        policy,
      };
    }

    const summary = this.mapTenantRow(raw, now);
    const limits = summary.planLimits || {
      dailyLimit: 0,
      monthlyLimit: 0,
      maxConcurrentTasks: 1,
      batchSizeLimit: 30,
      maxDevices: 1,
      featureFlags: { userscript: false, staffAccounts: false, exportData: false, modules: [] },
    };

    const deny = (code: SaasErrorCode, message: string): TaskAuthorizationResult => ({
      allowed: false,
      code,
      message,
      serverTimeMs: now,
      expireAt: summary.expireAt,
      remainingDays: summary.remainingDays,
      status: summary.status,
      remotePaused: summary.remotePaused,
      offlineGraceMinutes: summary.offlineGraceMinutes,
      pollIntervalSeconds: policy.pollIntervalSeconds,
      todayCollected: summary.todayCollectedCount,
      dailyLimit: limits.dailyLimit,
      monthCollected: summary.monthCollectedCount,
      monthlyLimit: limits.monthlyLimit,
      maxConcurrentTasks: limits.maxConcurrentTasks,
      batchSizeLimit: limits.batchSizeLimit,
      featureFlags: limits.featureFlags,
      policy,
    });

    if (summary.credentialCleared) return deny('ERR_CREDENTIAL_CLEARED', '凭证已清零，请由总后台重新开通');
    if (summary.status === 'DISABLED') return deny('ERR_TENANT_DISABLED', '账号已被停用');
    if (summary.status === 'SUSPENDED') return deny('ERR_TENANT_SUSPENDED', '账号已被暂停');
    if (summary.status === 'PENDING_REPROVISION') return deny('ERR_CREDENTIAL_CLEARED', '账号待重新开通');
    if (summary.status === 'EXPIRED' || (summary.expireAt && summary.expireAt <= now)) {
      return deny('ERR_TENANT_EXPIRED', '订阅已到期，请联系平台续费');
    }
    if (summary.remotePaused) {
      return deny('ERR_REMOTE_PAUSED', '已被总后台远程暂停或强制下线');
    }
    if (summary.todayCollectedCount >= limits.dailyLimit && limits.dailyLimit > 0) {
      return deny('ERR_DAILY_LIMIT_EXCEEDED', `已达今日采集上限 (${limits.dailyLimit})`);
    }
    if (summary.monthCollectedCount >= limits.monthlyLimit && limits.monthlyLimit > 0) {
      return deny('ERR_MONTHLY_LIMIT_EXCEEDED', `已达本月采集额度上限 (${limits.monthlyLimit})`);
    }

    // 检查全局允许/禁止执行时段（基于服务器时间）
    const curDate = new Date(now);
    const curMin = curDate.getHours() * 60 + curDate.getMinutes();
    const allowStart = parseHhMmToMinutes(policy.allowedWindowStart);
    const allowEnd = parseHhMmToMinutes(policy.allowedWindowEnd);
    if (allowStart !== null && allowEnd !== null && !isMinuteInRange(curMin, allowStart, allowEnd)) {
      return deny(
        'ERR_OUTSIDE_ALLOWED_HOURS',
        `当前不在总后台允许执行时段 (${policy.allowedWindowStart}-${policy.allowedWindowEnd})`
      );
    }
    for (const fw of policy.forbiddenWindows || []) {
      const s = parseHhMmToMinutes(fw.start);
      const e = parseHhMmToMinutes(fw.end);
      if (s !== null && e !== null && isMinuteInRange(curMin, s, e)) {
        return deny('ERR_OUTSIDE_ALLOWED_HOURS', `当前处于总后台禁止执行时段 (${fw.start}-${fw.end})`);
      }
    }

    if (deviceId) {
      const dev = this.db
        .prepare(`SELECT status FROM tenant_devices WHERE tenant_id = ? AND device_id = ?`)
        .get(tenantId, deviceId) as { status: string } | undefined;
      if (dev && dev.status === 'revoked') {
        return deny('ERR_DEVICE_REVOKED', '该设备绑定已被撤销，请重新授权');
      }
    }

    this.db.prepare(`UPDATE tenants SET last_auth_ok_at = ? WHERE id = ?`).run(now, tenantId);

    return {
      allowed: true,
      code: 'OK',
      message: '授权有效',
      serverTimeMs: now,
      expireAt: summary.expireAt,
      remainingDays: summary.remainingDays,
      status: summary.status,
      remotePaused: summary.remotePaused,
      offlineGraceMinutes: summary.offlineGraceMinutes,
      pollIntervalSeconds: policy.pollIntervalSeconds,
      todayCollected: summary.todayCollectedCount,
      dailyLimit: limits.dailyLimit,
      monthCollected: summary.monthCollectedCount,
      monthlyLimit: limits.monthlyLimit,
      maxConcurrentTasks: Math.min(limits.maxConcurrentTasks, policy.maxGlobalConcurrency),
      batchSizeLimit: limits.batchSizeLimit,
      featureFlags: limits.featureFlags,
      policy,
    };
  }

  // ==================== 用量统计 & 心跳上报 ====================

  public reportUsage(params: {
    tenantId: number;
    collectedDelta?: number;
    processedDelta?: number;
    assignedDelta?: number;
    failedDelta?: number;
    durationSecondsDelta?: number;
  }): UsageRecordItem {
    const now = Date.now();
    const dateKey = formatDateKey(now);
    const col = Math.max(0, Math.floor(Number(params.collectedDelta || 0)));
    const proc = Math.max(0, Math.floor(Number(params.processedDelta || 0)));
    const asg = Math.max(0, Math.floor(Number(params.assignedDelta || 0)));
    const fail = Math.max(0, Math.floor(Number(params.failedDelta || 0)));
    const dur = Math.max(0, Math.floor(Number(params.durationSecondsDelta || 0)));

    this.db
      .prepare(`
        INSERT INTO usage_records (
          tenant_id, date, collected_count, processed_count, assigned_count, failed_count, task_duration_seconds, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, date) DO UPDATE SET
          collected_count = collected_count + excluded.collected_count,
          processed_count = processed_count + excluded.processed_count,
          assigned_count = assigned_count + excluded.assigned_count,
          failed_count = failed_count + excluded.failed_count,
          task_duration_seconds = task_duration_seconds + excluded.task_duration_seconds,
          updated_at = excluded.updated_at
      `)
      .run(params.tenantId, dateKey, col, proc, asg, fail, dur, now, now);

    return this.listUsageRecords({ tenantId: params.tenantId, limit: 1 })[0];
  }

  public recordDeviceHeartbeat(params: {
    tenantId: number;
    deviceId: string;
    appVersion?: string;
    currentTask?: string;
    status?: string;
    lastError?: string;
  }): void {
    const now = Date.now();
    this.db
      .prepare(`
        UPDATE tenant_devices
        SET last_seen_at = ?, app_version = COALESCE(?, app_version),
            current_task = ?, last_status = ?, last_error = ?
        WHERE tenant_id = ? AND device_id = ?
      `)
      .run(
        now,
        params.appVersion || null,
        String(params.currentTask || '').slice(0, 200),
        String(params.status || 'running').slice(0, 60),
        String(params.lastError || '').slice(0, 300),
        params.tenantId,
        params.deviceId
      );
  }

  public listUsageRecords(params?: { tenantId?: number; month?: string; limit?: number }): UsageRecordItem[] {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (params?.tenantId) {
      clauses.push('u.tenant_id = ?');
      args.push(params.tenantId);
    }
    if (params?.month) {
      clauses.push('u.date LIKE ?');
      args.push(`${params.month}%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(365, Math.max(1, Number(params?.limit || 60)));
    const rows = this.db
      .prepare(`
        SELECT u.*, t.tenant_name
        FROM usage_records u
        LEFT JOIN tenants t ON t.id = u.tenant_id
        ${where}
        ORDER BY u.date DESC, u.updated_at DESC
        LIMIT ?
      `)
      .all(...args, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: Number(r.tenant_id),
      tenantName: String(r.tenant_name || ''),
      date: String(r.date || ''),
      collectedCount: Number(r.collected_count || 0),
      processedCount: Number(r.processed_count || 0),
      assignedCount: Number(r.assigned_count || 0),
      failedCount: Number(r.failed_count || 0),
      taskDurationSeconds: Number(r.task_duration_seconds || 0),
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  }

  // ==================== 租户隔离任务管理 (强制携带 tenant_id) ====================

  public listTenantTasks(tenantId: number): TenantTaskItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM tenant_tasks WHERE tenant_id = ? ORDER BY updated_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: Number(r.tenant_id),
      taskName: String(r.task_name || ''),
      targetRegion: String(r.target_region || 'https://www.tikleap.com'),
      minTodayDiamonds: Number(r.min_today_diamonds || 0),
      batchSize: Number(r.batch_size || 30),
      status: String(r.status || 'stopped') as TenantTaskItem['status'],
      collectedCount: Number(r.collected_count || 0),
      failedCount: Number(r.failed_count || 0),
      lastHeartbeatAt: r.last_heartbeat_at ? Number(r.last_heartbeat_at) : null,
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  }

  public createOrToggleTenantTask(
    tenantId: number,
    input: { taskName: string; targetRegion?: string; minTodayDiamonds?: number; batchSize?: number }
  ): TenantTaskItem {
    const auth = this.evaluateTaskAuthorization(tenantId);
    if (!auth.allowed) {
      throw new SaasApiError(auth.code, auth.message, 403);
    }
    const now = Date.now();
    const res = this.db
      .prepare(`
        INSERT INTO tenant_tasks (
          tenant_id, task_name, target_region, min_today_diamonds, batch_size, status, last_heartbeat_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)
      `)
      .run(
        tenantId,
        String(input.taskName || 'TikLeap 采集任务').trim().slice(0, 100),
        String(input.targetRegion || 'https://www.tikleap.com').trim(),
        Math.max(0, Math.floor(Number(input.minTodayDiamonds || 0))),
        Math.min(auth.batchSizeLimit, Math.max(1, Math.floor(Number(input.batchSize || 30)))),
        now,
        now,
        now
      );
    this.writeAuditLog({
      operatorType: 'tenant',
      operatorId: tenantId,
      tenantId,
      action: 'TENANT_TASK_START',
      afterData: { taskId: Number(res.lastInsertRowid), taskName: input.taskName },
    });
    return this.listTenantTasks(tenantId)[0];
  }

  public updateTenantTaskStatus(
    tenantId: number,
    taskId: number,
    status: 'running' | 'paused' | 'stopped'
  ): TenantTaskItem {
    if (status === 'running') {
      const auth = this.evaluateTaskAuthorization(tenantId);
      if (!auth.allowed) throw new SaasApiError(auth.code, auth.message, 403);
    }
    const row = this.db
      .prepare(`SELECT id FROM tenant_tasks WHERE id = ? AND tenant_id = ?`)
      .get(taskId, tenantId);
    if (!row) throw new SaasApiError('ERR_NOT_FOUND', '任务不存在或无权访问', 404);
    this.db
      .prepare(`UPDATE tenant_tasks SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`)
      .run(status, Date.now(), taskId, tenantId);
    return this.listTenantTasks(tenantId).find((t) => t.id === taskId)!;
  }

  public getTenantStreamers(tenantId: number, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM tenant_streamers WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT ?`)
      .all(tenantId, Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  public deleteTenant(tenantId: number, operatorId?: number, ipAddress?: string, userAgent?: string): void {
    const raw = this.db.prepare(`SELECT username, tenant_name FROM tenants WHERE id = ?`).get(tenantId) as
      | { username: string; tenant_name: string }
      | undefined;
    if (!raw) throw new SaasApiError('ERR_NOT_FOUND', '租户不存在', 404);
    this.db.prepare(`DELETE FROM tenants WHERE id = ?`).run(tenantId);
    this.writeAuditLog({
      operatorType: 'admin',
      operatorId,
      tenantId,
      action: 'TENANT_DELETE',
      beforeData: raw,
      ipAddress,
      userAgent,
    });
  }
}
