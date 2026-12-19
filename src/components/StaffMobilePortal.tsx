import React, { useState, useEffect, useCallback } from 'react';
import {
  User,
  Menu,
  RefreshCw,
  LogOut,
  Copy,
  Check,
  MessageSquareText,
  X,
  Smartphone,
  ChevronDown,
} from 'lucide-react';
import type {
  AuthUser,
  DispatchStatusCode,
  PoolStreamerItem,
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

interface StaffMobilePortalProps {
  onBackToAdminConsole?: () => void;
}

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
  // Convert "2026-11-28 18:49:12" or "2026-11-28 18:49" -> "11-28 18:49"
  const m = s.match(/(\d{2}-\d{2}\s+\d{2}:\d{2})/);
  if (m) return m[1];
  return s.slice(0, 16);
}

function getPaginationTokens(current: number, total: number): Array<number | '...'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const tokens: Array<number | '...'> = [1];
  const start = Math.max(2, current - 2);
  const end = Math.min(total - 1, current + 2);
  if (start > 2) tokens.push('...');
  for (let i = start; i <= end; i += 1) {
    tokens.push(i);
  }
  if (end < total - 1) tokens.push('...');
  tokens.push(total);
  return tokens;
}

export const StaffMobilePortal: React.FC<StaffMobilePortalProps> = ({
  onBackToAdminConsole,
}) => {
  const [staffUser, setStaffUser] = useState<AuthUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  // Login Form (auto-populated & permanently saved on every login)
  const [savedLogins, setSavedLogins] = useState<SavedLoginProfile[]>(() => getSavedStaffLogins());
  const [username, setUsername] = useState(() => {
    const list = getSavedStaffLogins();
    return list[0]?.username || '';
  });
  const [password, setPassword] = useState(() => {
    const list = getSavedStaffLogins();
    return list[0]?.password || '';
  });
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Workspace Data & Facets
  const [summary, setSummary] = useState<StaffPersonalSummary | null>(null);
  const [streamers, setStreamers] = useState<PoolStreamerItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [availableRegions, setAvailableRegions] = useState<string[]>([]);
  const [availableCountries, setAvailableCountries] = useState<string[]>([]);

  // Draft Filter Controls (Committed when clicking 「查询」)
  const [draftContacted, setDraftContacted] = useState<'uncontacted' | 'contacted' | 'all'>(
    'uncontacted'
  );
  const [draftRegion, setDraftRegion] = useState<string>('all');
  const [draftCountry, setDraftCountry] = useState<string>('all');

  // Active Applied Filters
  const [appliedContacted, setAppliedContacted] = useState<'uncontacted' | 'contacted' | 'all'>(
    'uncontacted'
  );
  const [appliedRegion, setAppliedRegion] = useState<string>('all');
  const [appliedCountry, setAppliedCountry] = useState<string>('all');

  const [loadingList, setLoadingList] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedRowId, setCopiedRowId] = useState<number | null>(null);

  // Top Header Popovers
  const [showUserPopover, setShowUserPopover] = useState(false);
  const [showMenuPopover, setShowMenuPopover] = useState(false);

  // Bottom Sheet Status Editor
  const [editingItem, setEditingItem] = useState<PoolStreamerItem | null>(null);
  const [draftStatus, setDraftStatus] = useState<DispatchStatusCode>('inviting');
  const [draftRemark, setDraftRemark] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchStaffWorkspace = useCallback(
    async (opts?: {
      targetPage?: number;
      targetPageSize?: number;
      contacted?: 'uncontacted' | 'contacted' | 'all';
      region?: string;
      country?: string;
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

      setLoadingList(true);
      try {
        const qs = new URLSearchParams({
          contacted: nextContacted,
          region: nextRegion,
          country: nextCountry,
          page: String(nextPage),
          pageSize: String(nextPageSize),
        });
        const res = await apiFetch(`/api/staff/bootstrap?${qs.toString()}`);
        if (res.status === 401 || res.status === 403) {
          setStaffToken('');
          setStaffUser(null);
          return;
        }
        if (!res.ok) {
          showToast('服务暂时繁忙，已保留登录状态，请稍后重试');
          return;
        }
        const data = await res.json();
        setStaffUser(data.user);
        setSummary(data.summary);
        setStreamers(data.streamers || []);
        setTotalItems(Number(data.total || 0));
        setPage(Number(data.page || 1));
        setTotalPages(Math.max(1, Number(data.totalPages || 1)));
        if (data.facets?.regions) setAvailableRegions(data.facets.regions);
        if (data.facets?.countries) setAvailableCountries(data.facets.countries);
      } catch {
        showToast('网络连接不稳定，已保留登录状态，请稍后重试');
      } finally {
        setCheckingSession(false);
        setLoadingList(false);
      }
    },
    [page, pageSize, appliedContacted, appliedRegion, appliedCountry, showToast]
  );

  useEffect(() => {
    void fetchStaffWorkspace({
      targetPage: page,
      targetPageSize: pageSize,
      contacted: appliedContacted,
      region: appliedRegion,
      country: appliedCountry,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, appliedContacted, appliedRegion, appliedCountry]);

  useEffect(() => {
    const onUnauthorized = () => {
      setStaffToken('');
      setStaffUser(null);
    };
    window.addEventListener('xj-staff-unauthorized', onUnauthorized);
    return () => window.removeEventListener('xj-staff-unauthorized', onUnauthorized);
  }, []);

  const handleSelectSavedLogin = (profile: SavedLoginProfile) => {
    setUsername(profile.username);
    setPassword(profile.password);
    setLoginError(null);
  };

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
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
      setPage(1);
      await fetchStaffWorkspace({
        targetPage: 1,
        targetPageSize: pageSize,
        contacted: appliedContacted,
        region: appliedRegion,
        country: appliedCountry,
      });
    } catch {
      setLoginError('无法连接服务器，请检查手机网络');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleStaffLogout = async () => {
    setShowUserPopover(false);
    setShowMenuPopover(false);
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getStaffToken()}` },
    }).catch(() => {});
    setStaffToken('');
    setStaffUser(null);
    setStreamers([]);
    setSummary(null);
  };

  // 点击顶部右上角蓝色【查询】按钮：提交筛选条件，过滤掉已建联主播
  const handleQuerySubmit = () => {
    setShowUserPopover(false);
    setShowMenuPopover(false);
    setAppliedContacted(draftContacted);
    setAppliedRegion(draftRegion);
    setAppliedCountry(draftCountry);
    setPage(1);
    void fetchStaffWorkspace({
      targetPage: 1,
      targetPageSize: pageSize,
      contacted: draftContacted,
      region: draftRegion,
      country: draftCountry,
    });
  };

  // 点击主播用户名：直达 TikTok 建联并在当前行立即标记为「已建联」（点击查询后按筛选过滤）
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
      setTimeout(() => setCopiedRowId((prev) => (prev === item.id ? null : prev)), 1600);
      showToast(`已拷贝主播 ID: ${item.streamerUid}`);
    } catch {
      showToast('拷贝失败，请长按用户名复制');
    }
  };

  const handleCopyInviteScript = async (item: PoolStreamerItem) => {
    const template =
      summary?.inviteScriptTemplate ||
      'Hello @{unique_id}! We would love to invite you to join our official TikTok LIVE Agency.';
    const text = renderInviteScript(template, item);
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制邀约话术 (@${item.streamerUid})`);
      apiFetch('/api/staff/log-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationType: 'copy_script',
          streamerUid: item.streamerUid,
          detail: '复制专属邀约话术',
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
    if (!editingItem) return;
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
        if (res.status === 400) {
          void fetchStaffWorkspace();
        }
        return;
      }
      setSummary(data.summary);
      setStreamers((prev) =>
        prev.map((s) => (s.id === editingItem.id ? (data.item as PoolStreamerItem) : s))
      );
      setEditingItem(null);
      showToast(`已更新 ${editingItem.streamerUid} 状态为「${getDispatchStatusMeta(draftStatus).label}」`);
    } finally {
      setSavingStatus(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f4f5f7] text-sm text-slate-600">
        正在加载员工移动端工作台...
      </div>
    );
  }

  // ==================== 1. 独立员工移动端登录页面 ====================
  if (!staffUser) {
    return (
      <div className="min-h-screen bg-[#090a0f] flex flex-col justify-between px-5 py-8 text-slate-100">
        <div className="max-w-md w-full mx-auto pt-4 flex items-center gap-2.5">
          <span className="text-2xl select-none">🦁</span>
          <div className="flex flex-col">
            <span className="text-sm font-extrabold tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#f6e090] via-[#d4af37] to-[#c59b27]">
              金狮集团 · 优选传媒
            </span>
            <span className="text-[10px] font-mono text-[#a89972]">
              GOLDEN LION · 经纪人员工系统
            </span>
          </div>
        </div>

        <div className="max-w-md w-full mx-auto bg-[#0e111a] rounded-2xl border border-[#d4af37]/35 p-6 space-y-5 shadow-2xl">
          <div className="space-y-1.5">
            <h1 className="text-xl font-extrabold tracking-tight text-white">
              经纪人员工登录
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              支持所有手机浏览器及桌面模式访问，每次登录账号密码均自动保存，退出或刷新不清除数据。
            </p>
          </div>

          {savedLogins.length > 0 && (
            <div className="space-y-1.5 bg-[#121622] border border-[#2a2f42] rounded-xl p-3">
              <div className="text-[11px] text-[#a89972]">
                已保存员工账号（点击一键填充）:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {savedLogins.map((item) => {
                  const active = item.username.toLowerCase() === username.trim().toLowerCase();
                  return (
                    <button
                      key={item.username}
                      type="button"
                      onClick={() => handleSelectSavedLogin(item)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#d4af37]/20 border-[#d4af37] text-[#f6e090] font-semibold'
                          : 'bg-[#171c2b] border-slate-700 text-slate-300'
                      }`}
                    >
                      {item.displayName && item.displayName !== item.username
                        ? `${item.displayName} (${item.username})`
                        : item.username}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {loginError && (
            <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-800 text-xs font-medium text-rose-300">
              {loginError}
            </div>
          )}

          <form onSubmit={handleStaffLogin} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="staff-user" className="block text-xs font-semibold text-[#d4af37]">
                员工登录账号
              </label>
              <input
                id="staff-user"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="请输入您的员工账号"
                className="w-full h-12 px-4 rounded-xl text-sm font-mono bg-[#141824] border border-[#333b50] text-[#f6e090] focus:outline-none focus:border-[#d4af37]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="staff-pwd" className="block text-xs font-semibold text-[#d4af37]">
                登录密码
              </label>
              <input
                id="staff-pwd"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入登录密码"
                className="w-full h-12 px-4 rounded-xl text-sm font-mono bg-[#141824] border border-[#333b50] text-[#f6e090] focus:outline-none focus:border-[#d4af37]"
              />
            </div>

            <div className="text-[11px] text-emerald-300/90">
              ✓ 每次登录账号、密码及会话均自动保存
            </div>

            <button
              type="submit"
              disabled={loginBusy}
              className="w-full h-12 rounded-xl bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f3e5ab] hover:brightness-110 active:scale-[0.99] disabled:opacity-50 text-slate-950 text-sm font-bold transition-all cursor-pointer shadow-lg"
            >
              {loginBusy ? '登录中...' : '进入邀约工作台'}
            </button>
          </form>
        </div>

        <div className="max-w-md w-full mx-auto text-center space-y-2 pb-2">
          <p className="text-xs text-[#a89972]">
            如忘记密码或账号无法登录，请联系优选传媒总管理员重置
          </p>
          {onBackToAdminConsole && (
            <button
              type="button"
              onClick={onBackToAdminConsole}
              className="text-xs font-semibold text-[#f6e090] hover:underline cursor-pointer"
            >
              返回总管理后台
            </button>
          )}
        </div>
      </div>
    );
  }

  // ==================== 2. 员工移动端简洁表格工作台 ====================
  const startEntry = totalItems === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(totalItems, page * pageSize);
  const paginationTokens = getPaginationTokens(page, totalPages);

  return (
    <div className="min-h-screen bg-[#f5f6f8] text-slate-900 pb-8">
      {/* Dark Compact Top Bar (User & Menu icons) */}
      <header className="sticky top-0 z-30 h-12 bg-[#222429] px-3.5 flex items-center justify-between text-slate-300 shadow-sm">
        <div className="flex items-center gap-4">
          <div className="relative">
            <button
              type="button"
              aria-label="员工信息"
              onClick={() => {
                setShowUserPopover((v) => !v);
                setShowMenuPopover(false);
              }}
              className="w-9 h-9 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
            >
              <User className="w-6 h-6 stroke-[1.5]" />
            </button>

            {showUserPopover && (
              <div className="absolute left-0 top-11 w-64 bg-white border border-slate-200 rounded-lg shadow-xl p-3.5 text-xs text-slate-700 space-y-2.5 z-40">
                <div className="pb-2 border-b border-slate-100">
                  <div className="font-bold text-slate-900">{staffUser.displayName}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    账号: {staffUser.username}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] tabular-nums">
                  <div>
                    <span className="text-slate-500">名下总数:</span>{' '}
                    <strong className="text-slate-900">{summary?.assignedTotal ?? 0}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500">待建联:</span>{' '}
                    <strong className="text-rose-600">{summary?.pendingFollowCount ?? 0}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500">进行中:</span>{' '}
                    <strong className="text-amber-600">{summary?.invitingCount ?? 0}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500">成功数:</span>{' '}
                    <strong className="text-emerald-600">{summary?.inviteSuccessCount ?? 0}</strong>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleStaffLogout}
                  className="w-full h-8 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-label="菜单"
              onClick={() => {
                setShowMenuPopover((v) => !v);
                setShowUserPopover(false);
              }}
              className="w-9 h-9 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
            >
              <Menu className="w-6 h-6 stroke-[1.6]" />
            </button>

            {showMenuPopover && (
              <div className="absolute left-0 top-11 w-44 bg-white border border-slate-200 rounded-lg shadow-xl py-1.5 text-xs text-slate-800 z-40">
                <button
                  type="button"
                  onClick={() => {
                    setShowMenuPopover(false);
                    void fetchStaffWorkspace();
                  }}
                  className="w-full px-3.5 py-2 text-left hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                  <span>刷新列表</span>
                </button>
                <button
                  type="button"
                  onClick={handleStaffLogout}
                  className="w-full px-3.5 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="text-xs font-medium text-slate-300 truncate max-w-[180px]">
          {staffUser.displayName} · 主播名单
        </div>
      </header>

      {/* Filter Bar (已建联 / 区域 / 国家 / 右上角【查询】按钮) */}
      <section className="bg-white border-b border-slate-200 px-3 py-2.5 shadow-2xs">
        <div className="grid grid-cols-12 gap-2 items-end">
          <div className="col-span-3 space-y-1">
            <label
              htmlFor="staff-filter-contacted"
              className="block text-[11px] font-medium text-slate-600"
            >
              已建联
            </label>
            <div className="relative">
              <select
                id="staff-filter-contacted"
                value={draftContacted}
                onChange={(e) =>
                  setDraftContacted(e.target.value as 'uncontacted' | 'contacted' | 'all')
                }
                className="w-full h-9 pl-2.5 pr-6 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 appearance-none focus:outline-none focus:border-blue-600"
              >
                <option value="uncontacted">否</option>
                <option value="contacted">是</option>
                <option value="all">全</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="col-span-3 space-y-1">
            <label
              htmlFor="staff-filter-region"
              className="block text-[11px] font-medium text-slate-600"
            >
              区域
            </label>
            <div className="relative">
              <select
                id="staff-filter-region"
                value={draftRegion}
                onChange={(e) => setDraftRegion(e.target.value)}
                className="w-full h-9 pl-2.5 pr-6 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 appearance-none focus:outline-none focus:border-blue-600"
              >
                <option value="all">全</option>
                {availableRegions.map((reg) => (
                  <option key={reg} value={reg}>
                    {reg}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="col-span-3 space-y-1">
            <label
              htmlFor="staff-filter-country"
              className="block text-[11px] font-medium text-slate-600"
            >
              国家
            </label>
            <div className="relative">
              <select
                id="staff-filter-country"
                value={draftCountry}
                onChange={(e) => setDraftCountry(e.target.value)}
                className="w-full h-9 pl-2.5 pr-6 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 appearance-none focus:outline-none focus:border-blue-600"
              >
                <option value="all">全</option>
                {availableCountries.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="col-span-3 flex justify-end">
            <button
              type="button"
              onClick={handleQuerySubmit}
              className="w-full h-9 rounded-lg bg-[#2563eb] hover:bg-blue-700 active:scale-[0.98] text-white text-xs font-semibold flex items-center justify-center transition-all cursor-pointer shadow-xs whitespace-nowrap"
            >
              {loadingList ? '查询中...' : '查询'}
            </button>
          </div>
        </div>
      </section>

      {/* Main White Card with Page Size, Pagination, and Table */}
      <main className="mt-2 mx-1.5 bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {/* Page Size + Count Summary */}
        <div className="px-3 pt-3 pb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <div className="flex items-center gap-1.5">
            <span>显示</span>
            <div className="relative">
              <select
                aria-label="每页显示条数"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="h-8 pl-2.5 pr-7 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-900 appearance-none focus:outline-none"
              >
                <option value={10}>10</option>
                <option value={30}>30</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
            <span>条数据</span>
          </div>

          <div className="text-[11px] text-slate-500 tabular-nums">
            显示 {totalItems} 个条目中的 {startEntry} 到 {endEntry} 个.
          </div>
        </div>

        {/* Pagination Strip */}
        <div className="px-2 pb-2.5 flex flex-wrap items-center justify-center gap-1 text-xs border-b border-slate-100">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage(1)}
            className="px-2 py-1 text-slate-600 disabled:text-slate-300 cursor-pointer disabled:cursor-default whitespace-nowrap"
          >
            首页
          </button>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-2 py-1 text-slate-600 disabled:text-slate-300 cursor-pointer disabled:cursor-default whitespace-nowrap"
          >
            上一页
          </button>

          {paginationTokens.map((tok, idx) =>
            tok === '...' ? (
              <span key={`dots-${idx}`} className="px-1.5 text-slate-400">
                ...
              </span>
            ) : (
              <button
                key={tok}
                type="button"
                onClick={() => setPage(tok)}
                className={`min-w-[28px] h-7 px-2 rounded-md text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                  page === tok
                    ? 'bg-[#e11d74] text-white font-semibold shadow-2xs'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {tok}
              </button>
            )
          )}

          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="px-2 py-1 text-slate-600 disabled:text-slate-300 cursor-pointer disabled:cursor-default whitespace-nowrap"
          >
            下一页
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage(totalPages)}
            className="px-2 py-1 text-slate-600 disabled:text-slate-300 cursor-pointer disabled:cursor-default whitespace-nowrap"
          >
            尾页
          </button>
        </div>

        {/* High-Density Mobile Table (# / ID / 建联 / 金币 / 区域 / 国家 / 查验 / 上传时间 / 操作) */}
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] sm:text-xs border-collapse">
            <thead>
              <tr className="bg-white border-b border-slate-200 text-slate-500 text-left">
                <th className="py-2 pl-2 pr-1 font-medium whitespace-nowrap">#</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap">ID</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap text-center">建联</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap text-right">今日钻石</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap text-center">区域</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap text-center">国家</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap text-center">查验</th>
                <th className="py-2 px-1 font-medium whitespace-nowrap">上传时间</th>
                <th className="py-2 pl-1 pr-2 font-medium whitespace-nowrap text-center">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {loadingList && streamers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    正在加载名下主播名单...
                  </td>
                </tr>
              ) : streamers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 px-4 text-center text-slate-500 space-y-1">
                    <div className="font-medium text-slate-700">当前筛选条件下暂无主播记录</div>
                    <div className="text-[11px] text-slate-400">
                      可切换「已建联 / 区域 / 国家」筛选后点击右上角「查询」
                    </div>
                  </td>
                </tr>
              ) : (
                streamers.map((item, idx) => {
                  const rowNum = (page - 1) * pageSize + idx + 1;
                  const isContacted = Boolean(item.isContacted);
                  const isAdvanced = item.inviteQualification === 'advanced_invitable';
                  const tiktokUrl = `https://www.tiktok.com/@${encodeURIComponent(item.streamerUid)}`;
                  const regionText = item.region || '-';
                  const countryText =
                    item.country || (item.region ? item.region.replace(/\+$/, '') : '-');
                  const uploadTime = formatCompactTime(
                    item.enteredPoolAtText || item.assignedAtText
                  );
                  const isCopied = copiedRowId === item.id;

                  return (
                    <tr
                      key={item.id}
                      className={idx % 2 === 0 ? 'bg-slate-50/80' : 'bg-white'}
                    >
                      <td className="py-2.5 pl-2 pr-1 text-slate-500 tabular-nums whitespace-nowrap">
                        {rowNum}
                      </td>
                      <td className="py-2.5 px-1 max-w-[110px] truncate">
                        <a
                          href={tiktokUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => void handleContactStreamer(item)}
                          className="text-blue-600 hover:text-blue-800 underline underline-offset-2 font-medium"
                        >
                          {item.streamerUid}
                        </a>
                      </td>
                      <td className="py-2.5 px-1 text-center whitespace-nowrap">
                        {isContacted ? (
                          <span className="text-emerald-600 font-semibold">已建联</span>
                        ) : (
                          <span className="text-rose-600 font-semibold">否</span>
                        )}
                      </td>
                      <td className="py-2.5 px-1 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {Number(item.todayDiamonds ?? item.coins ?? 0).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-1 text-center text-slate-700 whitespace-nowrap">
                        {regionText}
                      </td>
                      <td className="py-2.5 px-1 text-center text-slate-700 whitespace-nowrap">
                        {countryText}
                      </td>
                      <td className="py-2.5 px-1 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openStatusSheet(item)}
                          className={`font-medium underline-offset-2 hover:underline cursor-pointer ${
                            isAdvanced ? 'text-indigo-700 font-semibold' : 'text-slate-700'
                          }`}
                        >
                          {isAdvanced ? '进阶' : '普通'}
                        </button>
                      </td>
                      <td className="py-2.5 px-1 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {uploadTime}
                      </td>
                      <td className="py-2.5 pl-1 pr-2 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleCopyStreamerId(item)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold text-white transition-colors cursor-pointer ${
                            isCopied
                              ? 'bg-emerald-600'
                              : 'bg-[#2563eb] hover:bg-blue-700 active:scale-[0.98]'
                          }`}
                        >
                          {isCopied ? '已拷贝' : '拷贝'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </main>

      {/* Bottom Sheet Drawer for Updating Invitation Status & Copying Script */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center"
          onClick={() => setEditingItem(null)}
        >
          <form
            onSubmit={handleSaveStatusUpdate}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl p-5 pb-7 sm:pb-5 space-y-4 shadow-2xl"
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  跟进状态 · {editingItem.streamerUid}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  查验类型：{editingItem.inviteQualification === 'advanced_invitable' ? '进阶' : '普通'} · 今日钻石 {Number(editingItem.todayDiamonds ?? editingItem.coins ?? 0).toLocaleString()}
                  {Number(editingItem.todayEarnings || 0) > 0 ? ` · 今日收益 $${Number(editingItem.todayEarnings).toLocaleString()}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                aria-label="关闭弹窗"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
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
                    className={`w-full min-h-[48px] px-3.5 py-2 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      selected
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div
                        className={`text-[11px] mt-0.5 ${
                          selected ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {opt.desc}
                      </div>
                    </div>
                    {selected && <Check className="w-4 h-4 shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                跟进备注（选填）
              </label>
              <input
                type="text"
                value={draftRemark}
                onChange={(e) => setDraftRemark(e.target.value)}
                placeholder="例如：已私信 / 已发后台常规邀约"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyInviteScript(editingItem)}
                className="h-11 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <MessageSquareText className="w-3.5 h-3.5" />
                <span>复制邀约话术</span>
              </button>
              <button
                type="submit"
                disabled={savingStatus}
                className="h-11 rounded-xl bg-[#2563eb] hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {savingStatus ? '保存中...' : '确认保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Mobile Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-xl shadow-lg whitespace-nowrap"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
