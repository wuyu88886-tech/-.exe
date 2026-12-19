import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  RefreshCw,
  LogOut,
  Copy,
  Check,
  MessageSquareText,
  X,
  ChevronDown,
  ClipboardList,
  BarChart3,
  Bell,
  UserCircle2,
  Camera,
  ExternalLink,
  WifiOff,
  SlidersHorizontal,
  AlertCircle,
} from 'lucide-react';
import type {
  AuthUser,
  DispatchStatusCode,
  PoolStreamerItem,
  StaffOperationLogRecord,
  StaffPersonalSummary,
} from '../dispatchTypes';
import {
  apiFetch,
  getDispatchStatusMeta,
  getSavedStaffLogins,
  getStaffToken,
  renderInviteScript,
  saveStaffLoginProfile,
  setStaffToken,
  type SavedLoginProfile,
} from '../authClient';

type MobileTabId = 'tasks' | 'stats' | 'notices' | 'profile';

const STAFF_EDITABLE_STATUSES: Array<{
  value: DispatchStatusCode;
  label: string;
  desc: string;
}> = [
  { value: 'assigned', label: '已分配 (待联系)', desc: '已分到名下，尚未发私信或后台邀约' },
  { value: 'inviting', label: '邀约进行中', desc: '已发出后台邀约或私信，正在跟进沟通' },
  { value: 'invite_success', label: '邀约成功', desc: '主播已接受邀约成功签约入会' },
  { value: 'invite_failed', label: '邀约失败', desc: '主播明确拒绝、无意向或长期失联' },
];

export function isMobileBrowserClient(): boolean {
  return true;
}

function formatCompactTime(text: string): string {
  const s = (text || '').trim();
  if (!s) return '-';
  const m = s.match(/(\d{2}-\d{2}\s+\d{2}:\d{2})/);
  if (m) return m[1];
  return s.slice(0, 16);
}

function formatOperationLabel(op: string): string {
  switch (op) {
    case 'contact_tiktok':
      return '点击建联 TikTok';
    case 'copy_script':
      return '复制邀约话术';
    case 'update_status':
      return '更新邀约状态';
    case 'login':
      return '登录工作台';
    default:
      return op || '操作记录';
  }
}

