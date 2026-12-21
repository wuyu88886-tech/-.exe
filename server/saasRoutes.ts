import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { DispatchDatabaseService } from './dispatchDb.ts';
import {
  SaasApiError,
  type SaasDatabaseService,
} from './saasDb.ts';
import {
  ALLOWED_AVATAR_TYPES,
  MAX_AVATAR_BYTES,
  extractAuthToken,
  matchesImageMagicBytes,
} from './dispatchRoutes.ts';
import type { AuthUser } from '../src/dispatchTypes.ts';
import type {
  PaymentMethod,
  PaymentStatus,
  RemoteCommandType,
  SaasTenantSummary,
} from '../src/saasTypes.ts';

interface AdminReq extends Request {
  adminUser?: AuthUser;
}

interface TenantReq extends Request {
  tenant?: SaasTenantSummary;
  tenantToken?: string;
}

interface AgentReq extends Request {
  agentTenantId?: number;
  agentTenant?: SaasTenantSummary;
  agentToken?: string;
  deviceId?: string;
}

function getClientMeta(req: Request): { ipAddress: string; userAgent: string } {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return {
    ipAddress: fwd || req.socket.remoteAddress || '',
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
  };
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof SaasApiError) {
    res.status(err.statusCode).json({
      ok: false,
      code: err.code,
      error: err.message,
      serverTimeMs: Date.now(),
    });
    return;
  }
  const safeMsg = err instanceof Error ? err.message : String(err);
  console.error('[saas:error]', safeMsg.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'));
  res.status(500).json({
    ok: false,
    code: 'ERR_BAD_REQUEST',
    error: '服务器内部错误，请稍后重试',
    serverTimeMs: Date.now(),
  });
}

function extractAgentToken(req: Request): string {
  const h = String(req.headers['x-agent-token'] || '').trim();
  if (h) return h;
  const auth = extractAuthToken(req);
  if (auth.startsWith('glt_')) return auth;
  return String(req.body?.agentToken || req.query.agentToken || '').trim();
}

const TENANT_AVATAR_FILE_REGEX = /^tenant_[0-9]+_[0-9]+_[a-f0-9]{12}\.(png|jpg|webp|gif)$/;

interface TenantProfileExtra {
  displayName?: string;
  avatarUrl?: string;
  updatedAt?: number;
}

