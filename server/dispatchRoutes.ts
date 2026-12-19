import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import type { DispatchDatabaseService } from './dispatchDb.ts';
import type { StreamerRecord } from '../src/types.ts';
import type {
  AuthUser,
  DispatchStatusCode,
  StaffOperationType,
  UserRole,
} from '../src/dispatchTypes.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

export function extractAuthToken(req: Request): string {
  const header = String(req.headers.authorization || '').trim();
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return '';
}

export function isMobileUserAgent(req: Request): boolean {
  const ua = String(req.headers['user-agent'] || '').trim();
  if (!ua) return true;
  return true;
}

export function createRequireRoleMiddleware(
  dispatchDb: DispatchDatabaseService,
  requiredRole: UserRole
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const token = extractAuthToken(req);
    if (!token) {
      res.status(401).json({ error: '登录状态已失效，请重新登录' });
      return;
    }
    const user = dispatchDb.validateToken(token);
    if (!user) {
      res.status(401).json({ error: '登录凭证无效或账号已被禁用，请重新登录' });
      return;
    }
    if (user.role !== requiredRole) {
      res.status(403).json({
        error:
          requiredRole === 'admin'
            ? '权限不足：员工账号禁止访问总管理后台接口'
            : '请使用员工账号访问员工端接口',
      });
      return;
    }
    (req as AuthenticatedRequest).authUser = user;
    (req as AuthenticatedRequest).authToken = token;
    next();
  };
}

