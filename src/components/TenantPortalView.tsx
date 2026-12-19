import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  CreditCard,
  Lock,
  Play,
  Pause,
  Bell,
  LogOut,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { getTenantToken, setTenantToken } from '../authClient';
import type {
  NotificationItem,
  SaasPlan,
  SaasTenantSummary,
  SubscriptionOrder,
  TaskAuthorizationResult,
  TenantDeviceItem,
  TenantTaskItem,
} from '../saasTypes';

type TenantTab = 'subscription' | 'tasks' | 'renew' | 'security' | 'notifications';

interface TenantPortalViewProps {
  onBackToAdmin: () => void;
}

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

export const TenantPortalView: React.FC<TenantPortalViewProps> = ({ onBackToAdmin }) => {
  const [token, setTokenState] = useState<string>(() => getTenantToken());
  const [tenant, setTenant] = useState<SaasTenantSummary | null>(null);
  const [authInfo, setAuthInfo] = useState<TaskAuthorizationResult | null>(null);
  const [tab, setTab] = useState<TenantTab>('subscription');

  // Login form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<{ code?: string; message: string } | null>(null);

  // Portal data
  const [plans, setPlans] = useState<SaasPlan[]>([]);
  const [orders, setOrders] = useState<SubscriptionOrder[]>([]);
  const [devices, setDevices] = useState<TenantDeviceItem[]>([]);
  const [tasks, setTasks] = useState<TenantTaskItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  // Forms
  const [newTaskName, setNewTaskName] = useState('TikLeap 今日榜采集');
  const [newTaskMinDiamonds, setNewTaskMinDiamonds] = useState('1000');
  const [renewPlanId, setRenewPlanId] = useState(0);
  const [renewMonths, setRenewMonths] = useState(1);
  const [renewProof, setRenewProof] = useState('');
  const [renewMethod, setRenewMethod] = useState('bank_transfer');
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  };

  const tenantFetch = useCallback(async (url: string, init?: RequestInit) => {
    const t = getTenantToken();
    const headers = new Headers(init?.headers || undefined);
    if (t) headers.set('Authorization', `Bearer ${t}`);
    const res = await fetch(url, { ...init, headers });
    if (res.status === 401) {
      setTenantToken('');
      setTokenState('');
      setTenant(null);
      setLoginError({ message: '会话已失效或被强制下线，请重新登录' });
    }
    return res;
  }, []);

  const loadPortalData = useCallback(async () => {
    if (!getTenantToken()) return;
    const [subRes, planRes, devRes, taskRes, notifRes] = await Promise.all([
      tenantFetch('/api/tenant/subscription/status'),
      tenantFetch('/api/tenant/plans'),
      tenantFetch('/api/tenant/devices'),
      tenantFetch('/api/tenant/tasks'),
      tenantFetch('/api/tenant/notifications'),
    ]);
    if (subRes.ok) {
      const d = await subRes.json();
      setTenant(d.tenant);
      setAuthInfo(d.authorization);
      setOrders(d.orders || []);
    }
    if (planRes.ok) {
      const pList = ((await planRes.json()).items || []) as SaasPlan[];
      setPlans(pList);
      setRenewPlanId((prev) => prev || pList[0]?.id || 0);
    }
    if (devRes.ok) setDevices(((await devRes.json()).items || []) as TenantDeviceItem[]);
    if (taskRes.ok) setTasks(((await taskRes.json()).items || []) as TenantTaskItem[]);
    if (notifRes.ok) setNotifications(((await notifRes.json()).items || []) as NotificationItem[]);
  }, [tenantFetch]);

  useEffect(() => {
    if (token) {
      void loadPortalData();
      const timer = setInterval(() => {
        void loadPortalData();
      }, 45000);
      return () => clearInterval(timer);
    }
  }, [token, loadPortalData]);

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
      setTenant(data.tenant);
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
  };

  const handleStartTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await tenantFetch('/api/tenant/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskName: newTaskName,
        targetRegion: 'https://www.tikleap.com',
        minTodayDiamonds: Number(newTaskMinDiamonds) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '启动失败');
      await loadPortalData();
      return;
    }
    showToast('已启动采集任务');
    await loadPortalData();
  };

  const handleToggleTask = async (task: TenantTaskItem, status: 'running' | 'paused' | 'stopped') => {
    const res = await tenantFetch(`/api/tenant/tasks/${task.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '操作失败');
      return;
    }
    await loadPortalData();
  };

  const handleSubmitRenewal = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await tenantFetch('/api/tenant/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: renewPlanId,
        durationMonths: renewMonths,
        paymentMethod: renewMethod,
        proofRef: renewProof,
        remark: '子后台提交续费申请',
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '提交失败');
      return;
    }
    setRenewProof('');
    showToast('续费申请已提交，等待平台总后台审核确认');
    await loadPortalData();
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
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
    showToast('密码已更新');
  };

  const handleRevokeDevice = async (deviceId: string) => {
    const res = await tenantFetch(`/api/tenant/devices/${encodeURIComponent(deviceId)}/revoke`, { method: 'POST' });
    if (res.ok) {
      showToast('已解绑设备');
      await loadPortalData();
    }
  };

  const handleMarkRead = async (id: number) => {
    await tenantFetch(`/api/tenant/notifications/${id}/read`, { method: 'POST' });
    await loadPortalData();
  };

  // ==================== 1. 未登录态：子后台登录页 ====================
  if (!token || !tenant) {
    return (
      <div className="min-h-screen bg-[#f7f8fa] flex flex-col items-center justify-center p-4 text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-base font-semibold text-slate-900">子后台 · 客户授权中心</h1>
              <p className="text-xs text-slate-500 mt-0.5">请使用平台开通的付费账号登录</p>
            </div>
            <button
              type="button"
              onClick={onBackToAdmin}
              className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              返回总后台
            </button>
          </div>

          {loginError && (
            <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-xs text-rose-700 space-y-0.5">
              <div className="font-semibold">
                {loginError.code === 'ERR_TENANT_EXPIRED'
                  ? '订阅已到期，请联系平台续费'
                  : loginError.code === 'ERR_CREDENTIAL_CLEARED'
                  ? '账号凭证已清零，请重新开通'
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
                className="w-full h-10 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-3 font-mono outline-none"
                placeholder="输入子后台账号"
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
                className="w-full h-10 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-3 font-mono outline-none"
                placeholder="输入登录密码"
              />
            </label>
            <button
              type="submit"
              disabled={loginLoading}
              className="w-full h-10 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-lg cursor-pointer disabled:opacity-50"
            >
              {loginLoading ? '验证中...' : '登录子后台'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ==================== 2. 到期提示页 ====================
  const isExpired = tenant.status === 'EXPIRED' || tenant.status === 'PENDING_REPROVISION';
  const unreadCount = notifications.filter((n) => n.status === 'unread').length;

  return (
    <div className="min-h-screen bg-[#f7f8fa] text-slate-900 flex flex-col">
      <header className="h-14 bg-white border-b border-slate-200 px-5 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold text-slate-900 truncate">{tenant.tenantName}</span>
          <span className="text-xs font-mono text-slate-400">@{tenant.username}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs">
          <button type="button" onClick={() => void loadPortalData()} className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"><RefreshCw className="w-4 h-4" /></button>
          <button type="button" onClick={handleLogout} className="px-3 py-1.5 border border-slate-200 rounded-lg text-slate-600 hover:text-rose-600 inline-flex items-center gap-1 cursor-pointer">
            <LogOut className="w-3.5 h-3.5" />
            <span>退出</span>
          </button>
        </div>
      </header>

      <div className="max-w-5xl w-full mx-auto p-4 lg:p-6 space-y-5 flex-1">
        {isExpired && (
          <section className="bg-rose-50 border border-rose-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-rose-900">订阅已到期 · 任务已冻结</div>
                <p className="text-xs text-rose-700">
                  您的账号当前无法启动采集任务或执行油猴自动化，请联系平台总后台续费或在下方提交续费申请。
                </p>
              </div>
            </div>
            <button type="button" onClick={() => setTab('renew')} className="px-4 py-2 text-xs font-medium bg-rose-600 text-white rounded-lg cursor-pointer">
              立即续费申请
            </button>
          </section>
        )}

        <nav className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1.5 text-xs">
          {[
            { id: 'subscription', label: '订阅状态', icon: ShieldCheck },
            { id: 'tasks', label: '采集任务', icon: Play },
            { id: 'renew', label: '续费申请', icon: CreditCard },
            { id: 'security', label: '账号安全', icon: Lock },
            { id: 'notifications', label: `消息通知${unreadCount > 0 ? ` (${unreadCount})` : ''}`, icon: Bell },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as TenantTab)}
                className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 订阅状态 */}
        {tab === 'subscription' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4">
                <div className="text-xs text-slate-500">当前套餐</div>
                <div className="mt-1 text-base font-semibold text-slate-900">{tenant.planName}</div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">剩余天数</div>
                <div className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${tenant.remainingDays <= 3 ? 'text-rose-600' : 'text-emerald-600'}`}>
                  {tenant.remainingDays} 天
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">今日用量</div>
                <div className="mt-1 text-lg font-semibold font-mono tabular-nums">
                  {tenant.todayCollectedCount} / {tenant.planLimits?.dailyLimit ?? 0}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">本月用量</div>
                <div className="mt-1 text-lg font-semibold font-mono tabular-nums">
                  {tenant.monthCollectedCount} / {tenant.planLimits?.monthlyLimit ?? 0}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 font-mono tabular-nums">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">开始时间：{fmtDate(tenant.startAt)}</div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">到期时间：{fmtDate(tenant.expireAt)}</div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                授权状态：{authInfo?.allowed ? '授权有效' : authInfo?.message || '不可运行'}
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                服务器时间：{authInfo ? fmtDate(authInfo.serverTimeMs) : '-'}
              </div>
            </div>
          </section>
        )}

        {/* 采集任务 */}
        {tab === 'tasks' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            {!authInfo?.allowed && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
                当前无法启动新任务：{authInfo?.message || '授权无效'}（错误码：{authInfo?.code}）
              </div>
            )}
            <form onSubmit={handleStartTask} className="flex flex-wrap items-center gap-2 text-xs">
              <input value={newTaskName} onChange={(e) => setNewTaskName(e.target.value)} placeholder="任务名称" className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 w-52" />
              <input type="number" min={0} value={newTaskMinDiamonds} onChange={(e) => setNewTaskMinDiamonds(e.target.value)} placeholder="最低今日钻石" className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 w-32 font-mono" />
              <button
                type="submit"
                disabled={!authInfo?.allowed}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5" />
                <span>启动采集任务</span>
              </button>
            </form>
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
              {tasks.length === 0 ? (
                <div className="py-8 text-center text-slate-400">暂无采集任务</div>
              ) : (
                tasks.map((task) => (
                  <div key={task.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-900">{task.taskName}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {task.targetRegion} · 最低钻石 {task.minTodayDiamonds} · 状态 {task.status}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {task.status === 'running' ? (
                        <button type="button" onClick={() => void handleToggleTask(task, 'paused')} className="px-2.5 py-1 border border-slate-200 rounded-md inline-flex items-center gap-1 cursor-pointer">
                          <Pause className="w-3 h-3" />暂停
                        </button>
                      ) : (
                        <button type="button" disabled={!authInfo?.allowed} onClick={() => void handleToggleTask(task, 'running')} className="px-2.5 py-1 bg-slate-900 text-white rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-40">
                          <Play className="w-3 h-3" />启动
                        </button>
                      )}
                      <button type="button" onClick={() => void handleToggleTask(task, 'stopped')} className="px-2.5 py-1 text-rose-600 hover:underline cursor-pointer">停止</button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* 续费申请 */}
        {tab === 'renew' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
            <h2 className="text-sm font-semibold text-slate-900">提交续费申请</h2>
            <form onSubmit={handleSubmitRenewal} className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
              <select value={renewPlanId} onChange={(e) => setRenewPlanId(Number(e.target.value))} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name} · ¥{p.price} / {p.durationMonths}月</option>)}
              </select>
              <input type="number" min={1} value={renewMonths} onChange={(e) => setRenewMonths(Number(e.target.value))} placeholder="续费月数" className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <select value={renewMethod} onChange={(e) => setRenewMethod(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                <option value="bank_transfer">对公转账</option>
                <option value="usdt">USDT</option>
                <option value="alipay">支付宝</option>
                <option value="wechat">微信</option>
              </select>
              <input required value={renewProof} onChange={(e) => setRenewProof(e.target.value)} placeholder="付款凭证号/转账备注（勿填银行卡密码）" className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <button type="submit" className="sm:col-span-2 py-2 bg-slate-900 text-white font-medium rounded-lg cursor-pointer">提交续费申请</button>
            </form>
            <div className="border-t border-slate-100 pt-4 space-y-2">
              <div className="font-semibold text-slate-800">历史订单</div>
              {orders.length === 0 ? (
                <div className="text-slate-400">暂无订单</div>
              ) : (
                orders.map((o) => (
                  <div key={o.id} className="flex flex-wrap justify-between border border-slate-200 rounded-lg px-3 py-2 font-mono tabular-nums">
                    <span>{o.orderNo} · {o.planName}</span>
                    <span>¥{o.amount} · {o.paymentStatus}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* 账号安全 */}
        {tab === 'security' && (
          <section className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <form onSubmit={handleChangePassword} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">修改登录密码</h2>
              <input required type="password" value={oldPwd} onChange={(e) => setOldPwd(e.target.value)} placeholder="当前原密码" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono" />
              <input required type="password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} placeholder="新密码 (≥6位)" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono" />
              <button type="submit" className="px-4 py-2 bg-slate-900 text-white font-medium rounded-lg cursor-pointer">更新密码</button>
            </form>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">已绑定设备 ({devices.filter((d) => d.status === 'active').length}/{tenant.planLimits?.maxDevices ?? 1})</h2>
              <div className="divide-y divide-slate-100">
                {devices.length === 0 ? (
                  <div className="py-4 text-slate-400">暂无已绑定设备</div>
                ) : (
                  devices.map((d) => (
                    <div key={d.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">{d.deviceName || d.deviceId}</div>
                        <div className="text-[11px] font-mono text-slate-400">{d.status} · {fmtDate(d.lastSeenAt)}</div>
                      </div>
                      {d.status === 'active' && (
                        <button type="button" onClick={() => void handleRevokeDevice(d.deviceId)} className="text-rose-600 hover:underline cursor-pointer shrink-0">解绑</button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        )}

        {/* 消息通知 */}
        {tab === 'notifications' && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-slate-900">消息与到期提醒</h2>
            {notifications.length === 0 ? (
              <div className="py-8 text-center text-slate-400">暂无通知消息</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {notifications.map((n) => (
                  <div key={n.id} className="py-3 flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className={`font-medium ${n.status === 'unread' ? 'text-slate-900' : 'text-slate-500'}`}>{n.title}</div>
                      <div className="text-slate-600">{n.content}</div>
                      <div className="text-[11px] font-mono text-slate-400">{fmtDate(n.createdAt)}</div>
                    </div>
                    {n.status === 'unread' && (
                      <button type="button" onClick={() => void handleMarkRead(n.id)} className="text-blue-600 hover:underline shrink-0 cursor-pointer">标为已读</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {toast && (
        <div role="status" className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};
