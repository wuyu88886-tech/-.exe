import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import type { DispatchDatabaseService } from './dispatchDb.ts';
import {
  SaasApiError,
  type SaasDatabaseService,
} from './saasDb.ts';
import { extractAuthToken } from './dispatchRoutes.ts';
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
  res.status(500).json({
    ok: false,
    code: 'ERR_BAD_REQUEST',
    error: err instanceof Error ? err.message : '服务器内部错误',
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

export function createSaasRouter(options: {
  saasDb: SaasDatabaseService;
  dispatchDb: DispatchDatabaseService;
}): Router {
  const { saasDb, dispatchDb } = options;
  const router = express.Router();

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
          planId: Number(req.body?.planId),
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

  const handleTenantLogin = (req: Request, res: Response) => {
    try {
      const meta = getClientMeta(req);
      const result = saasDb.tenantLogin({
        username: String(req.body?.username || ''),
        password: String(req.body?.password || ''),
        deviceId: String(req.body?.deviceId || 'web'),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      res.json({ ok: true, ...result, serverTimeMs: Date.now() });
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
    res.json({ ok: true, tenant: t, serverTimeMs: Date.now() });
  };
  router.get('/tenant/auth/profile', requireTenantAuth, handleTenantProfile);
  router.get('/auth/profile', requireTenantAuth, handleTenantProfile);

  router.post('/tenant/auth/change-password', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      saasDb.changeTenantPassword(t.id, String(req.body?.oldPassword || ''), String(req.body?.newPassword || ''));
      res.json({ ok: true, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  const handleSubStatus = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const auth = saasDb.evaluateTaskAuthorization(t.id);
    const detail = saasDb.getTenantDetail(t.id);
    res.json({
      ok: true,
      tenant: detail.tenant,
      authorization: auth,
      orders: detail.recentOrders,
      serverTimeMs: Date.now(),
    });
  };
  router.get('/tenant/subscription/status', requireTenantAuth, handleSubStatus);
  router.get('/subscription/status', requireTenantAuth, handleSubStatus);

  const handleSubUsage = (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    const items = saasDb.listUsageRecords({ tenantId: t.id, limit: Number(req.query.limit || 60) });
    res.json({ ok: true, items, serverTimeMs: Date.now() });
  };
  router.get('/tenant/subscription/usage', requireTenantAuth, handleSubUsage);
  router.get('/subscription/usage', requireTenantAuth, handleSubUsage);

  router.get('/tenant/plans', requireTenantAuth, (_req: Request, res: Response) => {
    res.json({ ok: true, items: saasDb.listPlans(true), serverTimeMs: Date.now() });
  });

  router.post('/tenant/orders', requireTenantAuth, (req: Request, res: Response) => {
    try {
      const t = (req as TenantReq).tenant!;
      const order = saasDb.createOrder(
        {
          tenantId: t.id,
          planId: Number(req.body?.planId),
          paymentMethod: req.body?.paymentMethod as PaymentMethod | undefined,
          proofRef: String(req.body?.proofRef || ''),
          durationMonths: req.body?.durationMonths ? Number(req.body.durationMonths) : undefined,
          remark: String(req.body?.remark || ''),
        },
        'tenant',
        t.id
      );
      res.status(201).json({ ok: true, order, serverTimeMs: Date.now() });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/tenant/devices', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    res.json({ ok: true, items: saasDb.listTenantDevices(t.id), serverTimeMs: Date.now() });
  });

  router.post('/tenant/devices/:deviceId/revoke', requireTenantAuth, (req: Request, res: Response) => {
    const t = (req as TenantReq).tenant!;
    saasDb.revokeTenantDevice(t.id, String(req.params.deviceId), 'tenant', t.id);
    res.json({ ok: true, items: saasDb.listTenantDevices(t.id), serverTimeMs: Date.now() });
  });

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