export function createDispatchRouter(options: {
  dispatchDb: DispatchDatabaseService;
  getCollectorStreamers: () => StreamerRecord[];
  getCollectorRegion?: () => string;
}): Router {
  const { dispatchDb, getCollectorStreamers, getCollectorRegion } = options;
  const router = express.Router();

  const requireAdmin = createRequireRoleMiddleware(dispatchDb, 'admin');
  const requireStaff = createRequireRoleMiddleware(dispatchDb, 'staff');

  // ==================== 公共登录鉴权接口 (/api/auth/*) ====================

  router.get('/auth/setup-hint', (_req: Request, res: Response) => {
    res.json({
      defaultAdminPasswordActive: dispatchDb.isDefaultAdminPasswordActive(),
    });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '');
      const password = String(req.body?.password || '');
      const expectedRole = req.body?.expectedRole as UserRole | undefined;

      const result = dispatchDb.login(username, password, expectedRole);
      res.json(result);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : '登录失败',
      });
    }
  });

  router.get('/auth/me', (req: Request, res: Response) => {
    const token = extractAuthToken(req);
    const user = dispatchDb.validateToken(token);
    if (!user) {
      res.status(401).json({ error: '未登录或会话已过期' });
      return;
    }
    res.json({ user });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const token = extractAuthToken(req);
    dispatchDb.logout(token);
    res.json({ ok: true });
  });

  router.post('/auth/change-password', (req: Request, res: Response) => {
    const token = extractAuthToken(req);
    const user = dispatchDb.validateToken(token);
    if (!user) {
      res.status(401).json({ error: '请先登录' });
      return;
    }
    try {
      const oldPassword = String(req.body?.oldPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      dispatchDb.changeOwnPassword(user.id, oldPassword, newPassword);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '修改密码失败',
      });
    }
  });

  // ==================== 总管理员后台接口 (/api/admin/dispatch/*) ====================

  router.get('/admin/dispatch/overview', requireAdmin, (_req: Request, res: Response) => {
    res.json({
      overview: dispatchDb.getOverviewSummary(),
      performance: dispatchDb.getPerformanceLeaderboard(),
      employees: dispatchDb.listEmployeesWithStats(),
    });
  });

  router.get('/admin/dispatch/employees', requireAdmin, (_req: Request, res: Response) => {
    res.json({
      employees: dispatchDb.listEmployeesWithStats(),
    });
  });

  router.post('/admin/dispatch/employees', requireAdmin, (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '');
      const displayName = String(req.body?.displayName || '');
      const password = String(req.body?.password || '');
      const employee = dispatchDb.createEmployee({ username, displayName, password });
      res.json({
        employee,
        employees: dispatchDb.listEmployeesWithStats(),
        overview: dispatchDb.getOverviewSummary(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '新增员工失败',
      });
    }
  });

  router.patch(
    '/admin/dispatch/employees/:id/status',
    requireAdmin,
    (req: Request, res: Response) => {
      try {
        const employeeId = Number(req.params.id);
        const isActive = Boolean(req.body?.isActive);
        dispatchDb.setEmployeeActive(employeeId, isActive);
        res.json({
          employees: dispatchDb.listEmployeesWithStats(),
          overview: dispatchDb.getOverviewSummary(),
          performance: dispatchDb.getPerformanceLeaderboard(),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '更新员工状态失败',
        });
      }
    }
  );

  router.post(
    '/admin/dispatch/employees/:id/reset-password',
    requireAdmin,
    (req: Request, res: Response) => {
      try {
        const employeeId = Number(req.params.id);
        const newPassword = String(req.body?.newPassword || '');
        dispatchDb.resetEmployeePassword(employeeId, newPassword);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '重置密码失败',
        });
      }
    }
  );

  router.get('/admin/dispatch/streamers', requireAdmin, (req: Request, res: Response) => {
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
    });

    res.json(result);
  });

  router.post(
    '/admin/dispatch/sync-from-collector',
    requireAdmin,
    (_req: Request, res: Response) => {
      const result = dispatchDb.syncBatchFromCollectorStore(getCollectorStreamers());
      res.json({
        ...result,
        overview: dispatchDb.getOverviewSummary(),
      });
    }
  );

  router.post('/admin/dispatch/manual-add-pool', requireAdmin, (req: Request, res: Response) => {
    const rawHandles = Array.isArray(req.body?.handles) ? (req.body.handles as string[]) : [];
    const region = String(req.body?.region || getCollectorRegion?.() || 'AUTO').trim();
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
      res.status(400).json({ error: '请输入至少一个有效的可邀请主播用户名' });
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
            ? '管理员手动录入【进阶邀请】主播至公共池'
            : '管理员手动录入【可邀请】主播至公共池',
      });
      if (inserted) added += 1;
    }

    res.json({
      addedCount: added,
      totalSubmitted: cleaned.length,
      overview: dispatchDb.getOverviewSummary(),
    });
  });

  router.post('/admin/dispatch/assign/manual', requireAdmin, (req: Request, res: Response) => {
    try {
      const operator = (req as AuthenticatedRequest).authUser!;
      const assignmentIds = Array.isArray(req.body?.assignmentIds)
        ? (req.body.assignmentIds as number[]).map(Number)
        : [];
      const targetEmployeeId = Number(req.body?.targetEmployeeId);
      const result = dispatchDb.manualAssignStreamers({
        assignmentIds,
        targetEmployeeId,
        operator,
      });
      res.json({
        ...result,
        overview: dispatchDb.getOverviewSummary(),
        performance: dispatchDb.getPerformanceLeaderboard(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '手动分配失败',
      });
    }
  });

  router.post(
    '/admin/dispatch/assign/round-robin',
    requireAdmin,
    (req: Request, res: Response) => {
      try {
        const operator = (req as AuthenticatedRequest).authUser!;
        const singleBatchCount = Number(req.body?.singleBatchCount || 0);
        const employeeIds = Array.isArray(req.body?.employeeIds)
          ? (req.body.employeeIds as number[]).map(Number)
          : undefined;
        const result = dispatchDb.autoRoundRobinAssign({
          singleBatchCount,
          employeeIds,
          operator,
        });
        res.json({
          ...result,
          overview: dispatchDb.getOverviewSummary(),
          performance: dispatchDb.getPerformanceLeaderboard(),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '自动轮询分配失败',
        });
      }
    }
  );

  router.post('/admin/dispatch/recycle', requireAdmin, (req: Request, res: Response) => {
    try {
      const operator = (req as AuthenticatedRequest).authUser!;
      const assignmentIds = Array.isArray(req.body?.assignmentIds)
        ? (req.body.assignmentIds as number[]).map(Number)
        : [];
      const result = dispatchDb.recycleStreamersToPublicPool({
        assignmentIds,
        operator,
      });
      res.json({
        ...result,
        overview: dispatchDb.getOverviewSummary(),
        performance: dispatchDb.getPerformanceLeaderboard(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '回收主播失败',
      });
    }
  });

  router.get('/admin/dispatch/logs', requireAdmin, (req: Request, res: Response) => {
    const result = dispatchDb.listDispatchLogs({
      actionType: String(req.query.actionType || '').trim() || undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      search: String(req.query.search || '').trim() || undefined,
      limit: req.query.limit ? Number(req.query.limit) : 150,
    });
    res.json(result);
  });

  router.get('/admin/dispatch/staff-logs', requireAdmin, (req: Request, res: Response) => {
    const items = dispatchDb.listEmployeeOperationLogs({
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 120,
    });
    res.json({ items });
  });

  router.put('/admin/dispatch/script-template', requireAdmin, (req: Request, res: Response) => {
    const template = dispatchDb.updateInviteScriptTemplate(String(req.body?.template || ''));
    res.json({ inviteScriptTemplate: template });
  });

  // ==================== 员工手机网页端接口 (/api/staff/*) ====================

  router.get('/staff/bootstrap', requireStaff, (req: Request, res: Response) => {
    const staffUser = (req as AuthenticatedRequest).authUser!;
    const status = String(req.query.status || 'all');
    const contacted = String(req.query.contacted || 'uncontacted');
    const region = String(req.query.region || 'all');
    const country = String(req.query.country || 'all');
    const search = String(req.query.search || '');
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 30;
    const result = dispatchDb.listStaffOwnStreamers(staffUser.id, {
      status,
      contacted,
      region,
      country,
      search,
      page,
      pageSize,
    });
    res.json({
      user: staffUser,
      summary: dispatchDb.getStaffPersonalSummary(staffUser.id),
      streamers: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      totalPages: result.totalPages,
      facets: result.facets,
    });
  });

  router.get('/staff/streamers', requireStaff, (req: Request, res: Response) => {
    const staffUser = (req as AuthenticatedRequest).authUser!;
    const status = String(req.query.status || 'all');
    const contacted = String(req.query.contacted || 'uncontacted');
    const region = String(req.query.region || 'all');
    const country = String(req.query.country || 'all');
    const search = String(req.query.search || '');
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 30;
    const result = dispatchDb.listStaffOwnStreamers(staffUser.id, {
      status,
      contacted,
      region,
      country,
      search,
      page,
      pageSize,
    });
    res.json({
      summary: dispatchDb.getStaffPersonalSummary(staffUser.id),
      streamers: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      totalPages: result.totalPages,
      facets: result.facets,
    });
  });

  router.patch('/staff/streamers/:id/status', requireStaff, (req: Request, res: Response) => {
    try {
      const staffUser = (req as AuthenticatedRequest).authUser!;
      const assignmentId = Number(req.params.id);
      const newStatus = String(req.body?.status || '') as DispatchStatusCode;
      const staffRemark =
        req.body?.staffRemark !== undefined ? String(req.body.staffRemark) : undefined;

      const updatedItem = dispatchDb.updateStaffStreamerStatus({
        employee: staffUser,
        assignmentId,
        newStatus,
        staffRemark,
      });

      res.json({
        item: updatedItem,
        summary: dispatchDb.getStaffPersonalSummary(staffUser.id),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '更新邀约状态失败',
      });
    }
  });

  router.post('/staff/streamers/:id/contact', requireStaff, (req: Request, res: Response) => {
    try {
      const staffUser = (req as AuthenticatedRequest).authUser!;
      const assignmentId = Number(req.params.id);
      const updatedItem = dispatchDb.markStaffStreamerContacted({
        employee: staffUser,
        assignmentId,
      });

      res.json({
        item: updatedItem,
        summary: dispatchDb.getStaffPersonalSummary(staffUser.id),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '记录建联状态失败',
      });
    }
  });

  router.post('/staff/log-action', requireStaff, (req: Request, res: Response) => {
    const staffUser = (req as AuthenticatedRequest).authUser!;
    const operationType = String(req.body?.operationType || '') as StaffOperationType;
    const streamerUid = String(req.body?.streamerUid || '');
    const detail = String(req.body?.detail || '');

    if (operationType === 'contact_tiktok' || operationType === 'copy_script') {
      dispatchDb.logStaffOperation({
        employee: staffUser,
        streamerUid,
        operationType,
        detail,
      });
    }
    res.json({ ok: true });
  });

  return router;
}
