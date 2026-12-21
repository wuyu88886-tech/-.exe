import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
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

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_FILE_REGEX = /^avatar_[0-9]+_[0-9]+_[a-f0-9]{12}\.(png|jpg|webp|gif)$/;

export const ALLOWED_AVATAR_TYPES: Record<string, { ext: 'png' | 'jpg' | 'webp' | 'gif'; mime: string }> = {
  'image/png': { ext: 'png', mime: 'image/png' },
  'image/jpeg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/jpg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/webp': { ext: 'webp', mime: 'image/webp' },
  'image/gif': { ext: 'gif', mime: 'image/gif' },
};

export function matchesImageMagicBytes(buf: Buffer, ext: 'png' | 'jpg' | 'webp' | 'gif'): boolean {
  if (buf.length < 12) return false;
  if (ext === 'png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (ext === 'jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === 'gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (ext === 'webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function createDispatchRouter(options: {
  dispatchDb: DispatchDatabaseService;
  dataDir?: string;
  getCollectorStreamers: () => StreamerRecord[];
  getCollectorRegion?: () => string;
}): Router {
  const { dispatchDb, dataDir, getCollectorStreamers, getCollectorRegion } = options;
  const router = express.Router();
  const avatarsDir = path.join(dataDir || path.join(process.cwd(), 'data'), 'uploads', 'avatars');

  const requireAdmin = createRequireRoleMiddleware(dispatchDb, 'admin');
  const requireStaff = createRequireRoleMiddleware(dispatchDb, 'staff');

  // ==================== 公共登录鉴权接口 (/api/auth/*) ====================

  router.get('/auth/setup-hint', (_req: Request, res: Response) => {
    res.json({
      defaultAdminPasswordActive: dispatchDb.isDefaultAdminPasswordActive(),
    });
  });

  // 轻量内存登录失败限流（单 IP + 账号 5 分钟内最多连续失败 15 次，登录成功即清零）
  const LOGIN_WINDOW_MS = 5 * 60 * 1000;
  const LOGIN_MAX_FAILS = 15;
  const loginFailBuckets = new Map<string, number[]>();

  const getLoginLimiterKey = (req: Request, username: string) => {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ip = fwd || req.socket.remoteAddress || 'unknown';
    return `${ip}|${username.trim().toLowerCase()}`;
  };

  const isLoginRateLimited = (key: string): boolean => {
    const now = Date.now();
    const list = (loginFailBuckets.get(key) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    if (list.length === 0) {
      loginFailBuckets.delete(key);
      return false;
    }
    loginFailBuckets.set(key, list);
    return list.length >= LOGIN_MAX_FAILS;
  };

  const recordLoginFailure = (key: string): void => {
    const now = Date.now();
    const list = (loginFailBuckets.get(key) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    list.push(now);
    loginFailBuckets.set(key, list);
    if (loginFailBuckets.size > 2000) {
      const oldestKey = loginFailBuckets.keys().next().value;
      if (oldestKey) loginFailBuckets.delete(oldestKey);
    }
  };

  router.post('/auth/login', (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '');
      const password = String(req.body?.password || '');
      const expectedRole = req.body?.expectedRole as UserRole | undefined;
      const limitKey = getLoginLimiterKey(req, username);

      if (isLoginRateLimited(limitKey)) {
        res.status(429).json({
          error: '登录失败次数过多，请 5 分钟后再试',
        });
        return;
      }

      try {
        const result = dispatchDb.login(username, password, expectedRole);
        loginFailBuckets.delete(limitKey);
        res.json(result);
      } catch (err) {
        recordLoginFailure(limitKey);
        const msg = err instanceof Error ? err.message : '登录失败';
        const isUnavailable = msg.includes('禁用') || msg.includes('无权') || msg.includes('请前往');
        res.status(isUnavailable ? 403 : 401).json({ error: msg });
      }
    } catch {
      res.status(500).json({ error: '登录服务暂时不可用，请稍后重试' });
    }
  });

  // 独立总后台管理员登录接口（仅校验 employees 表中的 admin 角色，与子后台 tenants 登录完全分离）
  router.post('/auth/admin/login', (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '');
      const password = String(req.body?.password || '');
      const limitKey = getLoginLimiterKey(req, `admin:${username}`);

      if (isLoginRateLimited(limitKey)) {
        res.status(429).json({
          error: '登录失败次数过多，请 5 分钟后再试',
        });
        return;
      }

      try {
        const result = dispatchDb.login(username, password, 'admin');
        loginFailBuckets.delete(limitKey);
        res.json(result);
      } catch (err) {
        recordLoginFailure(limitKey);
        const msg = err instanceof Error ? err.message : '账号或密码错误';
        const isForbidden = msg.includes('禁用') || msg.includes('无权');
        res.status(isForbidden ? 403 : 401).json({
          error: isForbidden ? msg : '账号或密码错误',
        });
      }
    } catch {
      res.status(500).json({ error: '登录服务暂时不可用，请稍后重试' });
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

  // ==================== 个人资料（昵称与头像上传，存于可写数据目录） ====================

  router.get('/auth/me/profile', (req: Request, res: Response) => {
    const user = dispatchDb.validateToken(extractAuthToken(req));
    if (!user) {
      res.status(401).json({ error: '未登录或会话已过期' });
      return;
    }
    res.json({ user });
  });

  router.patch('/auth/me/profile', (req: Request, res: Response) => {
    const user = dispatchDb.validateToken(extractAuthToken(req));
    if (!user) {
      res.status(401).json({ error: '请先登录后再修改个人资料' });
      return;
    }
    try {
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName : undefined;
      const updated = dispatchDb.updateOwnProfile(user.id, { displayName });
      res.json({ ok: true, user: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '保存个人资料失败',
      });
    }
  });

  router.post('/auth/me/avatar', (req: Request, res: Response) => {
    const user = dispatchDb.validateToken(extractAuthToken(req));
    if (!user) {
      res.status(401).json({ error: '请先登录后再上传头像' });
      return;
    }
    try {
      const rawFilename = String(req.body?.filename || '').trim();
      const dataUrl = String(req.body?.dataUrl || '').trim();

      if (!rawFilename || /[\/\\]|\.\.|\0/.test(rawFilename) || rawFilename.length > 180) {
        res.status(400).json({ error: '文件名不合法，请重新选择图片文件' });
        return;
      }

      const extMatch = rawFilename.toLowerCase().match(/\.(png|jpe?g|webp|gif)$/);
      if (!extMatch) {
        res.status(400).json({ error: '仅支持 PNG、JPG、WEBP 或 GIF 格式图片' });
        return;
      }

      const dataMatch = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!dataMatch) {
        res.status(400).json({ error: '图片数据格式无效，请重新选择图片' });
        return;
      }

      const mimeInfo = ALLOWED_AVATAR_TYPES[dataMatch[1].toLowerCase()];
      if (!mimeInfo) {
        res.status(400).json({ error: '不支持的图片类型，请上传 PNG / JPG / WEBP / GIF' });
        return;
      }

      const imageBuffer = Buffer.from(dataMatch[2], 'base64');
      if (imageBuffer.length === 0 || imageBuffer.length > MAX_AVATAR_BYTES) {
        res.status(400).json({ error: '头像文件大小必须在 1B ~ 2MB 之间' });
        return;
      }

      if (!matchesImageMagicBytes(imageBuffer, mimeInfo.ext)) {
        res.status(400).json({ error: '文件内容校验未通过，请上传真实有效的图片文件' });
        return;
      }

      fs.mkdirSync(avatarsDir, { recursive: true });
      const safeFilename = `avatar_${user.id}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${mimeInfo.ext}`;
      const targetPath = path.join(avatarsDir, safeFilename);
      fs.writeFileSync(targetPath, imageBuffer);

      // 删除该用户旧头像文件，避免磁盘堆积
      const prevUrl = user.avatarUrl || '';
      const prevName = prevUrl.startsWith('/api/profile/avatars/')
        ? path.basename(prevUrl)
        : '';
      if (prevName && AVATAR_FILE_REGEX.test(prevName) && prevName !== safeFilename) {
        try {
          const prevPath = path.join(avatarsDir, prevName);
          if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath);
        } catch {
          // ignore cleanup errors
        }
      }

      const avatarUrl = `/api/profile/avatars/${safeFilename}`;
      const updated = dispatchDb.updateOwnProfile(user.id, { avatarUrl });
      res.json({ ok: true, avatarUrl, user: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '头像上传失败',
      });
    }
  });

  router.get('/profile/avatars/:filename', (req: Request, res: Response) => {
    const safeName = path.basename(String(req.params.filename || ''));
    if (!AVATAR_FILE_REGEX.test(safeName)) {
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
      ext === '.png'
        ? 'image/png'
        : ext === '.jpg'
        ? 'image/jpeg'
        : ext === '.webp'
        ? 'image/webp'
        : 'image/gif';
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(fullPath);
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

  router.get('/staff/logs', requireStaff, (req: Request, res: Response) => {
    const staffUser = (req as AuthenticatedRequest).authUser!;
    const rawLimit = Number(req.query.limit || 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 200) : 50;
    const items = dispatchDb.listEmployeeOperationLogs({
      employeeId: staffUser.id,
      limit,
    });
    res.json({ items });
  });

  return router;
}