export function createSaasRouter(options: {
  saasDb: SaasDatabaseService;
  dispatchDb: DispatchDatabaseService;
  dataDir?: string;
}): Router {
  const { saasDb, dispatchDb, dataDir } = options;
  const router = express.Router();
  const baseDataDir = dataDir || path.join(process.cwd(), 'data');
  const tenantProfilesPath = path.join(baseDataDir, 'tenant-profiles.json');
  const avatarsDir = path.join(baseDataDir, 'uploads', 'avatars');

  const readTenantProfiles = (): Record<string, TenantProfileExtra> => {
    try {
      if (!fs.existsSync(tenantProfilesPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(tenantProfilesPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, TenantProfileExtra>) : {};
    } catch {
      return {};
    }
  };

  const writeTenantProfiles = (profiles: Record<string, TenantProfileExtra>): void => {
    fs.mkdirSync(baseDataDir, { recursive: true });
    fs.writeFileSync(tenantProfilesPath, JSON.stringify(profiles, null, 2), 'utf8');
  };

  const enrichTenantProfile = (tenant: SaasTenantSummary): SaasTenantSummary => {
    const extra = readTenantProfiles()[String(tenant.id)];
    return {
      ...tenant,
      displayName: (extra?.displayName || '').trim() || tenant.tenantName,
      avatarUrl: extra?.avatarUrl || '',
    };
  };

  const forbidSubAdminPlatformAccess = (_req: Request, res: Response) => {
    res.status(403).json({
      ok: false,
      code: 'ERR_FORBIDDEN',
      error: '子后台无权访问授权订阅、套餐、卡密、续费、设备管理或平台配置接口，请联系平台总后台处理',
      serverTimeMs: Date.now(),
    });
  };

  // ==================== 权限中间件 ====================

  const requireSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
    const token = extractAuthToken(req);
    if (!token) {
      res.status(401).json({ ok: false, code: 'ERR_UNAUTHORIZED', error: '请先登录总后台' });
      return;
    }
    const user = dispatchDb.validateToken(token);
    if (!user || user.role !== 'admin') {
      res.status(403).json({ ok: false, code: 'ERR_FORBIDDEN', error: '仅平台总管理员可访问此接口' });
      return;
    }
    (req as AdminReq).adminUser = user;
    next();
  };

  const requireTenantAuth = (req: Request, res: Response, next: NextFunction) => {
    const token = extractAuthToken(req);
    if (!token) {
      res.status(401).json({ ok: false, code: 'ERR_UNAUTHORIZED', error: '未登录或会话已失效' });
      return;
    }
    const tenant = saasDb.validateTenantAccessToken(token);
    if (!tenant) {
      res.status(401).json({ ok: false, code: 'ERR_TOKEN_INVALID', error: '登录凭证已失效或已被强制下线，请重新登录' });
      return;
    }
    (req as TenantReq).tenant = tenant;
    (req as TenantReq).tenantToken = token;
    next();
  };

  const requireAgentAuth = (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractAgentToken(req);
      const { tenantId, tenant } = saasDb.validateAgentToken(token);
      (req as AgentReq).agentTenantId = tenantId;
      (req as AgentReq).agentTenant = tenant;
      (req as AgentReq).agentToken = token;
      (req as AgentReq).deviceId = String(
        req.headers['x-device-id'] || req.body?.deviceId || req.query.deviceId || ''
      ).trim();
      next();
    } catch (err) {
      sendError(res, err);
    }
  };

  // ==================== 一、总后台接口 (/api/admin/*) ====================

  router.get('/admin/tenants', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const status = String(req.query.status || 'ALL').trim();
      const search = String(req.query.search || '').trim();
      const items = saasDb.listTenants({ status, search });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const result = saasDb.createTenant(
        {
          tenantName: String(req.body?.tenantName || ''),
          contactName: String(req.body?.contactName || ''),
          contactPhone: String(req.body?.contactPhone || ''),
          contactEmail: String(req.body?.contactEmail || ''),
          username: String(req.body?.username || ''),
          password: String(req.body?.password || ''),
          planId: req.body?.planId ? Number(req.body.planId) : undefined,
          startAt: req.body?.startAt ? Number(req.body.startAt) : undefined,
          expireAt: req.body?.expireAt ? Number(req.body.expireAt) : undefined,
          durationMonths: req.body?.durationMonths ? Number(req.body.durationMonths) : undefined,
          amount: req.body?.amount !== undefined ? Number(req.body.amount) : undefined,
          paymentMethod: req.body?.paymentMethod as PaymentMethod | undefined,
          proofRef: String(req.body?.proofRef || ''),
          remark: String(req.body?.remark || ''),
          offlineGraceMinutes: req.body?.offlineGraceMinutes ? Number(req.body.offlineGraceMinutes) : undefined,
          dataRetentionDays: req.body?.dataRetentionDays ? Number(req.body.dataRetentionDays) : undefined,
        },
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.status(201).json({ ok: true, ...result, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/tenants/:id', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const detail = saasDb.getTenantDetail(Number(req.params.id));
      res.json({ ok: true, ...detail, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.put('/admin/tenants/:id', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.updateTenant(
        Number(req.params.id),
        req.body || {},
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/admin/tenants/:id', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      saasDb.deleteTenant(Number(req.params.id), admin.id, meta.ipAddress, meta.userAgent);
      res.json({ ok: true, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/renew', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const result = saasDb.renewTenant(
        Number(req.params.id),
        {
          planId: req.body?.planId ? Number(req.body.planId) : undefined,
          startAt: req.body?.startAt ? Number(req.body.startAt) : undefined,
          expireAt: req.body?.expireAt ? Number(req.body.expireAt) : undefined,
          durationMonths: req.body?.durationMonths ? Number(req.body.durationMonths) : undefined,
          amount: req.body?.amount !== undefined ? Number(req.body.amount) : undefined,
          paymentMethod: req.body?.paymentMethod as PaymentMethod | undefined,
          proofRef: String(req.body?.proofRef || ''),
          remark: String(req.body?.remark || ''),
        },
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, ...result, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/suspend', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.setTenantStatus(
        Number(req.params.id),
        'SUSPENDED',
        String(req.body?.reason || '总后台手动暂停'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/resume', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.setTenantStatus(
        Number(req.params.id),
        'ACTIVE',
        String(req.body?.reason || '总后台手动恢复'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/disable', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.setTenantStatus(
        Number(req.params.id),
        'DISABLED',
        String(req.body?.reason || '总后台手动禁用'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/enable', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.setTenantStatus(
        Number(req.params.id),
        'ACTIVE',
        String(req.body?.reason || '总后台手动启用'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/expire', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.setTenantStatus(
        Number(req.params.id),
        'EXPIRED',
        String(req.body?.reason || '总后台手动设为已到期'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/reset-password', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const result = saasDb.resetTenantPassword(
        Number(req.params.id),
        String(req.body?.newPassword || ''),
        {
          reprovisionActive: Boolean(req.body?.reprovisionActive),
          expireAt: req.body?.expireAt ? Number(req.body.expireAt) : undefined,
          planId: req.body?.planId ? Number(req.body.planId) : undefined,
        },
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, ...result, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/clear-credentials', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const tenant = saasDb.clearTenantCredentials(
        Number(req.params.id),
        {
          reason: String(req.body?.reason || '总后台执行账号凭证清零'),
          deleteBusinessData: Boolean(req.body?.deleteBusinessData),
        },
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, tenant, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/reset-token', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const result = saasDb.resetTenantAgentToken(
        Number(req.params.id),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, ...result, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/kick', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      saasDb.kickTenant(
        Number(req.params.id),
        String(req.body?.reason || '总后台强制下线'),
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/tenants/:id/commands', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const commandType = String(req.body?.commandType || '').toUpperCase() as RemoteCommandType;
      const validTypes: RemoteCommandType[] = [
        'START', 'PAUSE', 'STOP', 'DISABLE', 'KICK', 'RESET_TOKEN', 'CLEAR_CREDENTIALS',
      ];
      if (!validTypes.includes(commandType)) {
        throw new SaasApiError('ERR_BAD_REQUEST', '不支持的远程指令类型');
      }
      const command = saasDb.issueRemoteCommand({
        tenantId: Number(req.params.id),
        commandType,
        payload: req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {},
        ttlSeconds: req.body?.ttlSeconds ? Number(req.body.ttlSeconds) : 600,
        issuedBy: admin.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      res.json({ ok: true, command, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/tenants/:id/usage', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const items = saasDb.listUsageRecords({
        tenantId: Number(req.params.id),
        month: String(req.query.month || '').trim() || undefined,
        limit: Number(req.query.limit || 90),
      });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/usage', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const items = saasDb.listUsageRecords({
        tenantId: req.query.tenantId ? Number(req.query.tenantId) : undefined,
        month: String(req.query.month || '').trim() || undefined,
        limit: Number(req.query.limit || 120),
      });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/commands', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const items = saasDb.listRemoteCommands({
        tenantId: req.query.tenantId ? Number(req.query.tenantId) : undefined,
        limit: Number(req.query.limit || 80),
      });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/plans', requireSuperAdmin, (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, items: saasDb.listPlans(false), serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/plans', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const plan = saasDb.createPlan(req.body || {}, admin.id, meta.ipAddress, meta.userAgent);
      res.status(201).json({ ok: true, plan, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.put('/admin/plans/:id', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const plan = saasDb.updatePlan(
        Number(req.params.id),
        req.body || {},
        admin.id,
        meta.ipAddress,
        meta.userAgent
      );
      res.json({ ok: true, plan, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/orders', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const items = saasDb.listOrders({
        tenantId: req.query.tenantId ? Number(req.query.tenantId) : undefined,
        status: String(req.query.status || '').trim() || undefined,
        limit: Number(req.query.limit || 100),
      });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/orders', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const order = saasDb.createOrder(
        {
          tenantId: Number(req.body?.tenantId),
          planId: Number(req.body?.planId),
          amount: req.body?.amount !== undefined ? Number(req.body.amount) : undefined,
          paymentMethod: req.body?.paymentMethod as PaymentMethod | undefined,
          paymentStatus: req.body?.paymentStatus as PaymentStatus | undefined,
          proofRef: String(req.body?.proofRef || ''),
          durationMonths: req.body?.durationMonths ? Number(req.body.durationMonths) : undefined,
          remark: String(req.body?.remark || ''),
        },
        'admin',
        admin.id
      );
      res.status(201).json({ ok: true, order, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.put('/admin/orders/:id', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const order = saasDb.updateOrderStatus(
        Number(req.params.id),
        String(req.body?.paymentStatus || 'paid') as PaymentStatus,
        admin.id,
        req.body?.remark !== undefined ? String(req.body.remark) : undefined
      );
      res.json({ ok: true, order, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/audit-logs', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const items = saasDb.listAuditLogs({
        tenantId: req.query.tenantId ? Number(req.query.tenantId) : undefined,
        action: String(req.query.action || '').trim() || undefined,
        limit: Number(req.query.limit || 120),
      });
      res.json({ ok: true, items, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/admin/policy', requireSuperAdmin, (_req: Request, res: Response) => {
    res.json({ ok: true, policy: saasDb.getGlobalPolicy(), serverTimeMs: Date.now() });
  });

  router.put('/admin/policy', requireSuperAdmin, (req: Request, res: Response) => {
    try {
      const admin = (req as AdminReq).adminUser!;
      const meta = getClientMeta(req);
      const policy = saasDb.updateGlobalPolicy(req.body || {}, admin.id, meta.ipAddress, meta.userAgent);
      res.json({ ok: true, policy, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/admin/sweep-expiry', requireSuperAdmin, (_req: Request, res: Response) => {
    const result = saasDb.runExpiryAndReminderSweep();
    res.json({ ok: true, ...result, serverTimeMs: Date.now() });
  });

  // ==================== 二、子后台接口 (/api/tenant/* + 兼容别名) ====================

  // 轻量内存登录失败限流（单 IP + 账号 5 分钟内最多连续失败 15 次，登录成功即清零）
  const TENANT_LOGIN_WINDOW_MS = 5 * 60 * 1000;
  const TENANT_LOGIN_MAX_FAILS = 15;
  const tenantLoginFailBuckets = new Map<string, number[]>();

  const checkTenantLoginLimit = (key: string): boolean => {
    const now = Date.now();
    const list = (tenantLoginFailBuckets.get(key) || []).filter((ts) => now - ts < TENANT_LOGIN_WINDOW_MS);
    if (list.length === 0) {
      tenantLoginFailBuckets.delete(key);
      return false;
    }
    tenantLoginFailBuckets.set(key, list);
    return list.length >= TENANT_LOGIN_MAX_FAILS;
  };

  const recordTenantLoginFail = (key: string): void => {
    const now = Date.now();
    const list = (tenantLoginFailBuckets.get(key) || []).filter((ts) => now - ts < TENANT_LOGIN_WINDOW_MS);
    list.push(now);
    tenantLoginFailBuckets.set(key, list);
    if (tenantLoginFailBuckets.size > 2000) {
      const oldestKey = tenantLoginFailBuckets.keys().next().value;
      if (oldestKey) tenantLoginFailBuckets.delete(oldestKey);
    }
  };

  const handleTenantLogin = (req: Request, res: Response) => {
    try {
      const meta = getClientMeta(req);
      const username = String(req.body?.username || '');
      const limitKey = `${meta.ipAddress || 'unknown'}|${username.trim().toLowerCase()}`;
      if (checkTenantLoginLimit(limitKey)) {
        res.status(429).json({
          ok: false,
          code: 'ERR_RATE_LIMITED',
          error: '登录失败次数过多，请 5 分钟后再试',
          serverTimeMs: Date.now(),
        });
        return;
      }
      try {
        const result = saasDb.tenantLogin({
          username,
          password: String(req.body?.password || ''),
          deviceId: String(req.body?.deviceId || 'web'),
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
        tenantLoginFailBuckets.delete(limitKey);
        res.json({
          ok: true,
          ...result,
          tenant: enrichTenantProfile(result.tenant),
          serverTimeMs: Date.now(),
        });
      } catch (err) {
        if (err instanceof SaasApiError && err.code === 'ERR_INVALID_CREDENTIALS') {
          recordTenantLoginFail(limitKey);
        }
        sendError(res, err);
      }
    } catch (err) {
      sendError(res, err);
    }
  };

  router.post('/tenant/auth/login', handleTenantLogin);

  router.post('/tenant/auth/logout', (req: Request, res: Response) => {
    saasDb.tenantLogout(extractAuthToken(req));
    res.json({ ok: true, serverTimeMs: Date.now() });
  });

  const handleTenantProfile = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    res.json({ ok: true, tenant: enrichTenantProfile(t), serverTimeMs: Date.now() });
  };
  router.get('/tenant/auth/profile', requireTenantAuth, handleTenantProfile);
  router.get('/auth/profile', requireTenantAuth, handleTenantProfile);

  router.patch('/tenant/auth/profile', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const rawName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    if (!rawName || rawName.length > 32) {
      res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '昵称长度需在 1 ~ 32 个字符之间' });
      return;
    }
    const profiles = readTenantProfiles();
    const prev = profiles[String(t.id)] || {};
    profiles[String(t.id)] = { ...prev, displayName: rawName, updatedAt: Date.now() };
    writeTenantProfiles(profiles);
    res.json({ ok: true, tenant: enrichTenantProfile(t), serverTimeMs: Date.now() });
  });

  router.post('/tenant/auth/avatar', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const rawFilename = String(req.body?.filename || '').trim();
      const dataUrl = String(req.body?.dataUrl || '').trim();
      if (!rawFilename || /[\/\\]|\.\.|\0/.test(rawFilename) || rawFilename.length > 180) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '文件名不合法，请重新选择图片' });
        return;
      }
      if (!rawFilename.toLowerCase().match(/\.(png|jpe?g|webp|gif)$/)) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '仅支持 PNG、JPG、WEBP 或 GIF 图片' });
        return;
      }
      const dataMatch = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!dataMatch) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '图片数据格式无效，请重新选择' });
        return;
      }
      const mimeInfo = ALLOWED_AVATAR_TYPES[dataMatch[1].toLowerCase()];
      if (!mimeInfo) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '不支持的图片格式' });
        return;
      }
      const imageBuffer = Buffer.from(dataMatch[2], 'base64');
      if (imageBuffer.length === 0 || imageBuffer.length > MAX_AVATAR_BYTES) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '头像大小必须在 1B ~ 2MB 之间' });
        return;
      }
      if (!matchesImageMagicBytes(imageBuffer, mimeInfo.ext)) {
        res.status(400).json({ ok: false, code: 'ERR_BAD_REQUEST', error: '图片内容校验未通过，请选择真实图片文件' });
        return;
      }

      fs.mkdirSync(avatarsDir, { recursive: true });
      const safeFilename = `tenant_${t.id}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${mimeInfo.ext}`;
      fs.writeFileSync(path.join(avatarsDir, safeFilename), imageBuffer);

      const profiles = readTenantProfiles();
      const prev = profiles[String(t.id)] || {};
      const prevUrl = prev.avatarUrl || '';
      const prevName = prevUrl.startsWith('/api/tenant/avatars/') ? path.basename(prevUrl) : '';
      if (prevName && TENANT_AVATAR_FILE_REGEX.test(prevName) && prevName !== safeFilename) {
        try {
          const prevPath = path.join(avatarsDir, prevName);
          if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath);
        } catch {
          // ignore cleanup failure
        }
      }

      const avatarUrl = `/api/tenant/avatars/${safeFilename}`;
      profiles[String(t.id)] = { ...prev, avatarUrl, updatedAt: Date.now() };
      writeTenantProfiles(profiles);
      res.json({ ok: true, avatarUrl, tenant: enrichTenantProfile(t), serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/tenant/avatars/:filename', (req: Request, res: Response) => {
    const safeName = path.basename(String(req.params.filename || ''));
    if (!TENANT_AVATAR_FILE_REGEX.test(safeName)) {
      res.status(400).send('Invalid avatar filename');
      return;
    }
    const fullPath = path.join(avatarsDir, safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).send('Avatar not found');
      return;
    }
    const ext = path.extname(safeName).toLowerCase();
    const contentType =
      ext === '.png' ? 'image/png' : ext === '.jpg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/gif';
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(fullPath);
  });

  router.post('/tenant/auth/change-password', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      saasDb.changeTenantPassword(t.id, String(req.body?.oldPassword || ''), String(req.body?.newPassword || ''));
      res.json({ ok: true, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 子后台严禁访问授权订阅、套餐、续费、订单、卡密、设备管理与平台配置接口（统一返回 403）
  router.all('/tenant/subscription/status', forbidSubAdminPlatformAccess);
  router.all('/subscription/status', forbidSubAdminPlatformAccess);
  router.all('/tenant/subscription/usage', forbidSubAdminPlatformAccess);
  router.all('/subscription/usage', forbidSubAdminPlatformAccess);
  router.all('/tenant/plans', forbidSubAdminPlatformAccess);
  router.all('/tenant/plans/:id', forbidSubAdminPlatformAccess);
  router.all('/tenant/orders', forbidSubAdminPlatformAccess);
  router.all('/tenant/orders/:id', forbidSubAdminPlatformAccess);
  router.all('/tenant/card-keys', forbidSubAdminPlatformAccess);
  router.all('/tenant/tenants', forbidSubAdminPlatformAccess);
  router.all('/tenant/config', forbidSubAdminPlatformAccess);
  router.all('/tenant/settings', forbidSubAdminPlatformAccess);
  router.all('/tenant/devices', forbidSubAdminPlatformAccess);
  router.all('/tenant/devices/:deviceId/revoke', forbidSubAdminPlatformAccess);

  const handleTaskAuth = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const auth = saasDb.evaluateTaskAuthorization(t.id, String(req.query.deviceId || ''));
    res.json({ ok: auth.allowed, ...auth });
  };
  router.get('/tenant/tasks/authorization', requireTenantAuth, handleTaskAuth);
  router.get('/tasks/authorization', requireTenantAuth, handleTaskAuth);

  router.get('/tenant/tasks', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    res.json({ ok: true, items: saasDb.listTenantTasks(t.id), serverTimeMs: Date.now() });
  });

  router.post('/tenant/tasks', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const task = saasDb.createOrToggleTenantTask(t.id, {
        taskName: String(req.body?.taskName || ''),
        targetRegion: String(req.body?.targetRegion || ''),
        minTodayDiamonds: Number(req.body?.minTodayDiamonds || 0),
        batchSize: Number(req.body?.batchSize || 30),
      });
      res.status(201).json({ ok: true, task, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.patch('/tenant/tasks/:id/status', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const status = String(req.body?.status || 'paused') as 'running' | 'paused' | 'stopped';
      const task = saasDb.updateTenantTaskStatus(t.id, Number(req.params.id), status);
      res.json({ ok: true, task, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  const handleTaskHeartbeat = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const auth = saasDb.evaluateTaskAuthorization(t.id, String(req.body?.deviceId || ''));
    const commands = saasDb.listRemoteCommands({ tenantId: t.id, onlyPending: true, limit: 10 });
    res.json({ ok: auth.allowed, authorization: auth, commands, serverTimeMs: Date.now() });
  };
  router.post('/tenant/tasks/heartbeat', requireTenantAuth, handleTaskHeartbeat);
  router.post('/tasks/heartbeat', requireTenantAuth, handleTaskHeartbeat);

  const handleTaskCommands = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const commands = saasDb.listRemoteCommands({ tenantId: t.id, onlyPending: true, limit: 20 });
    res.json({ ok: true, commands, serverTimeMs: Date.now() });
  };
  router.get('/tenant/tasks/commands', requireTenantAuth, handleTaskCommands);
  router.get('/tasks/commands', requireTenantAuth, handleTaskCommands);

  const handleTaskReport = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const usage = saasDb.reportUsage({
      tenantId: t.id,
      collectedDelta: Number(req.body?.collectedDelta || 0),
      processedDelta: Number(req.body?.processedDelta || 0),
      assignedDelta: Number(req.body?.assignedDelta || 0),
      failedDelta: Number(req.body?.failedDelta || 0),
      durationSecondsDelta: Number(req.body?.durationSecondsDelta || 0),
    });
    res.json({ ok: true, usage, serverTimeMs: Date.now() });
  };
  router.post('/tenant/tasks/report', requireTenantAuth, handleTaskReport);
  router.post('/tasks/report', requireTenantAuth, handleTaskReport);

  router.get('/tenant/streamers', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const items = saasDb.getTenantStreamers(t.id, Number(req.query.limit || 100));
    res.json({ ok: true, items, serverTimeMs: Date.now() });
  });

  const handleNotifications = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const items = saasDb.listNotifications(t.id, Number(req.query.limit || 50));
    res.json({ ok: true, items, serverTimeMs: Date.now() });
  };
  router.get('/tenant/notifications', requireTenantAuth, handleNotifications);
  router.get('/notifications', requireTenantAuth, handleNotifications);

  const handleNotificationRead = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    saasDb.markNotificationRead(t.id, Number(req.params.id));
    res.json({ ok: true, serverTimeMs: Date.now() });
  };
  router.post('/tenant/notifications/:id/read', requireTenantAuth, handleNotificationRead);
  router.post('/notifications/:id/read', requireTenantAuth, handleNotificationRead);

  // ==================== 二B、子后台租户隔离业务接口（采集/筛选/分配/员工/日志） ====================
  // 所有接口强制通过 requireTenantAuth 获取 t.id，绝不采信前端传入的任何 tenantId

  const buildTenantOperator = (t: SaasTenantSummary): AuthUser => ({
    id: 0,
    username: `tenant:${t.username}`,
    displayName: (t.displayName || t.tenantName || t.username).trim(),
    role: 'admin',
    isActive: t.status === 'ACTIVE',
  });

  router.get('/tenant/dispatch/overview', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    res.json({
      overview: dispatchDb.getOverviewSummary(t.id),
      performance: dispatchDb.getPerformanceLeaderboard(t.id),
      employees: dispatchDb.listEmployeesWithStats(t.id),
    });
  });

  router.get('/tenant/dispatch/employees', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    res.json({
      employees: dispatchDb.listEmployeesWithStats(t.id),
    });
  });

  router.post('/tenant/dispatch/employees', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const username = String(req.body?.username || '');
      const displayName = String(req.body?.displayName || '');
      const password = String(req.body?.password || '');
      const employee = dispatchDb.createEmployee({
        username,
        displayName,
        password,
        tenantId: t.id,
      });
      res.json({
        employee,
        employees: dispatchDb.listEmployeesWithStats(t.id),
        overview: dispatchDb.getOverviewSummary(t.id),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '新增员工失败',
      });
    }
  });

  router.patch(
    '/tenant/dispatch/employees/:id/status',
    requireTenantAuth,
    (req: Request, res: Response) => {
      try {
        const t = (req as TenantReq).tenant!;
        const employeeId = Number(req.params.id);
        const isActive = Boolean(req.body?.isActive);
        dispatchDb.setEmployeeActive(employeeId, isActive, t.id);
        res.json({
          employees: dispatchDb.listEmployeesWithStats(t.id),
          overview: dispatchDb.getOverviewSummary(t.id),
          performance: dispatchDb.getPerformanceLeaderboard(t.id),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '更新员工状态失败',
        });
      }
    }
  );

  router.post(
    '/tenant/dispatch/employees/:id/reset-password',
    requireTenantAuth,
    (req: Request, res: Response) => {
      try {
        const t = (req as TenantReq).tenant!;
        const employeeId = Number(req.params.id);
        const newPassword = String(req.body?.newPassword || '');
        dispatchDb.resetEmployeePassword(employeeId, newPassword, t.id);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '重置密码失败',
        });
      }
    }
  );

  router.get('/tenant/dispatch/streamers', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const rawBucket = String(req.query.bucket || 'public_pool');
    const bucket: 'public_pool' | 'assigned_all' | 'all' =
      rawBucket === 'assigned_all'
        ? 'assigned_all'
        : rawBucket === 'all'
        ? 'all'
        : 'public_pool';

    const result = dispatchDb.queryAdminStreamers({
      bucket,
      status: String(req.query.status || '').trim() || undefined,
      qualification: String(req.query.qualification || '').trim() || undefined,
      region: String(req.query.region || '').trim() || undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      search: String(req.query.search || '').trim() || undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 50,
      tenantId: t.id,
    });
    res.json(result);
  });

  // 子后台同步接口严格隔离：绝不读取总后台全局采集池，仅返回本租户概况
  router.post(
    '/tenant/dispatch/sync-from-collector',
    requireTenantAuth,
    (req: Request, res: Response) => {
      const t = (req as TenantReq).tenant!;
      res.json({
        syncedCount: 0,
        overview: dispatchDb.getOverviewSummary(t.id),
      });
    }
  );

  const handleTenantManualAdd = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const rawHandles = Array.isArray(req.body?.handles) ? (req.body.handles as string[]) : [];
    const region = String(req.body?.region || 'AUTO').trim();
    const cleaned = Array.from(
      new Set(
        rawHandles
          .map((h) =>
            String(h || '')
              .trim()
              .replace(/^https?:\/\/(www\.)?tiktok\.com\/@?/i, '')
              .replace(/\/.*$/, '')
              .replace(/^@/, '')
          )
          .filter(Boolean)
      )
    ).slice(0, 200);

    if (cleaned.length === 0) {
      res.status(400).json({ error: '请输入至少一个有效的主播用户名' });
      return;
    }

    const qualification =
      req.body?.inviteQualification === 'advanced_invitable'
        ? 'advanced_invitable'
        : 'invitable';

    let added = 0;
    for (const uid of cleaned) {
      const inserted = dispatchDb.ingestQualifiedStreamer({
        displayId: uid,
        nickname: uid,
        region,
        country: region.replace('+', ''),
        followers: 0,
        coins: 0,
        sessions30d: null,
        hours30d: null,
        inviteQualification: qualification,
        statusNote:
          qualification === 'advanced_invitable'
            ? '子后台手动录入【进阶邀请】主播至本账号公共池'
            : '子后台手动录入【可邀请】主播至本账号公共池',
        tenantId: t.id,
      });
      if (inserted) added += 1;
    }

    res.json({
      addedCount: added,
      totalSubmitted: cleaned.length,
      overview: dispatchDb.getOverviewSummary(t.id),
    });
  };
  router.post('/tenant/dispatch/manual-add-pool', requireTenantAuth, handleTenantManualAdd);
  router.post('/tenant/collector/manual-import', requireTenantAuth, handleTenantManualAdd);

  router.post('/tenant/dispatch/assign/manual', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const operator = buildTenantOperator(t);
      const assignmentIds = Array.isArray(req.body?.assignmentIds)
        ? (req.body.assignmentIds as number[]).map(Number)
        : [];
      const targetEmployeeId = Number(req.body?.targetEmployeeId);
      const result = dispatchDb.manualAssignStreamers({
        assignmentIds,
        targetEmployeeId,
        operator,
        tenantId: t.id,
      });
      res.json({
        ...result,
        overview: dispatchDb.getOverviewSummary(t.id),
        performance: dispatchDb.getPerformanceLeaderboard(t.id),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '手动分配失败',
      });
    }
  });

  router.post(
    '/tenant/dispatch/assign/round-robin',
    requireTenantAuth,
    (req: Request, res: Response) => {
      try {
        const t = (req as TenantReq).tenant!;
        const operator = buildTenantOperator(t);
        const singleBatchCount = Number(req.body?.singleBatchCount || 0);
        const employeeIds = Array.isArray(req.body?.employeeIds)
          ? (req.body.employeeIds as number[]).map(Number)
          : undefined;
        const result = dispatchDb.autoRoundRobinAssign({
          singleBatchCount,
          employeeIds,
          operator,
          tenantId: t.id,
        });
        res.json({
          ...result,
          overview: dispatchDb.getOverviewSummary(t.id),
          performance: dispatchDb.getPerformanceLeaderboard(t.id),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '自动轮询分配失败',
        });
      }
    }
  );

  router.post('/tenant/dispatch/recycle', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const operator = buildTenantOperator(t);
      const assignmentIds = Array.isArray(req.body?.assignmentIds)
        ? (req.body.assignmentIds as number[]).map(Number)
        : [];
      const result = dispatchDb.recycleStreamersToPublicPool({
        assignmentIds,
        operator,
        tenantId: t.id,
      });
      res.json({
        ...result,
        overview: dispatchDb.getOverviewSummary(t.id),
        performance: dispatchDb.getPerformanceLeaderboard(t.id),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '回收主播失败',
      });
    }
  });

  router.get('/tenant/dispatch/logs', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const result = dispatchDb.listDispatchLogs({
      actionType: String(req.query.actionType || '').trim() || undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      search: String(req.query.search || '').trim() || undefined,
      limit: req.query.limit ? Number(req.query.limit) : 150,
      tenantId: t.id,
    });
    res.json(result);
  });

  router.get('/tenant/dispatch/staff-logs', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const items = dispatchDb.listEmployeeOperationLogs({
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 120,
      tenantId: t.id,
    });
    res.json({ items });
  });

  router.put(
    '/tenant/dispatch/script-template',
    requireTenantAuth,
    (req: Request, res: Response) => {
      const t = (req as TenantReq).tenant!;
      const template = dispatchDb.updateInviteScriptTemplate(String(req.body?.template || ''), t.id);
      res.json({ inviteScriptTemplate: template });
    }
  );

  router.get('/tenant/collector/summary', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const ov = dispatchDb.getOverviewSummary(t.id);
    res.json({
      ok: true,
      totalStreamersCount: Number(ov.totalPoolStreamers || 0),
      dispatchPoolCount: Number(ov.publicPoolAvailableCount || 0),
      standardInvitableCount: Number(ov.standardInvitablePoolCount ?? ov.publicPoolAvailableCount ?? 0),
      advancedInvitableCount: Number(ov.advancedInvitablePoolCount || 0),
      pendingVerifyCount: 0,
      rawTotalHint: Number(ov.totalPoolStreamers || 0),
      serverTimeMs: Date.now(),
    });
  });

  router.get('/tenant/collector/streamers', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize || 50)));
    const search = String(req.query.search || '').trim();
    const region = String(req.query.region || '').trim();
    const qualification = String(req.query.verifyStatus || '').trim();
    const resData = dispatchDb.queryAdminStreamers({
      bucket: 'all',
      region: region || undefined,
      qualification: qualification || undefined,
      search: search || undefined,
      page,
      pageSize,
      tenantId: t.id,
    });

    const mapped = resData.items.map((row) => ({
      id: String(row.id),
      displayId: row.streamerUid,
      nickname: row.nickname || row.streamerUid,
      region: row.region || 'AUTO',
      country: row.country || row.region || 'AUTO',
      followers: Number(row.followers || 0),
      viewers: 0,
      coins: Number(row.coins || 0),
      todayDiamonds: Number(row.coins || 0),
      todayEarnings: 0,
      todayRevenue: 0,
      sessions30d: row.sessions30d ?? null,
      hours30d: row.hours30d ?? null,
      last30dText:
        row.sessions30d !== null && row.hours30d !== null
          ? `${row.sessions30d}场 / ${row.hours30d}h`
          : '-',
      source: '租户主播库',
      streamType: 'LIVE',
      verifyStatus: (row.inviteQualification === 'advanced_invitable'
        ? 'advanced_invitable'
        : 'invitable') as 'invitable' | 'advanced_invitable',
      verifyNote: row.verifyNote || '',
      updatedAtText: row.enteredPoolAtText || '',
      updatedAtMs: row.enteredPoolAtMs || Date.now(),
      profileUrl: `https://www.tiktok.com/@${row.streamerUid}`,
    }));

    const regions = Array.from(
      new Set(resData.items.map((i) => i.region).filter(Boolean))
    );
    res.json({
      items: mapped,
      total: resData.total,
      page: resData.page,
      pageSize: resData.pageSize,
      totalPages: resData.totalPages,
      facets: {
        regions,
        countries: regions,
        sources: ['租户主播库'],
        streamTypes: ['LIVE'],
        verifyStatuses: ['invitable', 'advanced_invitable'],
      },
    });
  });

  // ==================== 三、采集程序 Agent 接口 (/api/agent/*) ====================

  router.post('/agent/register', requireAgentAuth, (req: Request, res: Response) => {
    try {
      const tenantId = (req as AgentReq).agentTenantId!;
      const auth = saasDb.evaluateTaskAuthorization(tenantId);
      if (!auth.allowed && auth.code !== 'ERR_OUTSIDE_ALLOWED_HOURS' && auth.code !== 'ERR_REMOTE_PAUSED') {
        throw new SaasApiError(auth.code, auth.message, 403);
      }
      const device = saasDb.registerOrCheckDevice({
        tenantId,
        deviceId: String(req.body?.deviceId || ''),
        deviceName: String(req.body?.deviceName || ''),
        os: String(req.body?.os || ''),
        appVersion: String(req.body?.appVersion || ''),
      });
      res.json({ ok: true, device, authorization: auth, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/agent/heartbeat', requireAgentAuth, (req: Request, res: Response) => {
    try {
      const tenantId = (req as AgentReq).agentTenantId!;
      const deviceId = String(req.body?.deviceId || (req as AgentReq).deviceId || '').trim();
      if (deviceId) {
        saasDb.recordDeviceHeartbeat({
          tenantId,
          deviceId,
          appVersion: String(req.body?.appVersion || ''),
          currentTask: String(req.body?.currentTask || ''),
          status: String(req.body?.status || 'idle'),
          lastError: String(req.body?.lastError || ''),
        });
      }
      if (req.body?.collectedDelta || req.body?.failedDelta) {
        saasDb.reportUsage({
          tenantId,
          collectedDelta: Number(req.body?.collectedDelta || 0),
          failedDelta: Number(req.body?.failedDelta || 0),
          durationSecondsDelta: Number(req.body?.durationSecondsDelta || 0),
        });
      }
      const authorization = saasDb.evaluateTaskAuthorization(tenantId, deviceId);
      const commands = saasDb.listRemoteCommands({ tenantId, onlyPending: true, limit: 10 });
      res.json({
        ok: authorization.allowed,
        code: authorization.code,
        authorization,
        commands,
        serverTimeMs: Date.now(),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/agent/policy', requireAgentAuth, (req: Request, res: Response) => {
    const tenantId = (req as AgentReq).agentTenantId!;
    const deviceId = (req as AgentReq).deviceId || '';
    const authorization = saasDb.evaluateTaskAuthorization(tenantId, deviceId);
    res.json({ ok: authorization.allowed, authorization, policy: authorization.policy, serverTimeMs: Date.now() });
  });

  router.get('/agent/commands', requireAgentAuth, (req: Request, res: Response) => {
    const tenantId = (req as AgentReq).agentTenantId!;
    const commands = saasDb.listRemoteCommands({ tenantId, onlyPending: true, limit: 20 });
    res.json({ ok: true, commands, serverTimeMs: Date.now() });
  });

  router.post('/agent/command-result', requireAgentAuth, (req: Request, res: Response) => {
    const tenantId = (req as AgentReq).agentTenantId!;
    saasDb.reportCommandResult(
      tenantId,
      Number(req.body?.commandId || 0),
      Boolean(req.body?.ok),
      String(req.body?.result || '')
    );
    res.json({ ok: true, serverTimeMs: Date.now() });
  });

  router.post('/agent/usage-report', requireAgentAuth, (req: Request, res: Response) => {
    try {
      const tenantId = (req as AgentReq).agentTenantId!;
      const auth = saasDb.evaluateTaskAuthorization(tenantId);
      if (!auth.allowed && auth.code !== 'ERR_DAILY_LIMIT_EXCEEDED' && auth.code !== 'ERR_MONTHLY_LIMIT_EXCEEDED') {
        throw new SaasApiError(auth.code, auth.message, 403);
      }
      const usage = saasDb.reportUsage({
        tenantId,
        collectedDelta: Number(req.body?.collectedDelta || 0),
        processedDelta: Number(req.body?.processedDelta || 0),
        assignedDelta: Number(req.body?.assignedDelta || 0),
        failedDelta: Number(req.body?.failedDelta || 0),
        durationSecondsDelta: Number(req.body?.durationSecondsDelta || 0),
      });
      res.json({ ok: true, usage, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