export const StaffMobilePortal: React.FC = () => {
  const [activeTab, setActiveTab] = useState<MobileTabId>('tasks');
  const [staffUser, setStaffUser] = useState<AuthUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Login form state
  const [savedLogins, setSavedLogins] = useState<SavedLoginProfile[]>(() => getSavedStaffLogins());
  const [username, setUsername] = useState(() => getSavedStaffLogins()[0]?.username || '');
  const [password, setPassword] = useState(() => getSavedStaffLogins()[0]?.password || '');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Workspace data
  const [summary, setSummary] = useState<StaffPersonalSummary | null>(null);
  const [streamers, setStreamers] = useState<PoolStreamerItem[]>([]);
  const [logs, setLogs] = useState<StaffOperationLogRecord[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [availableRegions, setAvailableRegions] = useState<string[]>([]);
  const [availableCountries, setAvailableCountries] = useState<string[]>([]);

  // Filter state
  const [showFilters, setShowFilters] = useState(true);
  const [draftContacted, setDraftContacted] = useState<'uncontacted' | 'contacted' | 'all'>('uncontacted');
  const [draftRegion, setDraftRegion] = useState<string>('all');
  const [draftCountry, setDraftCountry] = useState<string>('all');
  const [draftSearch, setDraftSearch] = useState<string>('');
  const [appliedContacted, setAppliedContacted] = useState<'uncontacted' | 'contacted' | 'all'>('uncontacted');
  const [appliedRegion, setAppliedRegion] = useState<string>('all');
  const [appliedCountry, setAppliedCountry] = useState<string>('all');
  const [appliedSearch, setAppliedSearch] = useState<string>('');

  const [loadingList, setLoadingList] = useState(false);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedRowId, setCopiedRowId] = useState<number | null>(null);

  // Status bottom sheet
  const [editingItem, setEditingItem] = useState<PoolStreamerItem | null>(null);
  const [draftStatus, setDraftStatus] = useState<DispatchStatusCode>('inviting');
  const [draftRemark, setDraftRemark] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);

  // Profile editor
  const [editNickname, setEditNickname] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const fetchStaffWorkspace = useCallback(
    async (opts?: {
      targetPage?: number;
      targetPageSize?: number;
      contacted?: 'uncontacted' | 'contacted' | 'all';
      region?: string;
      country?: string;
      search?: string;
    }) => {
      const token = getStaffToken();
      if (!token) {
        setStaffUser(null);
        setCheckingSession(false);
        return;
      }

      const nextPage = opts?.targetPage ?? page;
      const nextPageSize = opts?.targetPageSize ?? pageSize;
      const nextContacted = opts?.contacted ?? appliedContacted;
      const nextRegion = opts?.region ?? appliedRegion;
      const nextCountry = opts?.country ?? appliedCountry;
      const nextSearch = opts?.search ?? appliedSearch;

      setLoadingList(true);
      setNetworkError(null);
      try {
        const qs = new URLSearchParams({
          contacted: nextContacted,
          region: nextRegion,
          country: nextCountry,
          search: nextSearch,
          page: String(nextPage),
          pageSize: String(nextPageSize),
        });
        const res = await apiFetch(`/api/staff/bootstrap?${qs.toString()}`);
        if (res.status === 401) {
          setStaffToken('');
          setStaffUser(null);
          setLoginError('登录状态已过期，请重新登录');
          return;
        }
        if (res.status === 403) {
          setStaffToken('');
          setStaffUser(null);
          setLoginError('当前账号无员工端访问权限，请使用员工账号登录');
          return;
        }
        if (!res.ok) {
          setNetworkError('服务暂时繁忙，已保留登录状态，请稍后重试');
          return;
        }
        const data = await res.json();
        const nextUser = data.user as AuthUser;
        setStaffUser(nextUser);
        setEditNickname((prev) => prev || nextUser.displayName || nextUser.username);
        setSummary(data.summary);
        setStreamers(data.streamers || []);
        setTotalItems(Number(data.total || 0));
        setPage(Number(data.page || 1));
        setTotalPages(Math.max(1, Number(data.totalPages || 1)));
        if (data.facets?.regions) setAvailableRegions(data.facets.regions);
        if (data.facets?.countries) setAvailableCountries(data.facets.countries);
      } catch {
        setNetworkError('网络连接不稳定，已保留登录状态，请检查网络后重试');
      } finally {
        setCheckingSession(false);
        setLoadingList(false);
      }
    },
    [page, pageSize, appliedContacted, appliedRegion, appliedCountry, appliedSearch]
  );

  const fetchOwnLogs = useCallback(async () => {
    if (!getStaffToken()) return;
    setLoadingLogs(true);
    try {
      const res = await apiFetch('/api/staff/logs?limit=60');
      if (res.ok) {
        const data = await res.json();
        setLogs((data.items || []) as StaffOperationLogRecord[]);
      }
    } catch {
      // keep existing logs
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    void fetchStaffWorkspace({
      targetPage: page,
      targetPageSize: pageSize,
      contacted: appliedContacted,
      region: appliedRegion,
      country: appliedCountry,
      search: appliedSearch,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, appliedContacted, appliedRegion, appliedCountry, appliedSearch]);

  useEffect(() => {
    if (staffUser && activeTab === 'stats') {
      void fetchOwnLogs();
    }
  }, [staffUser, activeTab, fetchOwnLogs]);

  useEffect(() => {
    const onUnauthorized = () => {
      setStaffToken('');
      setStaffUser(null);
      setLoginError('登录状态已失效，请重新登录');
    };
    window.addEventListener('xj-staff-unauthorized', onUnauthorized);
    return () => window.removeEventListener('xj-staff-unauthorized', onUnauthorized);
  }, []);

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginBusy) return;
    setLoginError(null);
    setLoginBusy(true);
    try {
      const cleanUser = username.trim();
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanUser,
          password,
          expectedRole: 'staff',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginError(data.error || '账号或密码不正确');
        return;
      }
      const loggedUser = data.user as AuthUser;
      const updated = saveStaffLoginProfile({
        username: loggedUser.username || cleanUser,
        password,
        displayName: loggedUser.displayName,
      });
      setSavedLogins(updated);
      setStaffToken(data.token);
      setStaffUser(loggedUser);
      setEditNickname(loggedUser.displayName || loggedUser.username);
      setPage(1);
      await fetchStaffWorkspace({
        targetPage: 1,
        targetPageSize: pageSize,
        contacted: appliedContacted,
        region: appliedRegion,
        country: appliedCountry,
        search: appliedSearch,
      });
    } catch {
      setLoginError('无法连接服务器，请检查手机网络');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleStaffLogout = async () => {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getStaffToken()}` },
    }).catch(() => {});
    setStaffToken('');
    setStaffUser(null);
    setStreamers([]);
    setSummary(null);
    setLogs([]);
    setActiveTab('tasks');
  };

  const handleQuerySubmit = () => {
    setAppliedContacted(draftContacted);
    setAppliedRegion(draftRegion);
    setAppliedCountry(draftCountry);
    setAppliedSearch(draftSearch.trim());
    setPage(1);
    void fetchStaffWorkspace({
      targetPage: 1,
      targetPageSize: pageSize,
      contacted: draftContacted,
      region: draftRegion,
      country: draftCountry,
      search: draftSearch.trim(),
    });
  };

  const handleContactStreamer = async (item: PoolStreamerItem) => {
    const nowMs = Date.now();
    setStreamers((prev) =>
      prev.map((s) =>
        s.id === item.id
          ? {
              ...s,
              isContacted: true,
              contactedAtMs: s.contactedAtMs || nowMs,
              dispatchStatus: s.dispatchStatus === 'assigned' ? 'inviting' : s.dispatchStatus,
            }
          : s
      )
    );
    try {
      const token = getStaffToken();
      const res = await fetch(`/api/staff/streamers/${item.id}/contact`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        keepalive: true,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.summary) setSummary(data.summary);
        if (data.item) {
          setStreamers((prev) =>
            prev.map((s) => (s.id === item.id ? (data.item as PoolStreamerItem) : s))
          );
        }
      }
    } catch {
      // keep optimistic contacted state
    }
  };

  const handleCopyStreamerId = async (item: PoolStreamerItem) => {
    try {
      await navigator.clipboard.writeText(item.streamerUid);
      setCopiedRowId(item.id);
      setTimeout(() => setCopiedRowId((prev) => (prev === item.id ? null : prev)), 1500);
      showToast(`已复制 ID: ${item.streamerUid}`);
    } catch {
      showToast('复制失败，请长按用户名复制');
    }
  };

  const handleCopyInviteScript = async (item: PoolStreamerItem) => {
    const template =
      summary?.inviteScriptTemplate ||
      'Hello @{unique_id}! We would love to invite you to join our official TikTok LIVE Agency.';
    const text = renderInviteScript(template, item);
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制话术 (@${item.streamerUid})`);
      apiFetch('/api/staff/log-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationType: 'copy_script',
          streamerUid: item.streamerUid,
          detail: '手机端复制专属邀约话术',
        }),
      }).catch(() => {});
    } catch {
      showToast('复制话术失败，请重试');
    }
  };

  const openStatusSheet = (item: PoolStreamerItem) => {
    setEditingItem(item);
    setDraftStatus(
      item.dispatchStatus === 'pending_assign' || item.dispatchStatus === 'recycled'
        ? 'assigned'
        : item.dispatchStatus
    );
    setDraftRemark(item.staffRemark || '');
  };

  const handleSaveStatusUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || savingStatus) return;
    setSavingStatus(true);
    try {
      const res = await apiFetch(`/api/staff/streamers/${editingItem.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: draftStatus,
          staffRemark: draftRemark,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '更新失败');
        if (res.status === 400) void fetchStaffWorkspace();
        return;
      }
      setSummary(data.summary);
      setStreamers((prev) =>
        prev.map((s) => (s.id === editingItem.id ? (data.item as PoolStreamerItem) : s))
      );
      setEditingItem(null);
      showToast(`已更新状态为「${getDispatchStatusMeta(draftStatus).label}」`);
      if (activeTab === 'stats') void fetchOwnLogs();
    } catch {
      showToast('网络异常，请稍后重试');
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = editNickname.trim();
    if (!clean || savingProfile) return;
    setSavingProfile(true);
    try {
      const res = await apiFetch('/api/auth/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: clean }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '保存昵称失败');
        return;
      }
      setStaffUser(data.user as AuthUser);
      showToast('昵称已更新');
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
      setAvatarError('头像大小不能超过 2MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      setUploadingAvatar(true);
      try {
        const res = await apiFetch('/api/auth/me/avatar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, dataUrl }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAvatarError(data.error || '头像上传失败');
          return;
        }
        setStaffUser(data.user as AuthUser);
        showToast('头像已更新');
      } catch {
        setAvatarError('网络异常，头像上传失败');
      } finally {
        setUploadingAvatar(false);
      }
    };
    reader.readAsDataURL(file);
  };

  // ==================== 0. 会话检测中 ====================
  if (checkingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f7f8fa] text-xs text-slate-500">
        正在加载员工工作台...
      </div>
    );
  }

  // ==================== 1. 手机端员工登录页（月牙白，无管理后台链接） ====================
  if (!staffUser) {
    return (
      <div className="min-h-screen bg-[#f7f8fa] flex flex-col justify-between px-4 py-8 pb-[max(2rem,env(safe-area-inset-bottom))] text-slate-900">
        <div className="max-w-md w-full mx-auto pt-4 text-center space-y-1">
          <div className="text-lg font-bold tracking-tight text-slate-900">
            金狮TikTok采集系统
          </div>
          <div className="text-xs text-slate-500">经纪人员工手机工作台</div>
        </div>

        <div className="max-w-md w-full mx-auto bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-xs">
          <div className="space-y-1">
            <h1 className="text-base font-bold text-slate-900">员工登录</h1>
            <p className="text-xs text-slate-500">支持手机浏览器直接访问与添加到桌面</p>
          </div>

          {savedLogins.length > 0 && (
            <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500">已保存账号（轻触填充）</div>
              <div className="flex flex-wrap gap-2">
                {savedLogins.map((item) => {
                  const active = item.username.toLowerCase() === username.trim().toLowerCase();
                  return (
                    <button
                      key={item.username}
                      type="button"
                      onClick={() => {
                        setUsername(item.username);
                        setPassword(item.password);
                        setLoginError(null);
                      }}
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-mono border cursor-pointer ${
                        active
                          ? 'bg-slate-900 border-slate-900 text-white font-semibold'
                          : 'bg-white border-slate-200 text-slate-700'
                      }`}
                    >
                      {item.displayName && item.displayName !== item.username
                        ? `${item.displayName}`
                        : item.username}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {loginError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{loginError}</span>
            </div>
          )}

          <form onSubmit={handleStaffLogin} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="staff-user" className="block text-xs font-medium text-slate-700">
                员工账号
              </label>
              <input
                id="staff-user"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="输入员工账号"
                className="w-full min-h-[46px] px-3.5 rounded-xl text-sm font-mono bg-slate-50 border border-slate-200 focus:bg-white focus:border-slate-900 outline-none"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="staff-pwd" className="block text-xs font-medium text-slate-700">
                登录密码
              </label>
              <input
                id="staff-pwd"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                className="w-full min-h-[46px] px-3.5 rounded-xl text-sm font-mono bg-slate-50 border border-slate-200 focus:bg-white focus:border-slate-900 outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loginBusy}
              className="w-full min-h-[48px] rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
            >
              {loginBusy ? '登录中...' : '登录工作台'}
            </button>
          </form>
        </div>

        <p className="max-w-md w-full mx-auto text-center text-[11px] text-slate-400">
          忘记密码或需开通账号，请联系您的主管管理员
        </p>
      </div>
    );
  }

  // ==================== 2. 手机端主工作台（卡片列表 + 底部单手导航） ====================
  const shownName = staffUser.displayName || staffUser.username;
  const avatarInitial = shownName.slice(0, 1).toUpperCase();
  const pendingCount = summary?.pendingFollowCount ?? 0;

  return (
    <div className="min-h-screen bg-[#f7f8fa] text-slate-900 flex flex-col pb-[calc(4.75rem+env(safe-area-inset-bottom))]">
      {/* 精简顶部栏 */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-3.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {staffUser.avatarUrl ? (
            <img
              src={staffUser.avatarUrl}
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
            <div className="text-[11px] text-slate-400 truncate">
              {activeTab === 'tasks'
                ? `待建联 ${pendingCount} · 当前 ${totalItems} 条`
                : activeTab === 'stats'
                ? '进度与操作记录'
                : activeTab === 'notices'
                ? '消息提醒'
                : '个人资料设置'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTab === 'tasks' && (
            <button
              type="button"
              aria-label="筛选条件"
              onClick={() => setShowFilters((v) => !v)}
              className={`min-h-[40px] min-w-[40px] rounded-lg border flex items-center justify-center cursor-pointer ${
                showFilters
                  ? 'bg-slate-900 border-slate-900 text-white'
                  : 'bg-white border-slate-200 text-slate-600'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="刷新"
            onClick={() => {
              void fetchStaffWorkspace();
              if (activeTab === 'stats') void fetchOwnLogs();
            }}
            className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 bg-white text-slate-600 flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingList || loadingLogs ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* 断网/服务异常提示 */}
      {!isOnline && (
        <div className="mx-3 mt-2.5 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>当前手机处于离线状态，请检查移动网络或 Wi-Fi</span>
        </div>
      )}
      {networkError && (
        <div className="mx-3 mt-2.5 px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between gap-2">
          <span>{networkError}</span>
          <button
            type="button"
            onClick={() => void fetchStaffWorkspace()}
            className="px-2.5 py-1 bg-rose-600 text-white rounded-lg text-[11px] shrink-0 cursor-pointer"
          >
            重试
          </button>
        </div>
      )}

      {/* ==================== TAB 1: 主播任务（竖屏卡片列表） ==================== */}
      {activeTab === 'tasks' && (
        <main className="max-w-3xl w-full mx-auto px-3 pt-3 space-y-3 flex-1">
          {showFilters && (
            <section className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2.5">
              <input
                type="search"
                value={draftSearch}
                onChange={(e) => setDraftSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleQuerySubmit();
                }}
                placeholder="搜索主播 ID 或昵称"
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:bg-white focus:border-slate-900 outline-none"
              />
              <div className="grid grid-cols-3 gap-2">
                <div className="relative">
                  <select
                    aria-label="已建联"
                    value={draftContacted}
                    onChange={(e) =>
                      setDraftContacted(e.target.value as 'uncontacted' | 'contacted' | 'all')
                    }
                    className="w-full min-h-[44px] pl-2.5 pr-6 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium appearance-none outline-none"
                  >
                    <option value="uncontacted">未建联</option>
                    <option value="contacted">已建联</option>
                    <option value="all">全部状态</option>
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                </div>
                <div className="relative">
                  <select
                    aria-label="区域"
                    value={draftRegion}
                    onChange={(e) => setDraftRegion(e.target.value)}
                    className="w-full min-h-[44px] pl-2.5 pr-6 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium appearance-none outline-none"
                  >
                    <option value="all">全部区域</option>
                    {availableRegions.map((reg) => (
                      <option key={reg} value={reg}>
                        {reg}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                </div>
                <div className="relative">
                  <select
                    aria-label="国家"
                    value={draftCountry}
                    onChange={(e) => setDraftCountry(e.target.value)}
                    className="w-full min-h-[44px] pl-2.5 pr-6 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium appearance-none outline-none"
                  >
                    <option value="all">全部国家</option>
                    {availableCountries.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                </div>
              </div>
              <button
                type="button"
                onClick={handleQuerySubmit}
                disabled={loadingList}
                className="w-full min-h-[44px] rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {loadingList ? '查询中...' : '筛选查询'}
              </button>
            </section>
          )}

          {/* 卡片列表 */}
          {loadingList && streamers.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">正在加载名下主播名单...</div>
          ) : streamers.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl py-12 px-5 text-center space-y-1.5">
              <div className="text-sm font-semibold text-slate-700">当前筛选下暂无主播</div>
              <div className="text-xs text-slate-400">可切换「已建联 / 区域 / 国家」后重新点击筛选查询</div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {streamers.map((item, idx) => {
                const rowNum = (page - 1) * pageSize + idx + 1;
                const isContacted = Boolean(item.isContacted);
                const isAdvanced = item.inviteQualification === 'advanced_invitable';
                const statusMeta = getDispatchStatusMeta(item.dispatchStatus);
                const tiktokUrl = `https://www.tiktok.com/@${encodeURIComponent(item.streamerUid)}`;
                const uploadTime = formatCompactTime(item.enteredPoolAtText || item.assignedAtText);
                const todayDiamonds = Number(item.todayDiamonds ?? item.coins ?? 0);
                const todayEarnings = Number(item.todayEarnings || 0);
                const isCopied = copiedRowId === item.id;

                return (
                  <article
                    key={item.id}
                    className="bg-white border border-slate-200 rounded-2xl p-3.5 space-y-3 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-mono text-slate-400">#{rowNum}</span>
                          <a
                            href={tiktokUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => void handleContactStreamer(item)}
                            className="text-sm font-bold text-blue-600 hover:underline inline-flex items-center gap-1 break-all"
                          >
                            <span>@{item.streamerUid}</span>
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          </a>
                        </div>
                        <div className="text-xs text-slate-500 truncate">
                          {item.nickname && item.nickname !== item.streamerUid
                            ? `${item.nickname} · `
                            : ''}
                          {item.country || item.region || '未知地区'} · {uploadTime}
                        </div>
                      </div>

                      <span
                        className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                          isContacted
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                        }`}
                      >
                        {isContacted ? '已建联' : '待建联'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 bg-slate-50 rounded-xl px-3 py-2 text-center">
                      <div>
                        <div className="text-[10px] text-slate-400">今日钻石</div>
                        <div className="text-xs font-mono font-bold text-slate-900">
                          {todayDiamonds.toLocaleString()}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">类型 / 状态</div>
                        <div className="text-xs font-semibold text-slate-800 truncate">
                          {isAdvanced ? '进阶' : '普通'} · {statusMeta.label}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">今日收益</div>
                        <div className="text-xs font-mono font-bold text-emerald-700">
                          {todayEarnings > 0 ? `$${todayEarnings.toLocaleString()}` : '-'}
                        </div>
                      </div>
                    </div>

                    {item.staffRemark && (
                      <div className="text-xs text-slate-600 bg-amber-50/70 border border-amber-100 rounded-lg px-2.5 py-1.5">
                        备注：{item.staffRemark}
                      </div>
                    )}

                    {/* ≥44px 单手大按钮操作区 */}
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyStreamerId(item)}
                        className={`min-h-[44px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer border ${
                          isCopied
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white border-slate-200 text-slate-800 active:bg-slate-100'
                        }`}
                      >
                        {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{isCopied ? '已复制' : '复制ID'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyInviteScript(item)}
                        className="min-h-[44px] rounded-xl border border-slate-200 bg-white text-slate-800 active:bg-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <MessageSquareText className="w-3.5 h-3.5" />
                        <span>复制话术</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openStatusSheet(item)}
                        className="min-h-[44px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center cursor-pointer"
                      >
                        更新状态
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* 手机端大按钮分页 */}
          {totalItems > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  第 {page} / {totalPages} 页 · 共 {totalItems} 条
                </span>
                <select
                  aria-label="每页条数"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="h-9 px-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-800"
                >
                  <option value={10}>10条/页</option>
                  <option value={20}>20条/页</option>
                  <option value={50}>50条/页</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[44px] rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="min-h-[44px] rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </main>
      )}

      {/* ==================== TAB 2: 进度统计与个人操作记录 ==================== */}
      {activeTab === 'stats' && (
        <main className="max-w-3xl w-full mx-auto px-3 pt-3 space-y-3 flex-1">
          <section className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {[
              { label: '名下总数', value: summary?.assignedTotal ?? 0, tone: 'text-slate-900' },
              { label: '待建联', value: summary?.pendingFollowCount ?? 0, tone: 'text-rose-600' },
              { label: '邀约中', value: summary?.invitingCount ?? 0, tone: 'text-amber-600' },
              { label: '邀约成功', value: summary?.inviteSuccessCount ?? 0, tone: 'text-emerald-600' },
              { label: '邀约失败', value: summary?.inviteFailedCount ?? 0, tone: 'text-slate-500' },
              {
                label: '成功率',
                value: `${Number(summary?.successRate || 0).toFixed(1)}%`,
                tone: 'text-blue-600',
              },
            ].map((card) => (
              <div
                key={card.label}
                className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center space-y-1"
              >
                <div className="text-xs text-slate-500">{card.label}</div>
                <div className={`text-xl font-bold font-mono tabular-nums ${card.tone}`}>
                  {card.value}
                </div>
              </div>
            ))}
          </section>

          <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">我的最近操作记录</h2>
              <button
                type="button"
                onClick={() => void fetchOwnLogs()}
                className="text-xs text-blue-600 font-medium cursor-pointer"
              >
                刷新
              </button>
            </div>

            {loadingLogs && logs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">正在加载操作记录...</div>
            ) : logs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">暂无个人操作记录</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <div key={log.id} className="py-2.5 space-y-0.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {formatOperationLabel(log.operationType)}
                        {log.streamerUid ? ` · @${log.streamerUid}` : ''}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        {formatCompactTime(log.createdTimeText)}
                      </span>
                    </div>
                    {log.detail && <div className="text-slate-500">{log.detail}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </main>
      )}

      {/* ==================== TAB 3: 消息提醒 ==================== */}
      {activeTab === 'notices' && (
        <main className="max-w-3xl w-full mx-auto px-3 pt-3 space-y-2.5 flex-1">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1">
            <div className="text-sm font-semibold text-slate-900">待建联任务提醒</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {pendingCount > 0
                ? `您当前名下还有 ${pendingCount} 位主播等待首次建联，建议点击用户名直达 TikTok 联系后及时更新跟进状态。`
                : '当前名下暂无待建联主播，点击右上角刷新可同步最新分配名单。'}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1">
            <div className="text-sm font-semibold text-slate-900">网络与会话状态</div>
            <p className="text-xs text-slate-600">
              {isOnline
                ? '网络连接正常，操作记录与跟进状态将实时同步至服务器。'
                : '当前网络已断开，恢复连接后请刷新页面重试。'}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1">
            <div className="text-sm font-semibold text-slate-900">添加到手机桌面</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              在浏览器菜单中选择「添加到主屏幕」，下次可直接从桌面图标全屏打开员工工作台。
            </p>
          </div>
        </main>
      )}

      {/* ==================== TAB 4: 我的（昵称 + 头像 + 退出） ==================== */}
      {activeTab === 'profile' && (
        <main className="max-w-3xl w-full mx-auto px-3 pt-3 space-y-3 flex-1">
          <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4">
            <div className="flex items-center gap-3.5">
              {staffUser.avatarUrl ? (
                <img
                  src={staffUser.avatarUrl}
                  alt={shownName}
                  className="w-16 h-16 rounded-full object-cover border border-slate-200"
                />
              ) : (
                <div className="w-16 h-16 rounded-full bg-slate-900 text-white text-xl font-bold flex items-center justify-center">
                  {avatarInitial}
                </div>
              )}
              <div className="space-y-1.5">
                <div className="text-sm font-bold text-slate-900">{shownName}</div>
                <div className="text-xs font-mono text-slate-400">@{staffUser.username}</div>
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
                  className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{uploadingAvatar ? '上传中...' : '更换头像'}</span>
                </button>
              </div>
            </div>
            {avatarError && <div className="text-xs text-rose-600">{avatarError}</div>}

            <form onSubmit={handleSaveProfile} className="space-y-3 pt-3 border-t border-slate-100">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">我的昵称</span>
                <input
                  required
                  maxLength={32}
                  value={editNickname}
                  onChange={(e) => setEditNickname(e.target.value)}
                  className="w-full min-h-[46px] px-3 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:bg-white focus:border-slate-900 outline-none"
                />
              </label>
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full min-h-[46px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingProfile ? '保存中...' : '保存昵称'}
              </button>
            </form>
          </section>

          <button
            type="button"
            onClick={handleStaffLogout}
            className="w-full min-h-[48px] rounded-2xl border border-rose-200 bg-white text-rose-600 text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>退出登录</span>
          </button>
        </main>
      )}

      {/* 底部单手拇指导航栏（安全区适配） */}
      <nav
        aria-label="员工移动端导航"
        className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-xs border-t border-slate-200 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="max-w-3xl mx-auto grid grid-cols-4 h-16">
          {[
            { id: 'tasks', label: '主播任务', icon: ClipboardList },
            { id: 'stats', label: '进度记录', icon: BarChart3 },
            { id: 'notices', label: '消息提醒', icon: Bell },
            { id: 'profile', label: '我的', icon: UserCircle2 },
          ].map((navItem) => {
            const Icon = navItem.icon;
            const active = activeTab === navItem.id;
            return (
              <button
                key={navItem.id}
                type="button"
                onClick={() => setActiveTab(navItem.id as MobileTabId)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer relative ${
                  active ? 'text-slate-900 font-semibold' : 'text-slate-400'
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? 'stroke-[2.2]' : 'stroke-[1.7]'}`} />
                <span>{navItem.label}</span>
                {navItem.id === 'notices' && pendingCount > 0 && (
                  <span className="absolute top-2 right-[28%] w-2 h-2 rounded-full bg-rose-500" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* 底部抽屉：更新跟进状态与复制话术 */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center"
          onClick={() => setEditingItem(null)}
        >
          <form
            onSubmit={handleSaveStatusUpdate}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  更新状态 · @{editingItem.streamerUid}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  今日钻石 {Number(editingItem.todayDiamonds ?? editingItem.coins ?? 0).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                aria-label="关闭弹窗"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              {STAFF_EDITABLE_STATUSES.map((opt) => {
                const selected = draftStatus === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraftStatus(opt.value)}
                    className={`w-full min-h-[50px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-3 cursor-pointer ${
                      selected
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className={`text-[11px] mt-0.5 ${selected ? 'text-slate-300' : 'text-slate-500'}`}>
                        {opt.desc}
                      </div>
                    </div>
                    {selected && <Check className="w-4 h-4 shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700">跟进备注（选填）</label>
              <input
                type="text"
                value={draftRemark}
                onChange={(e) => setDraftRemark(e.target.value)}
                placeholder="例如：已私信 / 已发后台常规邀约"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm text-slate-900 outline-none focus:border-slate-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyInviteScript(editingItem)}
                className="min-h-[46px] rounded-xl border border-slate-300 bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <MessageSquareText className="w-4 h-4" />
                <span>复制话术</span>
              </button>
              <button
                type="submit"
                disabled={savingStatus}
                className="min-h-[46px] rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {savingStatus ? '保存中...' : '确认保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 轻量提示 */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-xl shadow-lg whitespace-nowrap"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
