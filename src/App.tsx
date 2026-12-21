import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Menu,
  Compass,
  Database,
  ShieldCheck,
  Download,
  LogOut,
} from 'lucide-react';
import type {
  NavTabId,
  CollectorConfig,
  CollectorStats,
  ExternalBridgeStatus,
  WorkbenchSummaryPayload,
  InstallerEdition,
} from './types';
import type { AuthUser } from './dispatchTypes';
import { apiFetch, getAdminToken, setAdminToken } from './authClient';
import { probeBrowserProxyLocation } from './proxyProbe';
import { WorkbenchView } from './components/WorkbenchView';
import { CollectedStreamersView } from './components/CollectedStreamersView';
import { InstallerCenterView } from './components/InstallerCenterView';
import { AdminLoginView } from './components/AdminLoginView';
import { StaffMobilePortal } from './components/StaffMobilePortal';
import { SaasAdminView } from './components/SaasAdminView';
import { TenantPortalView } from './components/TenantPortalView';
import { ProfileView } from './components/ProfileView';
import { useOnlineStatus } from './hooks/usePWAInstall';

const SIDEBAR_NAV_ITEMS: Array<{
  id: NavTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'workbench', label: '外置采集台', icon: Compass },
  { id: 'streamers', label: '主播筛选库', icon: Database },
  { id: 'saas', label: '子账户管理', icon: ShieldCheck },
];

const HEADER_NAV_ITEMS: Array<{ id: NavTabId; label: string }> = [
  { id: 'workbench', label: '外置采集台' },
  { id: 'streamers', label: '主播筛选库' },
  { id: 'saas', label: '子账户管理' },
];

function detectInitialPortalMode(): 'admin' | 'staff' | 'tenant' | 'installer_public' {
  if (typeof window === 'undefined') return 'admin';
  const p = window.location.pathname;
  if (p === '/mobile' || p.startsWith('/mobile/') || p === '/staff' || p.startsWith('/staff/')) {
    return 'staff';
  }
  if (p === '/tenant' || p.startsWith('/tenant/')) return 'tenant';
  if (p === '/installer' || p.startsWith('/installer/')) return 'installer_public';
  const qs = new URLSearchParams(window.location.search);
  const portal = qs.get('portal');
  if (portal === 'staff' || portal === 'mobile') return 'staff';
  if (portal === 'tenant') return 'tenant';
  if (portal === 'installer') return 'installer_public';
  return 'admin';
}

