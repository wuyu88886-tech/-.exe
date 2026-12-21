import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createCompatibleSqliteDb } from './sqliteAdapter.ts';
import type { CompatibleSqliteDb } from './sqliteAdapter.ts';
import { hashPasswordUnified, verifyPasswordUnified } from './passwordHash.ts';
import type { StreamerRecord } from '../src/types.ts';
import type {
  AuthUser,
  DispatchActionType,
  DispatchLogRecord,
  DispatchOverviewSummary,
  DispatchStatusCode,
  EmployeeAccount,
  EmployeePerformanceRow,
  InviteQualificationType,
  PoolStreamerItem,
  StaffOperationLogRecord,
  StaffOperationType,
  StaffPersonalSummary,
  UserRole,
} from '../src/dispatchTypes.ts';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTimeText(ms: number | null | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function hashPassword(password: string): string {
  return hashPasswordUnified(password);
}

function verifyPassword(password: string, storedHash: string): boolean {
  return verifyPasswordUnified(password, storedHash);
}

const DEFAULT_INVITE_SCRIPT =
  'Hello @{unique_id} ({nickname})! We noticed your awesome TikTok LIVE streams and would love to invite you to join our official TikTok LIVE Agency — zero fee share deduction, 1-on-1 traffic support & bonus campaigns. Check your TikTok LIVE Backstage invitation or DM us!';

interface RawEmployeeRow {
  id: number;
  username: string;
  display_name: string;
  avatar_url?: string;
  password_hash: string;
  role: UserRole;
  is_active: number;
  round_robin_cursor: number;
  created_at_ms: number;
  updated_at_ms: number;
}

interface RawAssignmentRow {
  id: number;
  streamer_uid: string;
  nickname: string;
  region: string;
  country: string;
  followers: number;
  coins: number;
  today_diamonds?: number;
  today_earnings?: number;
  today_revenue?: number;
  sessions_30d: number | null;
  hours_30d: number | null;
  invite_qualification?: string;
  verify_note: string;
  dispatch_status: DispatchStatusCode;
  assigned_employee_id: number | null;
  assigned_employee_name: string | null;
  assigned_employee_username: string | null;
  assigned_by_id: number | null;
  assigned_by_name: string;
  assigned_at_ms: number | null;
  recycle_count: number;
  staff_remark: string;
  contacted_at_ms: number | null;
  entered_pool_at_ms: number;
  updated_at_ms: number;
}

export class DispatchDatabaseService {
  private db: CompatibleSqliteDb;

  constructor(dataDir: string) {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbPath = path.join(dataDir, 'dispatch-system.sqlite');
    this.db = createCompatibleSqliteDb(dbPath);
    this.initSchemaAndSeed();
  }

  private initSchemaAndSeed(): void {
    this.db.exec(`
      -- 1. 员工表 (含总管理员与员工两套权限角色)
      CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'staff',
        is_active INTEGER NOT NULL DEFAULT 1,
        round_robin_cursor INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      -- 2. 主播分配关联表 (存放核验通过 可邀请/进阶邀请 进入公共池及已分配的主播)
      CREATE TABLE IF NOT EXISTS streamer_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        streamer_uid TEXT NOT NULL UNIQUE,
        nickname TEXT NOT NULL DEFAULT '',
        region TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        followers INTEGER NOT NULL DEFAULT 0,
        coins INTEGER NOT NULL DEFAULT 0,
        today_diamonds INTEGER NOT NULL DEFAULT 0,
        today_earnings REAL NOT NULL DEFAULT 0,
        today_revenue REAL NOT NULL DEFAULT 0,
        sessions_30d REAL,
        hours_30d REAL,
        invite_qualification TEXT NOT NULL DEFAULT 'invitable',
        verify_note TEXT NOT NULL DEFAULT '',
        dispatch_status TEXT NOT NULL DEFAULT 'pending_assign',
        assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
        assigned_by_id INTEGER,
        assigned_by_name TEXT NOT NULL DEFAULT '',
        assigned_at_ms INTEGER,
        recycle_count INTEGER NOT NULL DEFAULT 0,
        staff_remark TEXT NOT NULL DEFAULT '',
        contacted_at_ms INTEGER,
        entered_pool_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sa_status ON streamer_assignments(dispatch_status);
      CREATE INDEX IF NOT EXISTS idx_sa_emp ON streamer_assignments(assigned_employee_id);

      -- 3. 分配记录表 (谁分配、分给谁、时间、主播ID)
      CREATE TABLE IF NOT EXISTS dispatch_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        streamer_uid TEXT NOT NULL,
        action_type TEXT NOT NULL,
        operator_id INTEGER NOT NULL,
        operator_name TEXT NOT NULL,
        target_employee_id INTEGER,
        target_employee_name TEXT NOT NULL,
        batch_id TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL,
        created_time_text TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dl_time ON dispatch_logs(created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_dl_target ON dispatch_logs(target_employee_id);

      -- 4. 员工操作日志表 (记录员工登录、改状态、点击TikTok建联、复制话术)
      CREATE TABLE IF NOT EXISTS employee_operation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        employee_username TEXT NOT NULL,
        employee_name TEXT NOT NULL,
        streamer_uid TEXT NOT NULL DEFAULT '',
        operation_type TEXT NOT NULL,
        old_status TEXT NOT NULL DEFAULT '',
        new_status TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL,
        created_time_text TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eol_emp_time ON employee_operation_logs(employee_id, created_at_ms DESC);

      -- 登录鉴权会话表
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      -- 全局话术与分配设置表
      CREATE TABLE IF NOT EXISTS dispatch_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const cols = this.db
      .prepare(`PRAGMA table_info(streamer_assignments)`)
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'invite_qualification')) {
      this.db.exec(
        `ALTER TABLE streamer_assignments ADD COLUMN invite_qualification TEXT NOT NULL DEFAULT 'invitable'`
      );
    }
    if (!cols.some((c) => c.name === 'contacted_at_ms')) {
      this.db.exec(`ALTER TABLE streamer_assignments ADD COLUMN contacted_at_ms INTEGER`);
    }
    if (!cols.some((c) => c.name === 'today_diamonds')) {
      this.db.exec(`ALTER TABLE streamer_assignments ADD COLUMN today_diamonds INTEGER NOT NULL DEFAULT 0`);
    }
    if (!cols.some((c) => c.name === 'today_earnings')) {
      this.db.exec(`ALTER TABLE streamer_assignments ADD COLUMN today_earnings REAL NOT NULL DEFAULT 0`);
    }
    if (!cols.some((c) => c.name === 'today_revenue')) {
      this.db.exec(`ALTER TABLE streamer_assignments ADD COLUMN today_revenue REAL NOT NULL DEFAULT 0`);
    }

    const empCols = this.db
      .prepare(`PRAGMA table_info(employees)`)
      .all() as Array<{ name: string }>;
    if (!empCols.some((c) => c.name === 'avatar_url')) {
      this.db.exec(`ALTER TABLE employees ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''`);
    }
    if (!empCols.some((c) => c.name === 'tenant_id')) {
      this.db.exec(`ALTER TABLE employees ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 0`);
    }
    if (!cols.some((c) => c.name === 'tenant_id')) {
      this.db.exec(`ALTER TABLE streamer_assignments ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 0`);
    }
    const dlCols = this.db
      .prepare(`PRAGMA table_info(dispatch_logs)`)
      .all() as Array<{ name: string }>;
    if (!dlCols.some((c) => c.name === 'tenant_id')) {
      this.db.exec(`ALTER TABLE dispatch_logs ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 0`);
    }
    const eolCols = this.db
      .prepare(`PRAGMA table_info(employee_operation_logs)`)
      .all() as Array<{ name: string }>;
    if (!eolCols.some((c) => c.name === 'tenant_id')) {
      this.db.exec(`ALTER TABLE employee_operation_logs ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 0`);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_emp_tenant ON employees(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_sa_tenant ON streamer_assignments(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_dl_tenant ON dispatch_logs(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_eol_tenant ON employee_operation_logs(tenant_id);
    `);

    // 幂等存量去重：按 (tenant_id, lower(trim(streamer_uid))) 仅保留最新一条记录，再建立大小写不敏感唯一索引
    this.db.exec(`
      DELETE FROM streamer_assignments
      WHERE id NOT IN (
        SELECT keep_id FROM (
          SELECT id AS keep_id,
                 ROW_NUMBER() OVER (
                   PARTITION BY tenant_id, lower(trim(streamer_uid))
                   ORDER BY updated_at_ms DESC, id DESC
                 ) AS rn
          FROM streamer_assignments
        )
        WHERE rn = 1
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sa_tenant_uid_ci
        ON streamer_assignments(tenant_id, lower(trim(streamer_uid)));
    `);

    const now = Date.now();
    const existingAdmins = this.db
      .prepare(`SELECT id, username, is_active FROM employees WHERE role = 'admin' ORDER BY id ASC`)
      .all() as Array<{ id: number; username: string; is_active: number }>;

    if (existingAdmins.length === 0) {
      const yxcmHash = hashPassword('yxcm88888');
      this.db
        .prepare(
          `INSERT INTO employees (username, display_name, password_hash, role, is_active, round_robin_cursor, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, 'admin', 1, 0, ?, ?)`
        )
        .run('yxcm', '优选传媒总管理员', yxcmHash, now, now);
    } else {
      const targetAdmin =
        existingAdmins.find((r) => r.username === 'yxcm') || existingAdmins[0];
      if (targetAdmin && targetAdmin.is_active !== 1) {
        this.db
          .prepare(`UPDATE employees SET is_active = 1, updated_at_ms = ? WHERE id = ?`)
          .run(now, targetAdmin.id);
      }
    }

    const existingScript = this.db
      .prepare(`SELECT value FROM dispatch_settings WHERE key = 'invite_script_template'`)
      .get() as { value: string } | undefined;

    if (!existingScript) {
      this.db
        .prepare(`INSERT INTO dispatch_settings (key, value) VALUES ('invite_script_template', ?)`)
        .run(DEFAULT_INVITE_SCRIPT);
    }
  }

  public isDefaultAdminPasswordActive(): boolean {
    return false;
  }

  public checkpointWal(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore if unsupported or already closed
    }
  }

  public fullResetAndReinitialize(opts?: { keepSessionToken?: string }): void {
    const now = Date.now();
    const keepToken = (opts?.keepSessionToken || '').trim();
    const yxcmHash = hashPassword('yxcm88888');

    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM employee_operation_logs`).run();
      this.db.prepare(`DELETE FROM dispatch_logs`).run();
      this.db.prepare(`DELETE FROM streamer_assignments`).run();

      if (keepToken) {
        this.db.prepare(`DELETE FROM auth_sessions WHERE token != ?`).run(keepToken);
      } else {
        this.db.prepare(`DELETE FROM auth_sessions`).run();
      }

      // Remove all staff accounts cleanly; keep or re-create fixed master admin (yxcm)
      this.db.prepare(`DELETE FROM employees WHERE role != 'admin'`).run();

      const existingAdmins = this.db
        .prepare(`SELECT id, username FROM employees WHERE role = 'admin' ORDER BY id ASC`)
        .all() as Array<{ id: number; username: string }>;

      if (existingAdmins.length > 0) {
        const targetAdmin =
          existingAdmins.find((r) => r.username === 'yxcm') || existingAdmins[0];
        this.db
          .prepare(
            `UPDATE employees
             SET username = 'yxcm',
                 display_name = '优选传媒总管理员',
                 password_hash = ?,
                 is_active = 1,
                 round_robin_cursor = 0,
                 updated_at_ms = ?
             WHERE id = ?`
          )
          .run(yxcmHash, now, targetAdmin.id);
        if (existingAdmins.length > 1) {
          this.db
            .prepare(`DELETE FROM employees WHERE role = 'admin' AND id != ?`)
            .run(targetAdmin.id);
        }
      } else {
        this.db
          .prepare(
            `INSERT INTO employees (username, display_name, password_hash, role, is_active, round_robin_cursor, created_at_ms, updated_at_ms)
             VALUES (?, ?, ?, 'admin', 1, 0, ?, ?)`
          )
          .run('yxcm', '优选传媒总管理员', yxcmHash, now, now);
      }

      this.db
        .prepare(
          `INSERT INTO dispatch_settings (key, value) VALUES ('invite_script_template', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run(DEFAULT_INVITE_SCRIPT);
    })();
  }

  public getInviteScriptTemplate(tenantId = 0): string {
    const key = tenantId > 0 ? `invite_script_template:t${tenantId}` : 'invite_script_template';
    const row = this.db
      .prepare(`SELECT value FROM dispatch_settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row?.value || DEFAULT_INVITE_SCRIPT;
  }

  public updateInviteScriptTemplate(template: string, tenantId = 0): string {
    const key = tenantId > 0 ? `invite_script_template:t${tenantId}` : 'invite_script_template';
    const clean = (template || '').trim() || DEFAULT_INVITE_SCRIPT;
    this.db
      .prepare(
        `INSERT INTO dispatch_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, clean);
    return clean;
  }

  // ==================== 登录鉴权与会话管理 ====================

  public login(
    username: string,
    password: string,
    expectedRole?: UserRole
  ): { token: string; user: AuthUser } {
    const cleanUser = (username || '').trim();
    if (!cleanUser || !password) {
      throw new Error('请输入账号和密码');
    }

    const row = this.db
      .prepare(`SELECT * FROM employees WHERE lower(username) = lower(?) LIMIT 1`)
      .get(cleanUser) as RawEmployeeRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new Error('账号或密码错误');
    }

    if (row.is_active !== 1) {
      throw new Error('该账号已被管理员禁用，无法登录');
    }

    if (expectedRole && row.role !== expectedRole) {
      if (expectedRole === 'admin') {
        throw new Error('员工账号无权登录总管理后台，请前往员工手机网页端 (/staff) 登录');
      }
      throw new Error('管理员账号请前往桌面总后台登录');
    }

    const now = Date.now();
    const expiresAtMs = now + 365 * 24 * 3600 * 1000; // 365 days persistent session
    const token = crypto.randomBytes(32).toString('hex');

    // Prune only genuinely expired sessions; preserve all active multi-device logins
    this.db.prepare(`DELETE FROM auth_sessions WHERE expires_at_ms < ?`).run(now);

    this.db
      .prepare(
        `INSERT INTO auth_sessions (token, user_id, role, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(token, row.id, row.role, expiresAtMs, now);

    const user: AuthUser = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url || '',
      role: row.role,
      isActive: row.is_active === 1,
    };

    if (row.role === 'staff') {
      this.logStaffOperation({
        employee: user,
        streamerUid: '',
        operationType: 'login',
        detail: '员工登录手机网页端',
      });
    }

    this.checkpointWal();

    return { token, user };
  }

  public logout(token: string): void {
    if (!token) return;
    this.db.prepare(`DELETE FROM auth_sessions WHERE token = ?`).run(token);
  }

  public validateToken(token: string): AuthUser | null {
    if (!token) return null;
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT s.token, s.expires_at_ms, e.id, e.username, e.display_name, e.avatar_url, e.role, e.is_active
         FROM auth_sessions s
         JOIN employees e ON e.id = s.user_id
         WHERE s.token = ?
         LIMIT 1`
      )
      .get(token) as
      | {
          token: string;
          expires_at_ms: number;
          id: number;
          username: string;
          display_name: string;
          avatar_url?: string;
          role: UserRole;
          is_active: number;
        }
      | undefined;

    if (!row) return null;
    if (row.expires_at_ms < now || row.is_active !== 1) {
      this.db.prepare(`DELETE FROM auth_sessions WHERE token = ?`).run(token);
      return null;
    }

    // Sliding renewal: keep active sessions alive so login persists seamlessly
    if (row.expires_at_ms - now < 180 * 24 * 3600 * 1000) {
      this.db
        .prepare(`UPDATE auth_sessions SET expires_at_ms = ? WHERE token = ?`)
        .run(now + 365 * 24 * 3600 * 1000, token);
    }

    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url || '',
      role: row.role,
      isActive: true,
    };
  }

  public getAuthUserById(userId: number): AuthUser | null {
    const row = this.db
      .prepare(`SELECT id, username, display_name, avatar_url, role, is_active FROM employees WHERE id = ? LIMIT 1`)
      .get(userId) as RawEmployeeRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url || '',
      role: row.role,
      isActive: row.is_active === 1,
    };
  }

  public updateOwnProfile(
    userId: number,
    patch: { displayName?: string; avatarUrl?: string }
  ): AuthUser {
    const current = this.getAuthUserById(userId);
    if (!current) {
      throw new Error('账号不存在');
    }
    const nextName =
      typeof patch.displayName === 'string'
        ? patch.displayName.trim()
        : current.displayName;
    if (!nextName) {
      throw new Error('昵称不能为空');
    }
    if (nextName.length > 32) {
      throw new Error('昵称长度不能超过 32 个字符');
    }
    const nextAvatar =
      typeof patch.avatarUrl === 'string' ? patch.avatarUrl.trim() : current.avatarUrl || '';
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE employees SET display_name = ?, avatar_url = ?, updated_at_ms = ? WHERE id = ?`
      )
      .run(nextName, nextAvatar, now, userId);
    this.checkpointWal();
    return {
      ...current,
      displayName: nextName,
      avatarUrl: nextAvatar,
    };
  }

  public changeOwnPassword(userId: number, oldPassword: string, newPassword: string): void {
    if (!newPassword || newPassword.trim().length < 4) {
      throw new Error('新密码长度至少为 4 位');
    }
    const row = this.db
      .prepare(`SELECT password_hash FROM employees WHERE id = ?`)
      .get(userId) as { password_hash: string } | undefined;
    if (!row || !verifyPassword(oldPassword, row.password_hash)) {
      throw new Error('原密码校验失败');
    }
    const now = Date.now();
    this.db
      .prepare(`UPDATE employees SET password_hash = ?, updated_at_ms = ? WHERE id = ?`)
      .run(hashPassword(newPassword.trim()), now, userId);
  }

  // ==================== 员工账号管理 (Admin) ====================

  public createEmployee(params: {
    username: string;
    displayName: string;
    password: string;
    tenantId?: number;
  }): EmployeeAccount {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const username = (params.username || '').trim();
    const displayName = (params.displayName || '').trim() || username;
    const password = (params.password || '').trim();

    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
      throw new Error('员工登录账号需为 3-32 位字母、数字、下划线或点号');
    }
    if (password.length < 4) {
      throw new Error('初始密码长度至少为 4 位');
    }

    const exists = this.db
      .prepare(`SELECT id FROM employees WHERE lower(username) = lower(?)`)
      .get(username);
    if (exists) {
      throw new Error(`账号 "${username}" 已存在，请更换其他登录名`);
    }

    // Initialize round_robin_cursor to current min active cursor within the same tenant
    const minCursorRow = this.db
      .prepare(
        `SELECT MIN(round_robin_cursor) AS min_c FROM employees WHERE role = 'staff' AND is_active = 1 AND tenant_id = ?`
      )
      .get(tenantId) as { min_c: number | null } | undefined;
    const initialCursor = minCursorRow?.min_c ?? 0;

    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO employees (username, display_name, password_hash, role, is_active, round_robin_cursor, tenant_id, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, 'staff', 1, ?, ?, ?, ?)`
      )
      .run(username, displayName, hashPassword(password), initialCursor, tenantId, now, now);

    const list = this.listEmployeesWithStats(tenantId);
    const created = list.find((e) => e.id === Number(res.lastInsertRowid));
    if (!created) throw new Error('创建员工失败');
    return created;
  }

  public setEmployeeActive(employeeId: number, isActive: boolean, tenantId = 0): void {
    const target = this.db
      .prepare(`SELECT id, role, tenant_id FROM employees WHERE id = ? AND tenant_id = ?`)
      .get(employeeId, tenantId) as { id: number; role: UserRole; tenant_id: number } | undefined;
    if (!target) throw new Error('员工不存在或无权操作该账号');
    if (target.role === 'admin') throw new Error('不能禁用总管理员账号');

    const now = Date.now();
    this.db
      .prepare(`UPDATE employees SET is_active = ?, updated_at_ms = ? WHERE id = ? AND tenant_id = ?`)
      .run(isActive ? 1 : 0, now, employeeId, tenantId);

    if (!isActive) {
      // Immediately revoke all active login tokens for disabled employee
      this.db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).run(employeeId);
    }
  }

  public resetEmployeePassword(employeeId: number, newPassword: string, tenantId = 0): void {
    const cleanPwd = (newPassword || '').trim();
    if (cleanPwd.length < 4) {
      throw new Error('重置密码长度至少为 4 位');
    }
    const target = this.db
      .prepare(`SELECT id, role FROM employees WHERE id = ? AND tenant_id = ?`)
      .get(employeeId, tenantId) as { id: number; role: UserRole } | undefined;
    if (!target) throw new Error('员工不存在或无权操作该账号');

    const now = Date.now();
    this.db
      .prepare(`UPDATE employees SET password_hash = ?, updated_at_ms = ? WHERE id = ? AND tenant_id = ?`)
      .run(hashPassword(cleanPwd), now, employeeId, tenantId);

    // Revoke existing sessions so old password holders must re-authenticate
    if (target.role === 'staff') {
      this.db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).run(employeeId);
    }
  }

  public updateEmployeeDisplayName(employeeId: number, displayName: string, tenantId = 0): void {
    const clean = (displayName || '').trim();
    if (!clean) throw new Error('员工姓名不能为空');
    this.db
      .prepare(`UPDATE employees SET display_name = ?, updated_at_ms = ? WHERE id = ? AND tenant_id = ?`)
      .run(clean, Date.now(), employeeId, tenantId);
  }

  public listEmployeesWithStats(tenantId = 0): EmployeeAccount[] {
    const rows = this.db
      .prepare(
        `SELECT
           e.id,
           e.username,
           e.display_name,
           e.role,
           e.is_active,
           e.round_robin_cursor,
           e.created_at_ms,
           e.updated_at_ms,
           COUNT(sa.id) AS assigned_count,
           SUM(CASE WHEN sa.dispatch_status = 'inviting' THEN 1 ELSE 0 END) AS inviting_count,
           SUM(CASE WHEN sa.dispatch_status = 'invite_success' THEN 1 ELSE 0 END) AS success_count,
           SUM(CASE WHEN sa.dispatch_status = 'invite_failed' THEN 1 ELSE 0 END) AS failed_count
         FROM employees e
         LEFT JOIN streamer_assignments sa ON sa.assigned_employee_id = e.id AND sa.tenant_id = e.tenant_id
         WHERE e.role = 'staff' AND e.tenant_id = ?
         GROUP BY e.id
         ORDER BY e.is_active DESC, e.id ASC`
      )
      .all(tenantId) as Array<{
      id: number;
      username: string;
      display_name: string;
      role: UserRole;
      is_active: number;
      round_robin_cursor: number;
      created_at_ms: number;
      updated_at_ms: number;
      assigned_count: number;
      inviting_count: number | null;
      success_count: number | null;
      failed_count: number | null;
    }>;

    return rows.map((r) => {
      const assignedCount = Number(r.assigned_count || 0);
      const successCount = Number(r.success_count || 0);
      const successRate =
        assignedCount > 0 ? Math.round((successCount / assignedCount) * 1000) / 10 : 0;
      return {
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        role: r.role,
        isActive: r.is_active === 1,
        roundRobinCursor: r.round_robin_cursor,
        createdAtMs: r.created_at_ms,
        updatedAtMs: r.updated_at_ms,
        assignedCount,
        invitingCount: Number(r.inviting_count || 0),
        successCount,
        failedCount: Number(r.failed_count || 0),
        successRate,
      };
    });
  }

  // ==================== 公共主播池入库与同步 ====================

  public ingestQualifiedStreamer(
    rec: Pick<
      StreamerRecord,
      | 'displayId'
      | 'nickname'
      | 'region'
      | 'country'
      | 'followers'
      | 'coins'
      | 'sessions30d'
      | 'hours30d'
      | 'statusNote'
    > & {
      verifyStatus?: string;
      inviteQualification?: InviteQualificationType;
      todayDiamonds?: number;
      todayEarnings?: number;
      todayRevenue?: number;
      tenantId?: number;
    }
  ): boolean {
    const uid = (rec.displayId || '').trim().replace(/^@/, '');
    if (!uid) return false;
    const now = Date.now();

    const qualification: InviteQualificationType =
      rec.inviteQualification === 'advanced_invitable' ||
      rec.verifyStatus === 'advanced_invitable' ||
      /进阶邀请|进阶邀约|advanced_invitable|(?:^|[\s(（【])进阶(?:$|[\s)）】])/i.test(
        rec.statusNote || ''
      )
        ? 'advanced_invitable'
        : 'invitable';

    const rawRegion = (rec.region || '').trim();
    const rawCountry = (rec.country || '').trim();
    const normalizedRegion =
      rawRegion && rawRegion !== 'AUTO'
        ? rawRegion
        : rawCountry && rawCountry !== 'AUTO'
        ? rawCountry
        : '';
    const normalizedCountry =
      rawCountry && rawCountry !== 'AUTO'
        ? rawCountry.replace(/\+$/, '').trim()
        : normalizedRegion
        ? normalizedRegion.replace(/\+$/, '').trim()
        : '';

    const tenantId = Math.max(0, Math.floor(Number((rec as { tenantId?: number }).tenantId) || 0));
    const existing = this.db
      .prepare(
        `SELECT id, tenant_id FROM streamer_assignments
         WHERE tenant_id = ? AND lower(trim(streamer_uid)) = lower(trim(?))
         LIMIT 1`
      )
      .get(tenantId, uid) as { id: number; tenant_id: number } | undefined;

    const safeCoins = Math.max(0, Number(rec.coins || 0), Number(rec.todayDiamonds || 0));
    const safeTodayDiamonds = Math.max(0, Number(rec.todayDiamonds ?? safeCoins) || 0);
    const safeTodayEarnings = Math.max(0, Number(rec.todayEarnings || 0) || 0);
    const safeTodayRevenue = Math.max(0, Number(rec.todayRevenue || 0) || 0);

    if (existing) {
      if (Number(existing.tenant_id || 0) !== tenantId) {
        return false;
      }
      this.db
        .prepare(
          `UPDATE streamer_assignments
           SET nickname = CASE WHEN ? != '' THEN ? ELSE nickname END,
               region = CASE WHEN ? != '' THEN ? ELSE region END,
               country = CASE WHEN ? != '' THEN ? ELSE country END,
               followers = MAX(followers, ?),
               coins = MAX(coins, ?),
               today_diamonds = MAX(COALESCE(today_diamonds, 0), ?),
               today_earnings = MAX(COALESCE(today_earnings, 0), ?),
               today_revenue = MAX(COALESCE(today_revenue, 0), ?),
               sessions_30d = COALESCE(?, sessions_30d),
               hours_30d = COALESCE(?, hours_30d),
               invite_qualification = CASE WHEN ? = 'advanced_invitable' THEN 'advanced_invitable' ELSE invite_qualification END,
               verify_note = CASE WHEN ? != '' THEN ? ELSE verify_note END,
               updated_at_ms = ?
           WHERE id = ? AND tenant_id = ?`
        )
        .run(
          rec.nickname || '',
          rec.nickname || '',
          normalizedRegion,
          normalizedRegion,
          normalizedCountry,
          normalizedCountry,
          Number(rec.followers || 0),
          safeCoins,
          safeTodayDiamonds,
          safeTodayEarnings,
          safeTodayRevenue,
          rec.sessions30d ?? null,
          rec.hours30d ?? null,
          qualification,
          rec.statusNote || '',
          rec.statusNote || '',
          now,
          existing.id,
          tenantId
        );
      return false;
    }

    const defaultNote =
      qualification === 'advanced_invitable'
        ? '公会后台邀请查询通过 (进阶邀请)'
        : '公会后台邀请查询通过 (可邀请)';

    const insertRes = this.db
      .prepare(
        `INSERT OR IGNORE INTO streamer_assignments (
           streamer_uid, nickname, region, country, followers, coins,
           today_diamonds, today_earnings, today_revenue,
           sessions_30d, hours_30d, invite_qualification, verify_note, dispatch_status,
           assigned_employee_id, assigned_by_id, assigned_by_name, assigned_at_ms,
           recycle_count, staff_remark, tenant_id, entered_pool_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_assign', NULL, NULL, '', NULL, 0, '', ?, ?, ?)`
      )
      .run(
        uid,
        rec.nickname || uid,
        normalizedRegion,
        normalizedCountry,
        Number(rec.followers || 0),
        safeCoins,
        safeTodayDiamonds,
        safeTodayEarnings,
        safeTodayRevenue,
        rec.sessions30d ?? null,
        rec.hours30d ?? null,
        qualification,
        rec.statusNote || defaultNote,
        tenantId,
        now,
        now
      );
    return Number(insertRes.changes || 0) > 0;
  }

  public syncBatchFromCollectorStore(streamers: StreamerRecord[]): {
    newlyAdded: number;
    totalQualifiedScanned: number;
  } {
    // 第一层：单批次内存按规范化用户名（去 @、去首尾空格、小写）去重并保留最高指标
    const dedupMap = new Map<string, StreamerRecord>();
    for (const s of streamers || []) {
      const qualified =
        s.verifyStatus === 'invitable' ||
        s.verifyStatus === 'advanced_invitable' ||
        s.isQualifiedLocked;
      if (!qualified) continue;
      const key = String(s.displayId || '').trim().replace(/^@/, '').toLowerCase();
      if (!key) continue;
      const prev = dedupMap.get(key);
      if (!prev) {
        dedupMap.set(key, s);
      } else {
        const nextIsAdv =
          s.verifyStatus === 'advanced_invitable' || prev.verifyStatus === 'advanced_invitable';
        dedupMap.set(key, {
          ...prev,
          ...s,
          followers: Math.max(Number(prev.followers || 0), Number(s.followers || 0)),
          coins: Math.max(Number(prev.coins || 0), Number(s.coins || 0)),
          todayDiamonds: Math.max(Number(prev.todayDiamonds || 0), Number(s.todayDiamonds || 0)),
          todayEarnings: Math.max(Number(prev.todayEarnings || 0), Number(s.todayEarnings || 0)),
          todayRevenue: Math.max(Number(prev.todayRevenue || 0), Number(s.todayRevenue || 0)),
          verifyStatus: nextIsAdv ? 'advanced_invitable' : (s.verifyStatus || prev.verifyStatus),
        });
      }
    }

    const dedupedList = Array.from(dedupMap.values());
    let newlyAdded = 0;
    const totalQualifiedScanned = dedupedList.length;
    const tx = this.db.transaction((items: StreamerRecord[]) => {
      for (const s of items) {
        if (this.ingestQualifiedStreamer(s)) {
          newlyAdded += 1;
        }
      }
    });
    tx(dedupedList);
    return { newlyAdded, totalQualifiedScanned };
  }

  public updateLiveMetricsByHandle(
    displayId: string,
    coins: number,
    followers = 0,
    today?: { todayDiamonds?: number; todayEarnings?: number; todayRevenue?: number }
  ): void {
    const uid = (displayId || '').trim().replace(/^@/, '');
    if (!uid) return;
    const safeTodayDiamonds = Math.max(0, Number(today?.todayDiamonds ?? coins) || 0);
    const safeCoins = Math.max(0, Number(coins) || 0, safeTodayDiamonds);
    const safeEarnings = Math.max(0, Number(today?.todayEarnings || 0) || 0);
    const safeRevenue = Math.max(0, Number(today?.todayRevenue || 0) || 0);
    const safeFollowers = Math.max(0, Number(followers) || 0);
    if (safeCoins <= 0 && safeFollowers <= 0 && safeEarnings <= 0 && safeRevenue <= 0) return;

    this.db
      .prepare(
        `UPDATE streamer_assignments
         SET coins = MAX(coins, ?),
             today_diamonds = MAX(COALESCE(today_diamonds, 0), ?),
             today_earnings = MAX(COALESCE(today_earnings, 0), ?),
             today_revenue = MAX(COALESCE(today_revenue, 0), ?),
             followers = MAX(followers, ?),
             updated_at_ms = ?
         WHERE lower(streamer_uid) = lower(?)`
      )
      .run(safeCoins, safeTodayDiamonds, safeEarnings, safeRevenue, safeFollowers, Date.now(), uid);
  }

  public verifyHandlesEnteredPool(handles: string[]): {
    verifiedHandles: string[];
    missingHandles: string[];
    allEntered: boolean;
    checkedCount: number;
  } {
    const cleaned = Array.from(
      new Set(
        (handles || [])
          .map((h) => String(h || '').trim().replace(/^@/, ''))
          .filter(Boolean)
      )
    );
    if (cleaned.length === 0) {
      return {
        verifiedHandles: [],
        missingHandles: [],
        allEntered: true,
        checkedCount: 0,
      };
    }

    const stmt = this.db.prepare(
      `SELECT streamer_uid FROM streamer_assignments WHERE lower(streamer_uid) = lower(?) LIMIT 1`
    );
    const verifiedHandles: string[] = [];
    const missingHandles: string[] = [];

    for (const handle of cleaned) {
      const found = stmt.get(handle) as { streamer_uid: string } | undefined;
      if (found) {
        verifiedHandles.push(found.streamer_uid);
      } else {
        missingHandles.push(handle);
      }
    }

    return {
      verifiedHandles,
      missingHandles,
      allEntered: missingHandles.length === 0,
      checkedCount: cleaned.length,
    };
  }

  // ==================== 主播分配核心逻辑 (手动分配 / 自动轮询均分 / 回收重分配) ====================

  private mapAssignmentRow(r: RawAssignmentRow): PoolStreamerItem {
    const inviteQualification: InviteQualificationType =
      r.invite_qualification === 'advanced_invitable' ||
      /进阶邀请|advanced_invitable/i.test(r.verify_note || '')
        ? 'advanced_invitable'
        : 'invitable';

    return {
      id: r.id,
      streamerUid: r.streamer_uid,
      nickname: r.nickname || r.streamer_uid,
      region: r.region,
      country: r.country,
      followers: r.followers,
      coins: Math.max(Number(r.coins || 0), Number(r.today_diamonds || 0)),
      todayDiamonds: Number(r.today_diamonds || r.coins || 0),
      todayEarnings: Number(r.today_earnings || 0),
      todayRevenue: Number(r.today_revenue || 0),
      sessions30d: r.sessions_30d,
      hours30d: r.hours_30d,
      inviteQualification,
      verifyNote: r.verify_note,
      dispatchStatus: r.dispatch_status,
      assignedEmployeeId: r.assigned_employee_id,
      assignedEmployeeName: r.assigned_employee_name || '',
      assignedEmployeeUsername: r.assigned_employee_username || '',
      assignedById: r.assigned_by_id,
      assignedByName: r.assigned_by_name || '',
      assignedAtMs: r.assigned_at_ms,
      assignedAtText: formatDateTimeText(r.assigned_at_ms),
      recycleCount: r.recycle_count,
      staffRemark: r.staff_remark || '',
      contactedAtMs: r.contacted_at_ms ?? null,
      contactedAtText: formatDateTimeText(r.contacted_at_ms),
      isContacted:
        Boolean(r.contacted_at_ms) ||
        r.dispatch_status === 'inviting' ||
        r.dispatch_status === 'invite_success' ||
        r.dispatch_status === 'invite_failed',
      enteredPoolAtMs: r.entered_pool_at_ms,
      enteredPoolAtText: formatDateTimeText(r.entered_pool_at_ms),
      updatedAtMs: r.updated_at_ms,
      updatedAtText: formatDateTimeText(r.updated_at_ms),
    };
  }

  public queryAdminStreamers(params: {
    bucket: 'public_pool' | 'assigned_all' | 'all';
    status?: string;
    qualification?: string;
    region?: string;
    employeeId?: number;
    search?: string;
    page?: number;
    pageSize?: number;
    tenantId?: number;
  }): {
    items: PoolStreamerItem[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    facets: { regions: string[]; countries: string[] };
  } {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(params.pageSize) || 50));
    const clauses: string[] = ['sa.tenant_id = ?'];
    const bindArgs: Array<string | number> = [tenantId];

    if (params.bucket === 'public_pool') {
      clauses.push(
        `sa.assigned_employee_id IS NULL AND sa.dispatch_status IN ('pending_assign', 'recycled')`
      );
    } else if (params.bucket === 'assigned_all') {
      clauses.push(`sa.assigned_employee_id IS NOT NULL`);
    }

    if (params.status) {
      clauses.push(`sa.dispatch_status = ?`);
      bindArgs.push(params.status);
    }

    if (params.qualification === 'invitable' || params.qualification === 'advanced_invitable') {
      clauses.push(`sa.invite_qualification = ?`);
      bindArgs.push(params.qualification);
    }

    const regionFilter = (params.region || '').trim();
    if (regionFilter && regionFilter !== 'all') {
      clauses.push(`(sa.region = ? OR sa.country = ?)`);
      bindArgs.push(regionFilter, regionFilter);
    }

    if (params.employeeId && params.employeeId > 0) {
      clauses.push(`sa.assigned_employee_id = ?`);
      bindArgs.push(params.employeeId);
    }

    const search = (params.search || '').trim().toLowerCase();
    if (search) {
      clauses.push(
        `(lower(sa.streamer_uid) LIKE ? OR lower(sa.nickname) LIKE ? OR lower(sa.staff_remark) LIKE ?)`
      );
      const likePat = `%${search}%`;
      bindArgs.push(likePat, likePat, likePat);
    }

    const whereSql = clauses.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM streamer_assignments sa WHERE ${whereSql}`)
      .get(...bindArgs) as { cnt: number };

    const total = Number(countRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const orderSql =
      params.bucket === 'public_pool'
        ? `sa.entered_pool_at_ms DESC`
        : `COALESCE(sa.assigned_at_ms, sa.updated_at_ms) DESC`;

    const rows = this.db
      .prepare(
        `SELECT
           sa.*,
           e.display_name AS assigned_employee_name,
           e.username AS assigned_employee_username
         FROM streamer_assignments sa
         LEFT JOIN employees e ON e.id = sa.assigned_employee_id
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`
      )
      .all(...bindArgs, pageSize, offset) as RawAssignmentRow[];

    const regionFacetRows = this.db
      .prepare(
        `SELECT DISTINCT region AS val FROM streamer_assignments WHERE tenant_id = ? AND region != '' AND region != 'AUTO' ORDER BY region ASC`
      )
      .all(tenantId) as Array<{ val: string }>;
    const countryFacetRows = this.db
      .prepare(
        `SELECT DISTINCT country AS val FROM streamer_assignments WHERE tenant_id = ? AND country != '' AND country != 'AUTO' ORDER BY country ASC`
      )
      .all(tenantId) as Array<{ val: string }>;

    const seenUid = new Set<string>();
    const dedupedItems: PoolStreamerItem[] = [];
    for (const r of rows) {
      const k = String(r.streamer_uid || '').trim().replace(/^@/, '').toLowerCase();
      if (!k || seenUid.has(k)) continue;
      seenUid.add(k);
      dedupedItems.push(this.mapAssignmentRow(r));
    }

    return {
      items: dedupedItems,
      total,
      page: safePage,
      pageSize,
      totalPages,
      facets: {
        regions: regionFacetRows.map((r) => r.val),
        countries: countryFacetRows.map((r) => r.val),
      },
    };
  }

  public manualAssignStreamers(params: {
    assignmentIds: number[];
    targetEmployeeId: number;
    operator: AuthUser;
    tenantId?: number;
  }): { assignedCount: number; targetEmployeeName: string } {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const { assignmentIds, targetEmployeeId, operator } = params;
    if (!assignmentIds || assignmentIds.length === 0) {
      throw new Error('请先勾选至少一名待分配主播');
    }

    const emp = this.db
      .prepare(`SELECT id, username, display_name, role, is_active FROM employees WHERE id = ? AND tenant_id = ?`)
      .get(targetEmployeeId, tenantId) as RawEmployeeRow | undefined;

    if (!emp || emp.role !== 'staff') {
      throw new Error('目标员工不存在或不属于当前账号');
    }
    if (emp.is_active !== 1) {
      throw new Error(`员工 "${emp.display_name}" 已被禁用，无法分配主播`);
    }

    const now = Date.now();
    const timeText = formatDateTimeText(now);
    const batchId = `MAN-${now}`;
    const operatorLabel = `${operator.displayName} (${operator.username})`;
    const targetLabel = `${emp.display_name} (${emp.username})`;

    let assignedCount = 0;

    const tx = this.db.transaction(() => {
      const selectStmt = this.db.prepare(
        `SELECT id, streamer_uid, assigned_employee_id FROM streamer_assignments WHERE id = ? AND tenant_id = ?`
      );
      const updateStmt = this.db.prepare(
        `UPDATE streamer_assignments
         SET dispatch_status = 'assigned',
             assigned_employee_id = ?,
             assigned_by_id = ?,
             assigned_by_name = ?,
             assigned_at_ms = ?,
             updated_at_ms = ?
         WHERE id = ? AND tenant_id = ?`
      );
      const insertLogStmt = this.db.prepare(
        `INSERT INTO dispatch_logs (
           streamer_uid, action_type, operator_id, operator_name,
           target_employee_id, target_employee_name, batch_id, tenant_id, created_at_ms, created_time_text
         ) VALUES (?, 'manual_assign', ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const id of assignmentIds) {
        const row = selectStmt.get(Number(id), tenantId) as
          | { id: number; streamer_uid: string; assigned_employee_id: number | null }
          | undefined;
        if (!row || row.assigned_employee_id !== null) continue;

        updateStmt.run(emp.id, operator.id, operatorLabel, now, now, row.id, tenantId);
        insertLogStmt.run(
          row.streamer_uid,
          operator.id,
          operatorLabel,
          emp.id,
          targetLabel,
          batchId,
          tenantId,
          now,
          timeText
        );
        assignedCount += 1;
      }
    });

    tx();

    if (assignedCount === 0) {
      throw new Error('所选主播已被分配或不在公共池中，请刷新公共池后重试');
    }

    return { assignedCount, targetEmployeeName: targetLabel };
  }

  public autoRoundRobinAssign(params: {
    singleBatchCount: number;
    employeeIds?: number[];
    operator: AuthUser;
    tenantId?: number;
  }): {
    assignedCount: number;
    breakdown: Array<{ employeeId: number; displayName: string; count: number }>;
  } {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const count = Math.min(500, Math.max(1, Math.floor(Number(params.singleBatchCount) || 0)));
    if (count <= 0) {
      throw new Error('请输入大于 0 的单次分配数量');
    }

    // Fetch active staff ordered by round_robin_cursor ASC for strict fairness across batches
    let activeStaff = this.db
      .prepare(
        `SELECT id, username, display_name, round_robin_cursor
         FROM employees
         WHERE role = 'staff' AND is_active = 1 AND tenant_id = ?
         ORDER BY round_robin_cursor ASC, id ASC`
      )
      .all(tenantId) as Array<{
      id: number;
      username: string;
      display_name: string;
      round_robin_cursor: number;
    }>;

    if (params.employeeIds && params.employeeIds.length > 0) {
      const allowed = new Set(params.employeeIds.map(Number));
      activeStaff = activeStaff.filter((s) => allowed.has(s.id));
    }

    if (activeStaff.length === 0) {
      throw new Error('当前没有启用状态的员工账号，请先在「员工账号管理」新增或启用员工');
    }

    const availableStreamers = this.db
      .prepare(
        `SELECT id, streamer_uid
         FROM streamer_assignments
         WHERE tenant_id = ?
           AND assigned_employee_id IS NULL
           AND dispatch_status IN ('pending_assign', 'recycled')
         ORDER BY entered_pool_at_ms ASC, id ASC
         LIMIT ?`
      )
      .all(tenantId, count) as Array<{ id: number; streamer_uid: string }>;

    if (availableStreamers.length === 0) {
      throw new Error('公共主播池当前暂无待分配的可邀请主播');
    }

    const now = Date.now();
    const timeText = formatDateTimeText(now);
    const batchId = `RR-${now}`;
    const operatorLabel = `${params.operator.displayName} (${params.operator.username})`;

    const perEmpCounter = new Map<number, number>();
    for (const s of activeStaff) perEmpCounter.set(s.id, 0);

    const tx = this.db.transaction(() => {
      const updateStmt = this.db.prepare(
        `UPDATE streamer_assignments
         SET dispatch_status = 'assigned',
             assigned_employee_id = ?,
             assigned_by_id = ?,
             assigned_by_name = ?,
             assigned_at_ms = ?,
             updated_at_ms = ?
         WHERE id = ? AND tenant_id = ?`
      );
      const bumpCursorStmt = this.db.prepare(
        `UPDATE employees SET round_robin_cursor = round_robin_cursor + 1, updated_at_ms = ? WHERE id = ? AND tenant_id = ?`
      );
      const insertLogStmt = this.db.prepare(
        `INSERT INTO dispatch_logs (
           streamer_uid, action_type, operator_id, operator_name,
           target_employee_id, target_employee_name, batch_id, tenant_id, created_at_ms, created_time_text
         ) VALUES (?, 'round_robin_assign', ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < availableStreamers.length; i++) {
        const streamer = availableStreamers[i];
        const staff = activeStaff[i % activeStaff.length];
        const targetLabel = `${staff.display_name} (${staff.username})`;

        updateStmt.run(staff.id, params.operator.id, operatorLabel, now, now, streamer.id, tenantId);
        bumpCursorStmt.run(now, staff.id, tenantId);
        insertLogStmt.run(
          streamer.streamer_uid,
          params.operator.id,
          operatorLabel,
          staff.id,
          targetLabel,
          batchId,
          tenantId,
          now,
          timeText
        );

        perEmpCounter.set(staff.id, (perEmpCounter.get(staff.id) || 0) + 1);
      }
    });

    tx();

    const breakdown = activeStaff
      .map((s) => ({
        employeeId: s.id,
        displayName: `${s.display_name} (${s.username})`,
        count: perEmpCounter.get(s.id) || 0,
      }))
      .filter((x) => x.count > 0);

    return {
      assignedCount: availableStreamers.length,
      breakdown,
    };
  }

  public recycleStreamersToPublicPool(params: {
    assignmentIds: number[];
    operator: AuthUser;
    tenantId?: number;
  }): { recycledCount: number } {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const { assignmentIds, operator } = params;
    if (!assignmentIds || assignmentIds.length === 0) {
      throw new Error('请选择要回收的主播');
    }

    const now = Date.now();
    const timeText = formatDateTimeText(now);
    const batchId = `REC-${now}`;
    const operatorLabel = `${operator.displayName} (${operator.username})`;

    let recycledCount = 0;

    const tx = this.db.transaction(() => {
      const getStmt = this.db.prepare(
        `SELECT sa.id, sa.streamer_uid, sa.assigned_employee_id, e.display_name, e.username
         FROM streamer_assignments sa
         LEFT JOIN employees e ON e.id = sa.assigned_employee_id
         WHERE sa.id = ? AND sa.tenant_id = ?`
      );
      const recycleStmt = this.db.prepare(
        `UPDATE streamer_assignments
         SET dispatch_status = 'recycled',
             assigned_employee_id = NULL,
             contacted_at_ms = NULL,
             recycle_count = recycle_count + 1,
             updated_at_ms = ?
         WHERE id = ? AND tenant_id = ?`
      );
      const insertLogStmt = this.db.prepare(
        `INSERT INTO dispatch_logs (
           streamer_uid, action_type, operator_id, operator_name,
           target_employee_id, target_employee_name, batch_id, tenant_id, created_at_ms, created_time_text
         ) VALUES (?, 'recycle', ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const id of assignmentIds) {
        const row = getStmt.get(Number(id), tenantId) as
          | {
              id: number;
              streamer_uid: string;
              assigned_employee_id: number | null;
              display_name: string | null;
              username: string | null;
            }
          | undefined;

        if (!row || row.assigned_employee_id === null) continue;

        const prevOwner = row.display_name
          ? `收回自 ${row.display_name} (${row.username}) → 放回公共池`
          : '收回放回公共池';

        recycleStmt.run(now, row.id, tenantId);
        insertLogStmt.run(
          row.streamer_uid,
          operator.id,
          operatorLabel,
          row.assigned_employee_id,
          prevOwner,
          batchId,
          tenantId,
          now,
          timeText
        );
        recycledCount += 1;
      }
    });

    tx();

    if (recycledCount === 0) {
      throw new Error('所选主播当前已在公共池中，无需重复回收');
    }

    return { recycledCount };
  }

  // ==================== 分配日志、操作日志与业绩看板 (Admin) ====================

  public getOverviewSummary(tenantId = 0): DispatchOverviewSummary {
    const statusCounts = this.db
      .prepare(
        `SELECT dispatch_status, COUNT(*) AS cnt
         FROM streamer_assignments
         WHERE tenant_id = ?
         GROUP BY dispatch_status`
      )
      .all(tenantId) as Array<{ dispatch_status: DispatchStatusCode; cnt: number }>;

    const map = new Map<DispatchStatusCode, number>();
    let totalPoolStreamers = 0;
    for (const r of statusCounts) {
      const c = Number(r.cnt || 0);
      map.set(r.dispatch_status, c);
      totalPoolStreamers += c;
    }

    const pendingAssignCount = map.get('pending_assign') || 0;
    const recycledPoolCount = map.get('recycled') || 0;

    const empStats = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_emp,
           SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_emp
         FROM employees
         WHERE role = 'staff' AND tenant_id = ?`
      )
      .get(tenantId) as { total_emp: number; active_emp: number | null };

    const qualCounts = this.db
      .prepare(
        `SELECT invite_qualification, COUNT(*) AS cnt
         FROM streamer_assignments
         WHERE tenant_id = ?
           AND assigned_employee_id IS NULL
           AND dispatch_status IN ('pending_assign', 'recycled')
         GROUP BY invite_qualification`
      )
      .all(tenantId) as Array<{ invite_qualification: string; cnt: number }>;

    let standardInvitablePoolCount = 0;
    let advancedInvitablePoolCount = 0;
    for (const q of qualCounts) {
      if (q.invite_qualification === 'advanced_invitable') {
        advancedInvitablePoolCount += Number(q.cnt || 0);
      } else {
        standardInvitablePoolCount += Number(q.cnt || 0);
      }
    }

    return {
      publicPoolAvailableCount: pendingAssignCount + recycledPoolCount,
      standardInvitablePoolCount,
      advancedInvitablePoolCount,
      pendingAssignCount,
      recycledPoolCount,
      assignedActiveCount: map.get('assigned') || 0,
      invitingCount: map.get('inviting') || 0,
      inviteSuccessCount: map.get('invite_success') || 0,
      inviteFailedCount: map.get('invite_failed') || 0,
      totalPoolStreamers,
      activeEmployeesCount: Number(empStats?.active_emp || 0),
      totalEmployeesCount: Number(empStats?.total_emp || 0),
      inviteScriptTemplate: this.getInviteScriptTemplate(tenantId),
    };
  }

  public getPerformanceLeaderboard(tenantId = 0): EmployeePerformanceRow[] {
    const rows = this.db
      .prepare(
        `SELECT
           e.id AS employee_id,
           e.username,
           e.display_name,
           e.is_active,
           COUNT(sa.id) AS current_assigned_count,
           SUM(CASE WHEN sa.dispatch_status = 'inviting' THEN 1 ELSE 0 END) AS inviting_count,
           SUM(CASE WHEN sa.dispatch_status = 'invite_success' THEN 1 ELSE 0 END) AS invite_success_count,
           SUM(CASE WHEN sa.dispatch_status = 'invite_failed' THEN 1 ELSE 0 END) AS invite_failed_count,
           (
             SELECT COUNT(*)
             FROM dispatch_logs dl
             WHERE dl.target_employee_id = e.id
               AND dl.tenant_id = e.tenant_id
               AND dl.action_type IN ('manual_assign', 'round_robin_assign')
           ) AS cumulative_dispatched_count
         FROM employees e
         LEFT JOIN streamer_assignments sa ON sa.assigned_employee_id = e.id AND sa.tenant_id = e.tenant_id
         WHERE e.role = 'staff' AND e.tenant_id = ?
         GROUP BY e.id
         ORDER BY invite_success_count DESC, current_assigned_count DESC, e.id ASC`
      )
      .all(tenantId) as Array<{
      employee_id: number;
      username: string;
      display_name: string;
      is_active: number;
      current_assigned_count: number;
      inviting_count: number | null;
      invite_success_count: number | null;
      invite_failed_count: number | null;
      cumulative_dispatched_count: number;
    }>;

    return rows.map((r) => {
      const currentAssigned = Number(r.current_assigned_count || 0);
      const successCount = Number(r.invite_success_count || 0);
      const successRate =
        currentAssigned > 0 ? Math.round((successCount / currentAssigned) * 1000) / 10 : 0;
      return {
        employeeId: r.employee_id,
        username: r.username,
        displayName: r.display_name,
        isActive: r.is_active === 1,
        currentAssignedCount: currentAssigned,
        cumulativeDispatchedCount: Number(r.cumulative_dispatched_count || 0),
        invitingCount: Number(r.inviting_count || 0),
        inviteSuccessCount: successCount,
        inviteFailedCount: Number(r.invite_failed_count || 0),
        successRate,
      };
    });
  }

  public listDispatchLogs(params: {
    actionType?: string;
    employeeId?: number;
    search?: string;
    limit?: number;
    tenantId?: number;
  }): { items: DispatchLogRecord[]; total: number } {
    const tenantId = Math.max(0, Math.floor(Number(params.tenantId) || 0));
    const limit = Math.min(500, Math.max(20, Number(params.limit) || 150));
    const clauses: string[] = ['tenant_id = ?'];
    const args: Array<string | number> = [tenantId];

    if (params.actionType) {
      clauses.push(`action_type = ?`);
      args.push(params.actionType);
    }
    if (params.employeeId && params.employeeId > 0) {
      clauses.push(`target_employee_id = ?`);
      args.push(params.employeeId);
    }
    const search = (params.search || '').trim().toLowerCase();
    if (search) {
      clauses.push(
        `(lower(streamer_uid) LIKE ? OR lower(target_employee_name) LIKE ? OR lower(operator_name) LIKE ?)`
      );
      const pat = `%${search}%`;
      args.push(pat, pat, pat);
    }

    const whereSql = clauses.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM dispatch_logs WHERE ${whereSql}`)
      .get(...args) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT * FROM dispatch_logs
         WHERE ${whereSql}
         ORDER BY created_at_ms DESC, id DESC
         LIMIT ?`
      )
      .all(...args, limit) as Array<{
      id: number;
      streamer_uid: string;
      action_type: DispatchActionType;
      operator_id: number;
      operator_name: string;
      target_employee_id: number | null;
      target_employee_name: string;
      batch_id: string;
      created_at_ms: number;
      created_time_text: string;
    }>;

    return {
      total: Number(countRow?.cnt || 0),
      items: rows.map((r) => ({
        id: r.id,
        streamerUid: r.streamer_uid,
        actionType: r.action_type,
        operatorId: r.operator_id,
        operatorName: r.operator_name,
        targetEmployeeId: r.target_employee_id,
        targetEmployeeName: r.target_employee_name,
        batchId: r.batch_id,
        createdAtMs: r.created_at_ms,
        createdTimeText: r.created_time_text,
      })),
    };
  }

  public listEmployeeOperationLogs(params: {
    employeeId?: number;
    limit?: number;
    tenantId?: number;
  }): StaffOperationLogRecord[] {
    const limit = Math.min(300, Math.max(20, Number(params.limit) || 100));
    const clauses: string[] = ['1=1'];
    const args: Array<number> = [];
    if (typeof params.tenantId === 'number') {
      clauses.push(`tenant_id = ?`);
      args.push(Math.max(0, Math.floor(params.tenantId)));
    }
    if (params.employeeId && params.employeeId > 0) {
      clauses.push(`employee_id = ?`);
      args.push(params.employeeId);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM employee_operation_logs
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at_ms DESC, id DESC
         LIMIT ?`
      )
      .all(...args, limit) as Array<{
      id: number;
      employee_id: number;
      employee_username: string;
      employee_name: string;
      streamer_uid: string;
      operation_type: StaffOperationType;
      old_status: string;
      new_status: string;
      detail: string;
      created_at_ms: number;
      created_time_text: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      employeeUsername: r.employee_username,
      employeeName: r.employee_name,
      streamerUid: r.streamer_uid,
      operationType: r.operation_type,
      oldStatus: r.old_status,
      newStatus: r.new_status,
      detail: r.detail,
      createdAtMs: r.created_at_ms,
      createdTimeText: r.created_time_text,
    }));
  }

  // ==================== 员工手机网页端专属接口 (严格权限隔离：仅本人名下数据) ====================

  public getStaffPersonalSummary(employeeId: number): StaffPersonalSummary {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS assigned_total,
           SUM(CASE WHEN dispatch_status = 'assigned' THEN 1 ELSE 0 END) AS pending_follow_count,
           SUM(CASE WHEN dispatch_status = 'inviting' THEN 1 ELSE 0 END) AS inviting_count,
           SUM(CASE WHEN dispatch_status = 'invite_success' THEN 1 ELSE 0 END) AS invite_success_count,
           SUM(CASE WHEN dispatch_status = 'invite_failed' THEN 1 ELSE 0 END) AS invite_failed_count
         FROM streamer_assignments
         WHERE assigned_employee_id = ?`
      )
      .get(employeeId) as {
      assigned_total: number;
      pending_follow_count: number | null;
      inviting_count: number | null;
      invite_success_count: number | null;
      invite_failed_count: number | null;
    };

    const assignedTotal = Number(row?.assigned_total || 0);
    const inviteSuccessCount = Number(row?.invite_success_count || 0);
    const successRate =
      assignedTotal > 0 ? Math.round((inviteSuccessCount / assignedTotal) * 1000) / 10 : 0;

    return {
      assignedTotal,
      pendingFollowCount: Number(row?.pending_follow_count || 0),
      invitingCount: Number(row?.inviting_count || 0),
      inviteSuccessCount,
      inviteFailedCount: Number(row?.invite_failed_count || 0),
      successRate,
      inviteScriptTemplate: this.getInviteScriptTemplate(),
    };
  }

  public listStaffOwnStreamers(
    employeeId: number,
    filters: {
      status?: string;
      contacted?: string;
      region?: string;
      country?: string;
      search?: string;
      page?: number;
      pageSize?: number;
    }
  ): {
    items: PoolStreamerItem[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    facets: { regions: string[]; countries: string[] };
  } {
    const page = Math.max(1, Number(filters.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(filters.pageSize) || 30));
    const clauses: string[] = [`sa.assigned_employee_id = ?`];
    const args: Array<string | number> = [employeeId];

    if (filters.status && filters.status !== 'all') {
      clauses.push(`sa.dispatch_status = ?`);
      args.push(filters.status);
    }

    if (filters.contacted === 'uncontacted') {
      clauses.push(
        `(sa.contacted_at_ms IS NULL AND sa.dispatch_status IN ('assigned', 'pending_assign', 'recycled'))`
      );
    } else if (filters.contacted === 'contacted') {
      clauses.push(
        `(sa.contacted_at_ms IS NOT NULL OR sa.dispatch_status IN ('inviting', 'invite_success', 'invite_failed'))`
      );
    }

    const regionFilter = (filters.region || '').trim();
    if (regionFilter && regionFilter !== 'all') {
      clauses.push(`sa.region = ?`);
      args.push(regionFilter);
    }

    const countryFilter = (filters.country || '').trim();
    if (countryFilter && countryFilter !== 'all') {
      clauses.push(`sa.country = ?`);
      args.push(countryFilter);
    }

    const search = (filters.search || '').trim().toLowerCase();
    if (search) {
      clauses.push(
        `(lower(sa.streamer_uid) LIKE ? OR lower(sa.nickname) LIKE ? OR lower(sa.staff_remark) LIKE ?)`
      );
      const pat = `%${search}%`;
      args.push(pat, pat, pat);
    }

    const whereSql = clauses.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM streamer_assignments sa WHERE ${whereSql}`)
      .get(...args) as { cnt: number };

    const total = Number(countRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = this.db
      .prepare(
        `SELECT
           sa.*,
           e.display_name AS assigned_employee_name,
           e.username AS assigned_employee_username
         FROM streamer_assignments sa
         JOIN employees e ON e.id = sa.assigned_employee_id
         WHERE ${whereSql}
         ORDER BY
           COALESCE(sa.assigned_at_ms, sa.entered_pool_at_ms, sa.updated_at_ms) DESC,
           sa.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...args, pageSize, offset) as RawAssignmentRow[];

    const regionFacetRows = this.db
      .prepare(
        `SELECT DISTINCT region AS val FROM streamer_assignments WHERE assigned_employee_id = ? AND region != '' AND region != 'AUTO' ORDER BY region ASC`
      )
      .all(employeeId) as Array<{ val: string }>;
    const countryFacetRows = this.db
      .prepare(
        `SELECT DISTINCT country AS val FROM streamer_assignments WHERE assigned_employee_id = ? AND country != '' AND country != 'AUTO' ORDER BY country ASC`
      )
      .all(employeeId) as Array<{ val: string }>;

    return {
      items: rows.map((r) => this.mapAssignmentRow(r)),
      total,
      page: safePage,
      pageSize,
      totalPages,
      facets: {
        regions: regionFacetRows.map((r) => r.val),
        countries: countryFacetRows.map((r) => r.val),
      },
    };
  }

  public updateStaffStreamerStatus(params: {
    employee: AuthUser;
    assignmentId: number;
    newStatus: DispatchStatusCode;
    staffRemark?: string;
  }): PoolStreamerItem {
    const allowedStatuses: DispatchStatusCode[] = [
      'assigned',
      'inviting',
      'invite_success',
      'invite_failed',
    ];
    if (!allowedStatuses.includes(params.newStatus)) {
      throw new Error('非法的邀约状态变更请求');
    }

    // Strict ownership check: employee can ONLY modify streamers currently assigned to their own id!
    const existing = this.db
      .prepare(
        `SELECT id, streamer_uid, dispatch_status, staff_remark
         FROM streamer_assignments
         WHERE id = ? AND assigned_employee_id = ?
         LIMIT 1`
      )
      .get(params.assignmentId, params.employee.id) as
      | {
          id: number;
          streamer_uid: string;
          dispatch_status: DispatchStatusCode;
          staff_remark: string;
        }
      | undefined;

    if (!existing) {
      throw new Error('无权操作该主播（可能已被管理员回收或不属于您的名下）');
    }

    const now = Date.now();
    const nextRemark =
      params.staffRemark !== undefined ? params.staffRemark.trim() : existing.staff_remark;

    this.db
      .prepare(
        `UPDATE streamer_assignments
         SET dispatch_status = ?,
             staff_remark = ?,
             updated_at_ms = ?
         WHERE id = ? AND assigned_employee_id = ?`
      )
      .run(params.newStatus, nextRemark, now, existing.id, params.employee.id);

    this.logStaffOperation({
      employee: params.employee,
      streamerUid: existing.streamer_uid,
      operationType: 'update_status',
      oldStatus: existing.dispatch_status,
      newStatus: params.newStatus,
      detail: nextRemark ? `更新状态并备注: ${nextRemark}` : `更新邀约状态`,
    });

    const updated = this.db
      .prepare(
        `SELECT sa.*, e.display_name AS assigned_employee_name, e.username AS assigned_employee_username
         FROM streamer_assignments sa
         JOIN employees e ON e.id = sa.assigned_employee_id
         WHERE sa.id = ?`
      )
      .get(existing.id) as RawAssignmentRow;

    return this.mapAssignmentRow(updated);
  }

  public markStaffStreamerContacted(params: {
    employee: AuthUser;
    assignmentId: number;
  }): PoolStreamerItem {
    const existing = this.db
      .prepare(
        `SELECT id, streamer_uid, dispatch_status, contacted_at_ms
         FROM streamer_assignments
         WHERE id = ? AND assigned_employee_id = ?
         LIMIT 1`
      )
      .get(params.assignmentId, params.employee.id) as
      | {
          id: number;
          streamer_uid: string;
          dispatch_status: DispatchStatusCode;
          contacted_at_ms: number | null;
        }
      | undefined;

    if (!existing) {
      throw new Error('无权操作该主播（可能已被管理员回收或不属于您的名下）');
    }

    const now = Date.now();
    const nextStatus: DispatchStatusCode =
      existing.dispatch_status === 'assigned' ? 'inviting' : existing.dispatch_status;

    this.db
      .prepare(
        `UPDATE streamer_assignments
         SET contacted_at_ms = COALESCE(contacted_at_ms, ?),
             dispatch_status = ?,
             updated_at_ms = ?
         WHERE id = ? AND assigned_employee_id = ?`
      )
      .run(now, nextStatus, now, existing.id, params.employee.id);

    this.logStaffOperation({
      employee: params.employee,
      streamerUid: existing.streamer_uid,
      operationType: 'contact_tiktok',
      oldStatus: existing.dispatch_status,
      newStatus: nextStatus,
      detail: `点击用户名跳转 TikTok 建联 (@${existing.streamer_uid})`,
    });

    const updated = this.db
      .prepare(
        `SELECT sa.*, e.display_name AS assigned_employee_name, e.username AS assigned_employee_username
         FROM streamer_assignments sa
         JOIN employees e ON e.id = sa.assigned_employee_id
         WHERE sa.id = ?`
      )
      .get(existing.id) as RawAssignmentRow;

    return this.mapAssignmentRow(updated);
  }

  public logStaffOperation(params: {
    employee: AuthUser;
    streamerUid: string;
    operationType: StaffOperationType;
    oldStatus?: string;
    newStatus?: string;
    detail?: string;
  }): void {
    // If streamerUid is provided for contact/copy actions, verify ownership silently
    if (
      params.streamerUid &&
      (params.operationType === 'contact_tiktok' || params.operationType === 'copy_script')
    ) {
      const owns = this.db
        .prepare(
          `SELECT id FROM streamer_assignments
           WHERE lower(streamer_uid) = lower(?) AND assigned_employee_id = ?
           LIMIT 1`
        )
        .get(params.streamerUid, params.employee.id);
      if (!owns) return;
    }

    const empRow = this.db
      .prepare(`SELECT tenant_id FROM employees WHERE id = ? LIMIT 1`)
      .get(params.employee.id) as { tenant_id: number } | undefined;
    const empTenantId = empRow ? Number(empRow.tenant_id || 0) : 0;

    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO employee_operation_logs (
           tenant_id, employee_id, employee_username, employee_name, streamer_uid,
           operation_type, old_status, new_status, detail, created_at_ms, created_time_text
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        empTenantId,
        params.employee.id,
        params.employee.username,
        params.employee.displayName,
        params.streamerUid || '',
        params.operationType,
        params.oldStatus || '',
        params.newStatus || '',
        params.detail || '',
        now,
        formatDateTimeText(now)
      );
  }
}
