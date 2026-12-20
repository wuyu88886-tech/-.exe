import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Bell,
  Lock,
  LogOut,
  RefreshCw,
  Users,
  UserCircle2,
  Camera,
  Copy,
  Check,
  Search,
  ExternalLink,
  ShieldAlert,
  AlertTriangle,
  Monitor,
  Filter,
  Share2,
} from 'lucide-react';
import { getTenantToken, setTenantToken } from '../authClient';
import type {
  NotificationItem,
  SaasTenantSummary,
  TaskAuthorizationResult,
  TenantTaskItem,
} from '../saasTypes';
import type { AuthUser } from '../dispatchTypes';
import type { CollectorConfig } from '../types';
import { WorkbenchView } from './WorkbenchView';
import { CollectedStreamersView } from './CollectedStreamersView';
import { AdminDispatchView } from './AdminDispatchView';

type TenantTab = 'workbench' | 'library' | 'dispatch' | 'tasks' | 'streamers' | 'notifications' | 'profile' | 'security';

interface TenantPortalViewProps {
  currentPath?: string;
  onNavigateHome?: () => void;
}

interface TenantStreamerRow {
  id?: number;
  streamer_uid?: string;
  streamerUid?: string;
  nickname?: string;
  region?: string;
  country?: string;
  today_diamonds?: number;
  todayDiamonds?: number;
  coins?: number;
  status?: string;
  dispatch_status?: string;
  dispatchStatus?: string;
  invite_qualification?: string;
  inviteQualification?: string;
  created_at?: number | string;
  updated_at?: number | string;
  enteredPoolAtText?: string;
}

const FORBIDDEN_TENANT_PATH_REGEX =
  /^\/tenant\/(saas|subscription|plans|orders|renew|card-keys|cardkeys|devices|admin|tenants|config|settings|users)(\/|$)/i;

function fmtDate(ms: number | string | null | undefined): string {
  if (!ms) return '-';
  const num = Number(ms);
  const d = Number.isFinite(num) && num > 0 ? new Date(num) : new Date(String(ms));
  if (Number.isNaN(d.getTime())) return String(ms);
  return d.toLocaleString('zh-CN', { hour12: false });
}

function normalizeStreamer(row: TenantStreamerRow) {
  const uid = String(row.streamerUid || row.streamer_uid || '').trim();
  const diamonds = Number(row.todayDiamonds ?? row.today_diamonds ?? row.coins ?? 0);
  const status = String(row.dispatchStatus || row.dispatch_status || row.status || 'pending');
  const region = String(row.region || row.country || '-');
  const qual = String(row.inviteQualification || row.invite_qualification || '');
  const timeVal = row.enteredPoolAtText || row.updated_at || row.created_at;
  return {
    id: row.id ?? uid,
    uid,
    nickname: String(row.nickname || uid || '-'),
    region,
    diamonds: Number.isFinite(diamonds) ? diamonds : 0,
    status,
    qual,
    timeText: row.enteredPoolAtText || fmtDate(timeVal),
  };
}