export default function App() {
  const [portalMode, setPortalMode] = useState<'admin' | 'staff' | 'tenant' | 'installer_public'>(() =>
    detectInitialPortalMode()
  );
  const [currentPath, setCurrentPath] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );

  // Edition & Admin auth state
  const [appEdition, setAppEdition] = useState<InstallerEdition>('master');
  const [adminUser, setAdminUser] = useState<AuthUser | null>(null);
  const [checkingAdminAuth, setCheckingAdminAuth] = useState<boolean>(
    () => detectInitialPortalMode() === 'admin'
  );

  // Streamlined Workbench state（总后台默认仅进入子账户管理）
  const [activeTab, setActiveTab] = useState<NavTabId>('saas');
  const isOnline = useOnlineStatus();
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [isCollecting, setIsCollecting] = useState(false);

  const [config, setConfig] = useState<CollectorConfig | null>(null);
  const [stats, setStats] = useState<CollectorStats | null>(null);
  const [verifyQueueLength, setVerifyQueueLength] = useState(0);
  const [pendingVerifyCount, setPendingVerifyCount] = useState(0);
  const [totalStreamersCount, setTotalStreamersCount] = useState(0);
  const [standardInvitableCount, setStandardInvitableCount] = useState(0);
  const [advancedInvitableCount, setAdvancedInvitableCount] = useState(0);
  const [dispatchPoolCount, setDispatchPoolCount] = useState(0);

  const [externalBridge, setExternalBridge] = useState<ExternalBridgeStatus | null>(null);
  const [probingProxy, setProbingProxy] = useState(false);
  const [autoProbedOnce, setAutoProbedOnce] = useState(false);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const togglingCollectingRef = useRef(false);

  const switchPortalMode = useCallback((next: 'admin' | 'staff' | 'tenant' | 'installer_public') => {
    setPortalMode(next);
    if (typeof window !== 'undefined') {
      const targetUrl =
        next === 'staff'
          ? '/mobile'
          : next === 'tenant'
          ? '/tenant'
          : next === 'installer_public'
          ? '/installer'
          : '/';
      if (window.location.pathname !== targetUrl) {
        window.history.pushState({}, '', targetUrl);
      }
      setCurrentPath(targetUrl);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setPortalMode(detectInitialPortalMode());
      setCurrentPath(window.location.pathname);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Detect running edition (/api/edition) and validate admin session
  useEffect(() => {
    if (portalMode !== 'admin') return;
    let cancelled = false;

    const initEditionAndAuth = async () => {
      setCheckingAdminAuth(true);
      try {
        const edRes = await fetch('/api/edition');
        if (edRes.ok) {
          const edData = (await edRes.json()) as { edition?: InstallerEdition };
          if (edData.edition === 'collector') {
            if (!cancelled) {
              setAppEdition('collector');
              setActiveTab('workbench');
              setAdminUser({
                id: 0,
                username: 'collector_local',
                displayName: '独立采集端',
                role: 'admin',
                isActive: true,
              });
              setCheckingAdminAuth(false);
            }
            return;
          }
        }
      } catch {
        // Fallback to master edition check
      }

      if (cancelled) return;
      setAppEdition('master');

      const token = getAdminToken();
      if (!token) {
        setAdminUser(null);
        setCheckingAdminAuth(false);
        return;
      }

      try {
        const res = await fetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401 || res.status === 403) {
          if (!cancelled) {
            setAdminToken('');
            setAdminUser(null);
          }
          return;
        }
        if (!res.ok) {
          // Transient 5xx during restart: preserve saved token and keep session error recoverable
          if (!cancelled) {
            setLoadError('后台服务正在重启或暂时不可用，已保留您的登录状态，请点击重试');
          }
          return;
        }
        const data = await res.json();
        if (data.user?.role !== 'admin') {
          if (!cancelled) {
            setAdminToken('');
            setAdminUser(null);
          }
          return;
        }
        if (!cancelled) {
          setAdminUser(data.user as AuthUser);
          setActiveTab('saas');
        }
      } catch {
        // Network error / offline: preserve saved adminToken so login is not wiped
        if (!cancelled) {
          setLoadError('网络连接暂时中断，已保留您的登录凭证，请检查网络后重试');
        }
      } finally {
        if (!cancelled) {
          setCheckingAdminAuth(false);
        }
      }
    };

    void initEditionAndAuth();
    return () => {
      cancelled = true;
    };
  }, [portalMode]);

  useEffect(() => {
    const handleUnauthorized = () => {
      if (appEdition === 'collector') return;
      setAdminToken('');
      setAdminUser(null);
      setIsCollecting(false);
    };
    window.addEventListener('xj-admin-unauthorized', handleUnauthorized);
    return () => window.removeEventListener('xj-admin-unauthorized', handleUnauthorized);
  }, [appEdition]);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToastMessage(null), 3400);
    return () => clearTimeout(t);
  }, [toastMessage]);

  const fetchSummary = useCallback(async () => {
    if (!adminUser || portalMode !== 'admin') return;
    try {
      const res = await apiFetch('/api/workbench/summary');
      if (res.status === 401 || res.status === 403) return;
      if (!res.ok) throw new Error('无法连接采集与分配后台服务');
      const data = (await res.json()) as WorkbenchSummaryPayload;
      if (typeof data.isCollecting === 'boolean') {
        setIsCollecting(data.isCollecting);
      }
      setConfig(data.config);
      setStats(data.stats);
      setVerifyQueueLength(data.verifyQueueLength || 0);
      setPendingVerifyCount(data.pendingVerifyCount || 0);
      setTotalStreamersCount(data.totalStreamersCount || 0);
      setStandardInvitableCount(data.standardInvitableCount || 0);
      setAdvancedInvitableCount(data.advancedInvitableCount || 0);
      setDispatchPoolCount(data.dispatchPoolCount || 0);
      setExternalBridge(data.externalBridge || null);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '初始化失败');
    }
  }, [adminUser, portalMode]);

  useEffect(() => {
    if (adminUser && portalMode === 'admin' && appEdition === 'collector') {
      void fetchSummary();
    }
  }, [adminUser, portalMode, appEdition, fetchSummary]);

  // Lightweight summary polling: only for collector edition
  useEffect(() => {
    if (!adminUser || portalMode !== 'admin' || appEdition !== 'collector') return;
    const intervalMs = isCollecting || verifyQueueLength > 0 ? 3000 : 12000;
    const timer = setInterval(() => {
      void fetchSummary();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [adminUser, portalMode, appEdition, isCollecting, verifyQueueLength, fetchSummary]);

  const handleAdminLogout = async () => {
    const token = getAdminToken();
    setIsCollecting(false);
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
    setAdminToken('');
    setAdminUser(null);
  };

  const handleDetectPcLocation = useCallback(
    async (silent = false): Promise<boolean> => {
      setProbingProxy(true);
      try {
        const probe = await probeBrowserProxyLocation();
        const res = await apiFetch('/api/location/client-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(probe),
        });
        const data = await res.json();
        if (!res.ok) {
          if (!silent) notify(data.error || '电脑代理定位校准失败');
          return false;
        }
        if (data.config) setConfig(data.config);
        await fetchSummary();
        if (!silent) {
          notify(`已校准电脑代理定位: ${probe.countryCode} (${probe.ip})`);
        }
        return true;
      } catch (err) {
        if (!silent) {
          notify(
            err instanceof Error
              ? err.message
              : '未能直连读取电脑代理出口 IP，请检查电脑代理网络连接'
          );
        }
        return false;
      } finally {
        setProbingProxy(false);
      }
    },
    [notify, fetchSummary]
  );

  // Auto-probe PC browser proxy location only in standalone collector edition
  useEffect(() => {
    if (
      appEdition === 'collector' &&
      !autoProbedOnce &&
      adminUser &&
      portalMode === 'admin' &&
      config &&
      config.proxyVerifySource !== 'browser_direct'
    ) {
      setAutoProbedOnce(true);
      void handleDetectPcLocation(true);
    }
  }, [appEdition, autoProbedOnce, adminUser, portalMode, config, handleDetectPcLocation]);

  const handleVerifyBatch = async (ids: string[]) => {
    const res = await apiFetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || '核验入队失败');
      return;
    }
    setVerifyQueueLength(data.verifyQueueLength || 0);
    notify(data.message || '已加入 Live-Backstage 批量查验队列（单批最多30人）');
    void fetchSummary();
  };

  const handleDeleteBatch = async (ids: string[]) => {
    const res = await apiFetch('/api/streamers/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (res.ok) {
      const data = await res.json();
      setTotalStreamersCount(data.totalStreamersCount);
      notify(`已删除 ${data.removed} 条主播记录`);
      void fetchSummary();
    }
  };

  const handleImportHandles = async (
    handles: string[],
    _probeLive: boolean,
    source = '手动导入'
  ) => {
    const res = await apiFetch('/api/streamers/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handles, source }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || '导入主播失败');
      return;
    }
    setStats(data.stats);
    setVerifyQueueLength(data.verifyQueueLength || 0);
    setTotalStreamersCount(data.totalStreamersCount);
    notify(`已导入 ${data.importedCount} 名主播`);
    void fetchSummary();
  };

  const handleToggleCollecting = async () => {
    if (togglingCollectingRef.current) return;
    togglingCollectingRef.current = true;
    try {
      const next = !isCollecting;
      if (next) {
        const ok = await handleDetectPcLocation(true);
        if (!ok) {
          notify('未能读取到电脑真实代理出口 IP，请先校准电脑代理后再启动采集');
          return;
        }
      }

      const res = await apiFetch('/api/collector/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data?.error || '切换采集状态失败');
        await fetchSummary();
        return;
      }

      setIsCollecting(Boolean(data.isCollecting));
      if (data.config) setConfig(data.config);
      notify(
        next
          ? '已启动采集与查验同步（外置 Chrome 合格常规邀请 / 进阶邀请自动入池）'
          : '已暂停采集查验'
      );
    } catch {
      notify('网络异常，切换采集状态失败，请稍后重试');
    } finally {
      togglingCollectingRef.current = false;
    }
  };

  const handleUpdateMinCoins = async (minCoins: number) => {
    const cleanMin = Math.max(0, Math.floor(Number(minCoins) || 0));
    const res = await apiFetch('/api/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minCoins: cleanMin }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || '更新最低金币筛选失败');
      return;
    }
    if (data.config) setConfig(data.config);
    if (typeof data.totalStreamersCount === 'number') {
      setTotalStreamersCount(data.totalStreamersCount);
    }
    if (typeof data.pendingVerifyCount === 'number') {
      setPendingVerifyCount(data.pendingVerifyCount);
    }
    await fetchSummary();
    const purged = Number(data.purgedByCoinsCount || 0);
    notify(
      cleanMin > 0
        ? `已强制生效最低金币 ≥ ${cleanMin}${purged > 0 ? `，已同步清理 ${purged} 条低金币待查验主播` : ''}`
        : '已关闭最低金币筛选（不限金币采集与入队）'
    );
  };

  const handleUnfreezeQueue = async (resume = true) => {
    const res = await apiFetch('/api/external-bridge/unfreeze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resume }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || '解除冻结失败');
      return;
    }
    setIsCollecting(Boolean(data.isCollecting));
    await fetchSummary();
    notify(resume ? '已解除队列冻结并恢复采集查验' : '已解除队列冻结（保持暂停状态）');
  };

  // ==================== 员工手机网页端 (/mobile, /staff) ====================
  if (portalMode === 'staff') {
    return <StaffMobilePortal />;
  }

  // ==================== 子后台业务工作台 (/tenant) ====================
  if (portalMode === 'tenant') {
    return (
      <TenantPortalView
        currentPath={currentPath}
        onNavigateHome={() => switchPortalMode('tenant')}
      />
    );
  }

  // ==================== 免登录独立安装包下载中心 (/installer) ====================
  if (portalMode === 'installer_public') {
    return (
      <div className="min-h-screen bg-[#f7f8fa] text-slate-900">
        <header className="h-14 flex items-center justify-between gap-6 px-6 bg-white border-b border-slate-200">
          <span className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            金狮集团 · 优选传媒
          </span>
          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => switchPortalMode('staff')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              员工手机端
            </button>
            <button
              type="button"
              onClick={() => switchPortalMode('admin')}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              返回管理后台
            </button>
          </div>
        </header>
        <InstallerCenterView installedVersion="61011.5.0" onNotify={notify} />
        {toastMessage && (
          <div
            role="status"
            className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-md shadow-lg max-w-sm"
          >
            {toastMessage}
          </div>
        )}
      </div>
    );
  }

  // ==================== 总管理员后台登录鉴权拦截 ====================
  if (checkingAdminAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f7f8fa] text-xs text-slate-500">
        正在连接系统...
      </div>
    );
  }

  if (!adminUser) {
    return (
      <AdminLoginView
        onLoginSuccess={(user) => setAdminUser(user)}
        onSwitchToStaffPortal={() => switchPortalMode('staff')}
        onSwitchToTenantPortal={() => switchPortalMode('tenant')}
        onSwitchToInstallerPortal={() => switchPortalMode('installer_public')}
      />
    );
  }

  if (loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#f7f8fa] p-6 text-center space-y-3">
        <h1 className="text-base font-semibold text-slate-900">服务连接异常</h1>
        <p className="text-xs text-slate-500">{loadError}</p>
        <button
          type="button"
          onClick={fetchSummary}
          className="px-4 py-2 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
        >
          重试连接
        </button>
      </div>
    );
  }

  if (appEdition === 'collector' && (!config || !stats)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f7f8fa] text-xs text-slate-500">
        正在加载采集工作台...
      </div>
    );
  }

  const isMasterMode = appEdition === 'master';
  const visibleSidebarItems = isMasterMode
    ? SIDEBAR_NAV_ITEMS.filter((item) => item.id === 'saas')
    : SIDEBAR_NAV_ITEMS.filter((item) => item.id !== 'saas');

  const visibleHeaderItems = isMasterMode
    ? HEADER_NAV_ITEMS.filter((item) => item.id === 'saas')
    : HEADER_NAV_ITEMS.filter((item) => item.id !== 'saas');

  return (
    <div className="min-h-screen flex flex-col bg-[#f7f8fa] text-slate-900">
      {/* 精简顶部导航栏 (三区布局) */}
      <header className="h-14 flex items-center justify-between gap-8 px-5 bg-white border-b border-slate-200 shrink-0">
        <a
          href={isMasterMode ? '#saas' : '#workbench'}
          onClick={(e) => {
            e.preventDefault();
            setActiveTab(isMasterMode ? 'saas' : 'workbench');
          }}
          className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          {isMasterMode ? '金狮优选传媒 · 总后台' : '金狮优选传媒 · 采集端'}
        </a>

        <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-500">
          {visibleHeaderItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                  isActive
                    ? 'text-slate-900 font-semibold border-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {isMasterMode ? (
            <button
              type="button"
              onClick={handleAdminLogout}
              className="px-4 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              退出登录
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleCollecting}
              className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isCollecting
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {isCollecting ? '采集中 · 暂停' : '启动采集'}
            </button>
          )}
        </div>
      </header>

      {/* 主工作区 */}
      <div className="flex flex-1 min-h-0">
        <aside
          className={`${
            sidebarExpanded ? 'w-44' : 'w-13'
          } bg-[#fafbfd] border-r border-slate-200 flex flex-col shrink-0 select-none transition-all duration-150`}
        >
          <div className="p-2.5 border-b border-slate-200/80">
            <button
              type="button"
              onClick={() => setSidebarExpanded((prev) => !prev)}
              aria-label="展开或收起导航栏"
              className="w-8 h-8 rounded-md flex items-center justify-center bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>

          <nav className="flex-1 p-2 space-y-0.5">
            {visibleSidebarItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  title={!sidebarExpanded ? item.label : undefined}
                  className={`w-full h-9 px-2.5 rounded-md flex items-center gap-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-900 text-white font-medium'
                      : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`}
                  />
                  {sidebarExpanded && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </nav>

          {/* 底部操作（总后台仅保留退出登录，移除所有业务入口） */}
          <div className="border-t border-slate-200/80 p-2 space-y-0.5">
            {!isMasterMode && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('profile')}
                  title={!sidebarExpanded ? `个人资料 (${adminUser.displayName})` : undefined}
                  className={`w-full h-10 px-2 rounded-md flex items-center gap-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap ${
                    activeTab === 'profile'
                      ? 'bg-slate-900 text-white font-medium'
                      : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-900'
                  }`}
                >
                  <span className="w-6 h-6 rounded-full overflow-hidden bg-slate-200 border border-slate-300/70 flex items-center justify-center shrink-0 text-[11px] font-semibold text-slate-600">
                    {adminUser.avatarUrl ? (
                      <img
                        src={adminUser.avatarUrl}
                        alt={adminUser.displayName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      (adminUser.displayName || adminUser.username || 'U').slice(0, 1).toUpperCase()
                    )}
                  </span>
                  {sidebarExpanded && (
                    <span className="truncate">{adminUser.displayName || adminUser.username}</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('installer')}
                  title={!sidebarExpanded ? '软件安装包' : undefined}
                  className={`w-full h-9 px-2.5 rounded-md flex items-center gap-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap ${
                    activeTab === 'installer'
                      ? 'bg-slate-900 text-white font-medium'
                      : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                  }`}
                >
                  <Download className={`w-4 h-4 shrink-0 ${activeTab === 'installer' ? 'text-white' : 'text-slate-500'}`} />
                  {sidebarExpanded && <span className="truncate">软件安装包</span>}
                </button>
              </>
            )}

            {isMasterMode && (
              <button
                type="button"
                onClick={handleAdminLogout}
                title={!sidebarExpanded ? '退出管理后台' : undefined}
                className="w-full h-9 px-2.5 rounded-md flex items-center gap-2.5 text-xs text-slate-500 hover:bg-rose-50 hover:text-rose-600 transition-colors cursor-pointer whitespace-nowrap"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                {sidebarExpanded && <span className="truncate">退出登录</span>}
              </button>
            )}
          </div>
        </aside>

        <main className="flex-1 min-w-0 overflow-y-auto bg-[#f7f8fa]">
          {!isMasterMode && activeTab === 'workbench' && config && (
            <WorkbenchView
              config={config}
              totalStreamersCount={totalStreamersCount}
              pendingVerifyCount={pendingVerifyCount}
              standardInvitableCount={standardInvitableCount}
              advancedInvitableCount={advancedInvitableCount}
              dispatchPoolCount={dispatchPoolCount}
              isCollecting={isCollecting}
              externalBridge={externalBridge}
              probingProxy={probingProxy}
              isMasterEdition={false}
              onToggleCollecting={handleToggleCollecting}
              onDetectPcLocation={() => handleDetectPcLocation(false)}
              onUpdateMinCoins={handleUpdateMinCoins}
              onUnfreezeQueue={handleUnfreezeQueue}
              onRefreshSummary={fetchSummary}
              onNavigateTab={setActiveTab}
              onNotify={notify}
            />
          )}

          {!isMasterMode && activeTab === 'streamers' && (
            <CollectedStreamersView
              totalStreamersHint={totalStreamersCount}
              verifyQueueLength={verifyQueueLength}
              onVerifySelected={handleVerifyBatch}
              onDeleteSelected={handleDeleteBatch}
              onImportHandles={handleImportHandles}
              onNotify={notify}
            />
          )}

          {isMasterMode && (
            <SaasAdminView
              onNotify={notify}
              onOpenTenantPortal={() => switchPortalMode('tenant')}
            />
          )}

          {!isMasterMode && activeTab === 'installer' && config && (
            <InstallerCenterView
              installedVersion={config.installedVersion}
              onNotify={notify}
            />
          )}

          {!isMasterMode && activeTab === 'profile' && (
            <ProfileView
              user={adminUser}
              isMasterEdition={false}
              onUserUpdated={(next) => setAdminUser(next)}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {!isOnline && (
        <div
          role="status"
          className="fixed bottom-5 left-5 z-50 bg-amber-600 text-white text-xs font-medium px-3.5 py-2 rounded-md shadow-lg"
        >
          离线模式 — 网络连接已断开，当前显示本地缓存界面
        </div>
      )}

      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-md shadow-lg max-w-sm"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