export const TenantPortalView: React.FC<TenantPortalViewProps> = ({
  currentPath = '/tenant',
  onNavigateHome,
}) => {
  const isForbiddenPath = FORBIDDEN_TENANT_PATH_REGEX.test(currentPath);

  const [token, setTokenState] = useState<string>(() => getTenantToken());
  const [tenant, setTenant] = useState<SaasTenantSummary | null>(null);
  const [authInfo, setAuthInfo] = useState<TaskAuthorizationResult | null>(null);
  const [checkingSession, setCheckingSession] = useState<boolean>(() => Boolean(getTenantToken()));
  const [tab, setTab] = useState<TenantTab>('workbench');

  // Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<{ code?: string; message: string } | null>(null);

  // Portal data
  const [tasks, setTasks] = useState<TenantTaskItem[]>([]);
  const [streamers, setStreamers] = useState<TenantStreamerRow[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [tenantStats, setTenantStats] = useState({
    totalStreamersCount: 0,
    dispatchPoolCount: 0,
    standardInvitableCount: 0,
    advancedInvitableCount: 0,
    pendingVerifyCount: 0,
  });
  const [libraryRefreshTick, setLibraryRefreshTick] = useState(0);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Task form
  const [newTaskName, setNewTaskName] = useState('TikLeap 今日榜采集');
  const [newTaskRegion, setNewTaskRegion] = useState('https://www.tikleap.com');
  const [newTaskMinDiamonds, setNewTaskMinDiamonds] = useState('1000');
  const [creatingTask, setCreatingTask] = useState(false);

  // Streamer search
  const [streamerQuery, setStreamerQuery] = useState('');
  const [copiedUid, setCopiedUid] = useState<string | null>(null);

  // Profile form
  const [displayName, setDisplayName] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Password form
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const tenantFetch = useCallback(async (url: string, init?: RequestInit) => {
    const t = getTenantToken();
    const headers = new Headers(init?.headers || undefined);
    if (t) headers.set('Authorization', `Bearer ${t}`);
    const res = await fetch(url, { ...init, headers });
    if (res.status === 401) {
      setTenantToken('');
      setTokenState('');
      setTenant(null);
      setAuthInfo(null);
      setLoginError({ message: '会话已过期或已被下线，请重新登录' });
    }
    return res;
  }, []);

  const loadPortalData = useCallback(async () => {
    if (!getTenantToken()) {
      setCheckingSession(false);
      return;
    }
    setLoadingData(true);
    setLoadError(null);
    try {
      const [profileRes, authRes, taskRes, streamerRes, notifRes, summaryRes] = await Promise.all([
        tenantFetch('/api/tenant/auth/profile'),
        tenantFetch('/api/tenant/tasks/authorization'),
        tenantFetch('/api/tenant/tasks'),
        tenantFetch('/api/tenant/streamers?limit=200'),
        tenantFetch('/api/tenant/notifications?limit=60'),
        tenantFetch('/api/tenant/collector/summary'),
      ]);

      if (profileRes.ok) {
        const pd = await profileRes.json();
        const tInfo = pd.tenant as SaasTenantSummary;
        setTenant(tInfo);
        setDisplayName(tInfo.displayName || tInfo.tenantName || tInfo.username);
      }
      if (authRes.status === 200 || authRes.status === 403) {
        const ad = await authRes.json().catch(() => null);
        if (ad && typeof ad.allowed === 'boolean') {
          setAuthInfo(ad as TaskAuthorizationResult);
        }
      }
      if (taskRes.ok) {
        setTasks(((await taskRes.json()).items || []) as TenantTaskItem[]);
      }
      if (streamerRes.ok) {
        setStreamers(((await streamerRes.json()).items || []) as TenantStreamerRow[]);
      }
      if (notifRes.ok) {
        setNotifications(((await notifRes.json()).items || []) as NotificationItem[]);
      }
      if (summaryRes.ok) {
        const sd = await summaryRes.json();
        setTenantStats({
          totalStreamersCount: Number(sd.totalStreamersCount || 0),
          dispatchPoolCount: Number(sd.dispatchPoolCount || 0),
          standardInvitableCount: Number(sd.standardInvitableCount || 0),
          advancedInvitableCount: Number(sd.advancedInvitableCount || 0),
          pendingVerifyCount: Number(sd.pendingVerifyCount || 0),
        });
      }
    } catch {
      setLoadError('网络连接异常，请检查网络后点击右上角刷新重试');
    } finally {
      setCheckingSession(false);
      setLoadingData(false);
    }
  }, [tenantFetch]);

  useEffect(() => {
    if (!isForbiddenPath && token) {
      void loadPortalData();
      const timer = setInterval(() => {
        void loadPortalData();
      }, 45000);
      return () => clearInterval(timer);
    }
    setCheckingSession(false);
  }, [isForbiddenPath, token, loadPortalData]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginLoading(true);
    try {
      const res = await fetch('/api/tenant/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginError({ code: data.code, message: data.error || '登录失败' });
        return;
      }
      setTenantToken(data.accessToken);
      setTokenState(data.accessToken);
      const tInfo = data.tenant as SaasTenantSummary;
      setTenant(tInfo);
      setDisplayName(tInfo.displayName || tInfo.tenantName || tInfo.username);
      setPassword('');
      showToast('登录成功');
    } catch {
      setLoginError({ message: '网络异常，请稍后重试' });
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    await tenantFetch('/api/tenant/auth/logout', { method: 'POST' }).catch(() => {});
    setTenantToken('');
    setTokenState('');
    setTenant(null);
    setAuthInfo(null);
    setTasks([]);
    setStreamers([]);
    setNotifications([]);
  };

  const handleStartTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingTask) return;
    setCreatingTask(true);
    try {
      const res = await tenantFetch('/api/tenant/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskName: newTaskName.trim() || 'TikLeap 采集任务',
          targetRegion: newTaskRegion.trim() || 'https://www.tikleap.com',
          minTodayDiamonds: Number(newTaskMinDiamonds) || 0,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || '启动失败');
        await loadPortalData();
        return;
      }
      showToast('已创建并启动采集任务');
      await loadPortalData();
    } catch {
      showToast('网络异常，创建任务失败');
    } finally {
      setCreatingTask(false);
    }
  };

  const handleToggleTask = async (
    task: TenantTaskItem,
    status: 'running' | 'paused' | 'stopped'
  ) => {
    try {
      const res = await tenantFetch(`/api/tenant/tasks/${task.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || '操作失败');
        return;
      }
      showToast(status === 'running' ? '任务已恢复运行' : status === 'paused' ? '任务已暂停' : '任务已停止');
      await loadPortalData();
    } catch {
      showToast('网络异常，操作失败');
    }
  };

  const handleMarkRead = async (id: number) => {
    const res = await tenantFetch(`/api/tenant/notifications/${id}/read`, { method: 'POST' });
    if (res.ok) {
      await loadPortalData();
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = displayName.trim();
    if (!clean) {
      showToast('昵称不能为空');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await tenantFetch('/api/tenant/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: clean }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '保存昵称失败');
        return;
      }
      setTenant(data.tenant as SaasTenantSummary);
      showToast('个人昵称已保存');
    } catch {
      showToast('网络异常，保存失败');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarError(null);
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setAvatarError('仅支持 PNG、JPG、WEBP 或 GIF 图片');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAvatarError('图片大小不能超过 2MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      setUploadingAvatar(true);
      try {
        const res = await tenantFetch('/api/tenant/auth/avatar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, dataUrl }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAvatarError(data.error || '上传头像失败');
          return;
        }
        setTenant(data.tenant as SaasTenantSummary);
        showToast('头像已更新');
      } catch {
        setAvatarError('网络异常，上传头像失败');
      } finally {
        setUploadingAvatar(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 6) {
      showToast('新密码长度至少为 6 位');
      return;
    }
    setSavingPwd(true);
    try {
      const res = await tenantFetch('/api/tenant/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword: oldPwd, newPassword: newPwd }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '修改密码失败');
        return;
      }
      setOldPwd('');
      setNewPwd('');
      showToast('登录密码已更新');
    } catch {
      showToast('网络异常，修改密码失败');
    } finally {
      setSavingPwd(false);
    }
  };

  const handleCopyUid = async (uid: string) => {
    try {
      await navigator.clipboard.writeText(uid);
      setCopiedUid(uid);
      setTimeout(() => setCopiedUid((prev) => (prev === uid ? null : prev)), 1500);
      showToast(`已复制 @${uid}`);
    } catch {
      showToast('复制失败，请手动选择复制');
    }
  };

  const normalizedStreamers = useMemo(() => {
    const q = streamerQuery.trim().toLowerCase();
    return streamers
      .map(normalizeStreamer)
      .filter((item) => {
        if (!q) return true;
        return (
          item.uid.toLowerCase().includes(q) ||
          item.nickname.toLowerCase().includes(q) ||
          item.region.toLowerCase().includes(q)
        );
      });
  }, [streamers, streamerQuery]);

  // ==================== 0. 越权路由拦截 ====================
  if (isForbiddenPath) {
    return (
      <div className="min-h-screen bg-[#f7f8fa] flex items-center justify-center p-4 text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-slate-900">无权限访问</h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              子后台无权访问授权订阅、套餐管理、卡密生成、续费订单、租户管理或平台全局配置页面。如需变更服务权益，请联系平台管理员处理。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (onNavigateHome) {
                onNavigateHome();
              } else {
                window.location.href = '/tenant';
              }
            }}
            className="w-full h-10 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg cursor-pointer"
          >
            返回子后台工作台
          </button>
        </div>
      </div>
    );
  }

  // ==================== 1. 加载态 ====================
  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#f7f8fa] flex items-center justify-center text-xs text-slate-500">
        正在加载子后台工作台...
      </div>
    );
  }

  // ==================== 2. 未登录态：子后台登录页 ====================
  if (!token || !tenant) {
    return (
      <div className="min-h-screen bg-[#f7f8fa] flex flex-col items-center justify-center p-4 text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xs">
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-slate-900">金狮TikTok采集系统 · 业务工作台</h1>
            <p className="text-xs text-slate-500">请使用分配的子后台账号登录，仅展示本账号业务数据</p>
          </div>

          {loginError && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs text-rose-700 space-y-0.5">
              <div className="font-semibold">
                {loginError.code === 'ERR_TENANT_EXPIRED'
                  ? '账号服务已到期，请联系平台管理员处理'
                  : loginError.code === 'ERR_CREDENTIAL_CLEARED'
                  ? '账号凭证已停用，请联系平台管理员'
                  : '登录未通过'}
              </div>
              <div>{loginError.message}</div>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-3.5 text-xs">
            <label className="block space-y-1">
              <span className="text-slate-700 font-medium">登录账号</span>
              <input
                required
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full h-11 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-xl px-3 font-mono outline-none"
                placeholder="输入登录账号"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-700 font-medium">登录密码</span>
              <input
                required
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-11 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-xl px-3 font-mono outline-none"
                placeholder="输入登录密码"
              />
            </label>
            <button
              type="submit"
              disabled={loginLoading}
              className="w-full h-11 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-xl cursor-pointer disabled:opacity-50"
            >
              {loginLoading ? '验证中...' : '登录工作台'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ==================== 3. 已登录业务工作台（月牙白，零订阅/平台管理入口） ====================
  const isBlockedByStatus =
    tenant.status === 'EXPIRED' ||
    tenant.status === 'SUSPENDED' ||
    tenant.status === 'DISABLED' ||
    tenant.status === 'PENDING_REPROVISION';
  const unreadCount = notifications.filter((n) => n.status === 'unread').length;
  const shownName = tenant.displayName || tenant.tenantName || tenant.username;
  const avatarInitial = shownName.slice(0, 1).toUpperCase();

  return (
    <div className="min-h-screen bg-[#f7f8fa] text-slate-900 flex flex-col">
      <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20">
        <div className="flex items-center gap-3 min-w-0">
          {tenant.avatarUrl ? (
            <img
              src={tenant.avatarUrl}
              alt={shownName}
              className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
              {avatarInitial}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 truncate">{shownName}</div>
            <div className="text-[11px] font-mono text-slate-400 truncate">@{tenant.username}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 text-xs">
          <button
            type="button"
            onClick={() => void loadPortalData()}
            aria-label="刷新数据"
            className="h-9 w-9 inline-flex items-center justify-center border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="h-9 px-3 border border-slate-200 rounded-lg text-slate-600 hover:text-rose-600 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>退出</span>
          </button>
        </div>
      </header>

      <div className="max-w-6xl w-full mx-auto p-4 lg:p-6 space-y-4 flex-1">
        {loadError && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex items-center justify-between gap-3">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadPortalData()}
              className="px-3 py-1 bg-amber-600 text-white rounded-lg cursor-pointer shrink-0"
            >
              重试
            </button>
          </div>
        )}

        {isBlockedByStatus && (
          <section className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-xs">
              <div className="font-semibold text-rose-900">当前账号任务已暂停</div>
              <p className="text-rose-700">
                账号暂不可启动新的采集任务，现有历史主播数据和个人资料仍可正常查看。如需恢复执行，请联系平台管理员处理。
              </p>
            </div>
          </section>
        )}

        {/* 完整业务导航栏（严格不含授权订阅、套餐、卡密、续费、租户管理与全局配置） */}
        <nav className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1.5 text-xs">
          {[
            { id: 'workbench', label: '外置采集台', icon: Monitor },
            { id: 'library', label: '主播筛选库', icon: Filter },
            { id: 'dispatch', label: '分配控制台', icon: Share2 },
            { id: 'tasks', label: '采集任务', icon: Play },
            { id: 'streamers', label: `主播数据 (${streamers.length})`, icon: Users },
            {
              id: 'notifications',
              label: `通知与记录${unreadCount > 0 ? ` (${unreadCount})` : ''}`,
              icon: Bell,
            },
            { id: 'profile', label: '个人资料', icon: UserCircle2 },
            { id: 'security', label: '账号安全', icon: Lock },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as TenantTab)}
                className={`px-3.5 py-2 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 0A. 外置采集台（租户模式） */}
        {tab === 'workbench' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <WorkbenchView
              config={{
                region: 'AUTO',
                minCoins: 0,
                batchSize: 30,
                maxVerifyPerHour: 120,
                maxVerifyPerDay: 600,
                sourceMode: 'external_bridge',
                browserMode: 'external_chrome',
                autoScroll: true,
                autoVerify: false,
                targetCountry: 'AUTO',
                strictCountryMatch: false,
                requireLive: false,
                includePotential: true,
              } as unknown as CollectorConfig}
              totalStreamersCount={tenantStats.totalStreamersCount}
              pendingVerifyCount={tenantStats.pendingVerifyCount}
              standardInvitableCount={tenantStats.standardInvitableCount}
              advancedInvitableCount={tenantStats.advancedInvitableCount}
              dispatchPoolCount={tenantStats.dispatchPoolCount}
              isCollecting={tasks.some((t) => t.status === 'running')}
              externalBridge={null}
              probingProxy={false}
              isMasterEdition={true}
              dispatchApiBase="/api/tenant/dispatch"
              customFetch={tenantFetch}
              isTenantMode={true}
              onToggleCollecting={() => setTab('tasks')}
              onDetectPcLocation={async () => {
                showToast('请在外置浏览器插件点击「校准同步」获取出口地区');
                return false;
              }}
              onUpdateMinCoins={async () => {
                showToast('可在「采集任务」中设置最低今日钻石门槛');
              }}
              onUnfreezeQueue={async () => {
                showToast('已刷新本账号任务状态');
                await loadPortalData();
              }}
              onRefreshSummary={async () => {
                await loadPortalData();
              }}
              onNavigateTab={(target) => {
                if (target === 'streamers') setTab('library');
                else if (target === 'dispatch') setTab('dispatch');
                else setTab('workbench');
              }}
              onNotify={showToast}
            />
          </div>
        )}

        {/* 0B. 主播筛选库（租户隔离模式） */}
        {tab === 'library' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[540px]">
            <CollectedStreamersView
              totalStreamersHint={tenantStats.totalStreamersCount + libraryRefreshTick}
              verifyQueueLength={0}
              customFetch={tenantFetch}
              streamersEndpoint="/api/tenant/collector/streamers"
              isTenantMode={true}
              onVerifySelected={async () => {
                showToast('当前租户主播已入本账号公海池，请前往「分配控制台」分配');
              }}
              onDeleteSelected={async () => {
                showToast('租户工作台不支持批量物理删除，可在分配控制台回收管理');
              }}
              onImportHandles={async (handles) => {
                const res = await tenantFetch('/api/tenant/collector/manual-import', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ handles }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  showToast(data.error || '导入失败');
                  return;
                }
                showToast(`已导入 ${data.addedCount || 0} 名主播到本账号主播池`);
                setLibraryRefreshTick((v) => v + 1);
                await loadPortalData();
              }}
              onNotify={showToast}
            />
          </div>
        )}

        {/* 0C. 分配控制台（租户隔离模式） */}
        {tab === 'dispatch' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[600px]">
            <AdminDispatchView
              currentAdmin={
                {
                  id: tenant.id,
                  username: tenant.username,
                  displayName: shownName,
                  role: 'admin',
                  isActive: tenant.status === 'ACTIVE',
                  createdAtMs: tenant.createdAt || Date.now(),
                  avatarUrl: tenant.avatarUrl,
                } as AuthUser
              }
              apiBasePath="/api/tenant/dispatch"
              customFetch={tenantFetch}
              isTenantMode={true}
              onNotify={showToast}
              onOpenStaffPortalPreview={() => {
                window.location.href = '/mobile';
              }}
            />
          </div>
        )}

        {/* 1. 采集任务 */}
        {tab === 'tasks' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">采集任务管理</h2>
                <p className="text-xs text-slate-500 mt-0.5">仅展示和操作当前账号名下的采集任务</p>
              </div>
              <div className="text-xs text-slate-500 font-mono">
                共 {tasks.length} 个任务 · 运行中 {tasks.filter((t) => t.status === 'running').length}
              </div>
            </div>

            {authInfo && !authInfo.allowed && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
                当前暂不可启动新任务：{authInfo.message}
              </div>
            )}

            <form onSubmit={handleStartTask} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
              <input
                value={newTaskName}
                onChange={(e) => setNewTaskName(e.target.value)}
                placeholder="任务名称"
                className="sm:col-span-4 h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 focus:bg-white focus:border-slate-900 outline-none"
              />
              <input
                value={newTaskRegion}
                onChange={(e) => setNewTaskRegion(e.target.value)}
                placeholder="目标榜单地址 (默认 TikLeap)"
                className="sm:col-span-4 h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 font-mono focus:bg-white focus:border-slate-900 outline-none"
              />
              <input
                type="number"
                min={0}
                value={newTaskMinDiamonds}
                onChange={(e) => setNewTaskMinDiamonds(e.target.value)}
                placeholder="最低今日钻石"
                className="sm:col-span-2 h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 font-mono focus:bg-white focus:border-slate-900 outline-none"
              />
              <button
                type="submit"
                disabled={creatingTask || (authInfo ? !authInfo.allowed : isBlockedByStatus)}
                className="sm:col-span-2 h-10 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{creatingTask ? '启动中...' : '启动任务'}</span>
              </button>
            </form>

            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs overflow-hidden">
              {tasks.length === 0 ? (
                <div className="py-10 text-center text-slate-400">暂无采集任务，请在上方创建并启动</div>
              ) : (
                tasks.map((task) => (
                  <div
                    key={task.id}
                    className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/60"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-medium text-slate-900 truncate">{task.taskName}</div>
                      <div className="text-[11px] font-mono text-slate-500 break-all">
                        目标：{task.targetRegion} · 最低钻石：{task.minTodayDiamonds} · 已采：{task.collectedCount} · 状态：{task.status}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {task.status === 'running' ? (
                        <button
                          type="button"
                          onClick={() => void handleToggleTask(task, 'paused')}
                          className="h-8 px-3 border border-slate-200 bg-white hover:bg-slate-50 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pause className="w-3 h-3" />
                          <span>暂停</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={authInfo ? !authInfo.allowed : isBlockedByStatus}
                          onClick={() => void handleToggleTask(task, 'running')}
                          className="h-8 px-3 bg-slate-900 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <Play className="w-3 h-3" />
                          <span>启动</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleTask(task, 'stopped')}
                        className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Square className="w-3 h-3" />
                        <span>停止</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* 2. 主播数据 */}
        {tab === 'streamers' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">本账号主播数据</h2>
                <p className="text-xs text-slate-500 mt-0.5">严格按当前账号隔离，不可查看其他账号数据</p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={streamerQuery}
                  onChange={(e) => setStreamerQuery(e.target.value)}
                  placeholder="搜索主播 ID / 昵称 / 地区"
                  className="w-full h-9 pl-8 pr-3 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:border-slate-900 outline-none"
                />
              </div>
            </div>

            {normalizedStreamers.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                {streamers.length === 0 ? '暂无采集到的主播数据' : '没有符合搜索条件的主播记录'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {normalizedStreamers.map((s) => (
                  <article
                    key={String(s.id)}
                    className="border border-slate-200 rounded-xl p-3.5 space-y-2 hover:border-slate-300 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <a
                          href={`https://www.tiktok.com/@${encodeURIComponent(s.uid)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-semibold text-blue-600 hover:underline inline-flex items-center gap-1 break-all"
                        >
                          <span>@{s.uid || '-'}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">{s.nickname}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyUid(s.uid)}
                        className="h-7 px-2 border border-slate-200 rounded-md text-[11px] text-slate-600 hover:bg-slate-50 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {copiedUid === s.uid ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedUid === s.uid ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-600 pt-1 border-t border-slate-100">
                      <span>地区：{s.region}</span>
                      <span className="font-mono font-semibold text-slate-900">
                        今日钻石 {s.diamonds.toLocaleString()}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      状态：{s.status} · {s.timeText}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 3. 通知与记录 */}
        {tab === 'notifications' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-slate-900">业务通知与操作记录</h2>
            {notifications.length === 0 ? (
              <div className="py-10 text-center text-slate-400">暂无通知消息</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {notifications.map((n) => (
                  <div key={n.id} className="py-3 flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className={n.status === 'unread' ? 'font-semibold text-slate-900' : 'font-medium text-slate-500'}>
                        {n.title}
                      </div>
                      <div className="text-slate-600">{n.content}</div>
                      <div className="text-[11px] font-mono text-slate-400">{fmtDate(n.createdAt)}</div>
                    </div>
                    {n.status === 'unread' && (
                      <button
                        type="button"
                        onClick={() => void handleMarkRead(n.id)}
                        className="text-blue-600 hover:underline shrink-0 cursor-pointer"
                      >
                        标为已读
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 4. 个人资料（昵称与头像） */}
        {tab === 'profile' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 max-w-xl space-y-5 text-xs">
            <h2 className="text-sm font-semibold text-slate-900">个人资料设置</h2>
            <div className="flex items-center gap-4">
              {tenant.avatarUrl ? (
                <img
                  src={tenant.avatarUrl}
                  alt={shownName}
                  className="w-16 h-16 rounded-full object-cover border border-slate-200"
                />
              ) : (
                <div className="w-16 h-16 rounded-full bg-slate-900 text-white text-xl font-semibold flex items-center justify-center">
                  {avatarInitial}
                </div>
              )}
              <div className="space-y-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleAvatarSelected}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingAvatar}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 px-3.5 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{uploadingAvatar ? '上传中...' : '更换头像'}</span>
                </button>
                <p className="text-[11px] text-slate-400">支持 PNG / JPG / WEBP / GIF，最大 2MB</p>
                {avatarError && <p className="text-[11px] text-rose-600">{avatarError}</p>}
              </div>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-3 pt-2 border-t border-slate-100">
              <label className="block space-y-1">
                <span className="text-slate-700 font-medium">显示昵称</span>
                <input
                  required
                  maxLength={32}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 focus:bg-white focus:border-slate-900 outline-none"
                />
              </label>
              <div className="text-[11px] text-slate-500 font-mono">
                登录账号：{tenant.username}
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="h-10 px-5 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-lg cursor-pointer disabled:opacity-50"
              >
                {savingProfile ? '保存中...' : '保存昵称'}
              </button>
            </form>
          </section>
        )}

        {/* 5. 账号安全 */}
        {tab === 'security' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 max-w-md space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-slate-900">修改登录密码</h2>
            <form onSubmit={handleChangePassword} className="space-y-3">
              <input
                required
                type="password"
                autoComplete="current-password"
                value={oldPwd}
                onChange={(e) => setOldPwd(e.target.value)}
                placeholder="当前原密码"
                className="w-full h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 font-mono focus:bg-white focus:border-slate-900 outline-none"
              />
              <input
                required
                type="password"
                autoComplete="new-password"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                placeholder="新密码 (至少 6 位)"
                className="w-full h-10 bg-slate-50 border border-slate-200 rounded-lg px-3 font-mono focus:bg-white focus:border-slate-900 outline-none"
              />
              <button
                type="submit"
                disabled={savingPwd}
                className="h-10 px-5 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-lg cursor-pointer disabled:opacity-50"
              >
                {savingPwd ? '更新中...' : '更新密码'}
              </button>
            </form>
          </section>
        )}
      </div>

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
