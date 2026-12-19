import React, { useCallback, useEffect, useState } from 'react';
import {
  Users,
  Package,
  Radio,
  BarChart3,
  Receipt,
  FileText,
  Sliders,
  Plus,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  X,
} from 'lucide-react';
import { apiFetch } from '../authClient';
import type {
  AuditLogItem,
  GlobalCollectionPolicy,
  PaymentMethod,
  PaymentStatus,
  RemoteCommandItem,
  RemoteCommandType,
  SaasPlan,
  SaasTenantSummary,
  SubscriptionOrder,
  TenantStatus,
  UsageRecordItem,
} from '../saasTypes';

type SubTab =
  | 'tenants'
  | 'plans'
  | 'commands'
  | 'usage'
  | 'orders'
  | 'audit'
  | 'policy';

interface SaasAdminViewProps {
  onNotify: (msg: string) => void;
  onOpenTenantPortal: () => void;
}

const STATUS_META: Record<TenantStatus, { label: string; color: string }> = {
  ACTIVE: { label: '正常有效', color: 'text-emerald-600' },
  SUSPENDED: { label: '已暂停', color: 'text-amber-600' },
  EXPIRED: { label: '已到期', color: 'text-rose-600' },
  DISABLED: { label: '已禁用', color: 'text-slate-500' },
  PENDING_REPROVISION: { label: '待重新开通', color: 'text-rose-600' },
};

const CMD_TYPES: Array<{ type: RemoteCommandType; label: string; danger?: boolean }> = [
  { type: 'START', label: '启动' },
  { type: 'PAUSE', label: '暂停' },
  { type: 'STOP', label: '停止' },
  { type: 'KICK', label: '强踢下线', danger: true },
  { type: 'DISABLE', label: '禁用', danger: true },
  { type: 'RESET_TOKEN', label: '重置令牌', danger: true },
  { type: 'CLEAR_CREDENTIALS', label: '清零凭证', danger: true },
];

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

export const SaasAdminView: React.FC<SaasAdminViewProps> = ({
  onNotify,
  onOpenTenantPortal,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('tenants');
  const [loading, setLoading] = useState(false);

  const [tenants, setTenants] = useState<SaasTenantSummary[]>([]);
  const [plans, setPlans] = useState<SaasPlan[]>([]);
  const [commands, setCommands] = useState<RemoteCommandItem[]>([]);
  const [usageList, setUsageList] = useState<UsageRecordItem[]>([]);
  const [orders, setOrders] = useState<SubscriptionOrder[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [policy, setPolicy] = useState<GlobalCollectionPolicy | null>(null);

  const [tenantFilter, setTenantFilter] = useState('ALL');
  const [tenantSearch, setTenantSearch] = useState('');
  const [selectedCmdTenantId, setSelectedCmdTenantId] = useState<number>(0);

  // One-time token display banner
  const [issuedTokenInfo, setIssuedTokenInfo] = useState<{ label: string; token: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Create Tenant Modal
  const [showCreateTenant, setShowCreateTenant] = useState(false);
  const [newTenant, setNewTenant] = useState({
    tenantName: '',
    contactName: '',
    contactPhone: '',
    contactEmail: '',
    username: '',
    password: '',
    planId: 0,
    durationMonths: 1,
    amount: '',
    paymentMethod: 'manual' as PaymentMethod,
    proofRef: '',
    remark: '',
  });

  // Renew Modal
  const [renewTarget, setRenewTarget] = useState<SaasTenantSummary | null>(null);
  const [renewForm, setRenewForm] = useState({
    planId: 0,
    durationMonths: 1,
    amount: '',
    paymentMethod: 'manual' as PaymentMethod,
    proofRef: '',
    remark: '',
  });

  // Clear Credentials / Reprovision Modal
  const [clearTarget, setClearTarget] = useState<SaasTenantSummary | null>(null);
  const [clearReason, setClearReason] = useState('到期清零凭证');
  const [clearDeleteData, setClearDeleteData] = useState(false);
  const [reprovisionTarget, setReprovisionTarget] = useState<SaasTenantSummary | null>(null);
  const [reprovisionPassword, setReprovisionPassword] = useState('');
  const [reprovisionMonths, setReprovisionMonths] = useState(1);

  // Plan Modal
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [editingPlan, setEditingPlan] = useState<SaasPlan | null>(null);
  const [planForm, setPlanForm] = useState({
    name: '',
    durationMonths: 1,
    price: 299,
    dailyLimit: 500,
    monthlyLimit: 10000,
    maxConcurrentTasks: 1,
    batchSizeLimit: 30,
    maxDevices: 2,
    userscript: true,
    staffAccounts: true,
    exportData: true,
    status: 'active' as 'active' | 'disabled',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const tQs = new URLSearchParams();
      if (tenantFilter !== 'ALL') tQs.set('status', tenantFilter);
      if (tenantSearch.trim()) tQs.set('search', tenantSearch.trim());

      const [tRes, pRes, cRes, uRes, oRes, aRes, polRes] = await Promise.all([
        apiFetch(`/api/admin/tenants?${tQs.toString()}`),
        apiFetch('/api/admin/plans'),
        apiFetch('/api/admin/commands?limit=60'),
        apiFetch('/api/admin/usage?limit=100'),
        apiFetch('/api/admin/orders?limit=80'),
        apiFetch('/api/admin/audit-logs?limit=120'),
        apiFetch('/api/admin/policy'),
      ]);
      if (tRes.ok) {
        const d = await tRes.json();
        const list = (d.items || []) as SaasTenantSummary[];
        setTenants(list);
        setSelectedCmdTenantId((prev) => (prev && list.some((x) => x.id === prev) ? prev : list[0]?.id || 0));
      }
      if (pRes.ok) {
        const d = await pRes.json();
        const pList = (d.items || []) as SaasPlan[];
        setPlans(pList);
        setNewTenant((prev) => (prev.planId ? prev : { ...prev, planId: pList[0]?.id || 0 }));
      }
      if (cRes.ok) setCommands(((await cRes.json()).items || []) as RemoteCommandItem[]);
      if (uRes.ok) setUsageList(((await uRes.json()).items || []) as UsageRecordItem[]);
      if (oRes.ok) setOrders(((await oRes.json()).items || []) as SubscriptionOrder[]);
      if (aRes.ok) setAuditLogs(((await aRes.json()).items || []) as AuditLogItem[]);
      if (polRes.ok) setPolicy((await polRes.json()).policy as GlobalCollectionPolicy);
    } finally {
      setLoading(false);
    }
  }, [tenantFilter, tenantSearch]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCopyToken = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
      onNotify('已复制授权令牌，请妥善保存');
    } catch {
      onNotify('复制失败，请手动选中复制');
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch('/api/admin/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...newTenant,
        planId: Number(newTenant.planId),
        durationMonths: Number(newTenant.durationMonths),
        amount: newTenant.amount === '' ? undefined : Number(newTenant.amount),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '开通租户失败');
      return;
    }
    setShowCreateTenant(false);
    setNewTenant({
      tenantName: '', contactName: '', contactPhone: '', contactEmail: '',
      username: '', password: '', planId: plans[0]?.id || 0,
      durationMonths: 1, amount: '', paymentMethod: 'manual', proofRef: '', remark: '',
    });
    setIssuedTokenInfo({
      label: `租户 ${data.tenant.tenantName} (${data.tenant.username}) 采集授权令牌`,
      token: data.agentToken,
    });
    onNotify('已开通子后台账号并生成专属授权令牌');
    await loadAll();
  };

  const handleRenewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    const res = await apiFetch(`/api/admin/tenants/${renewTarget.id}/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId: Number(renewForm.planId || renewTarget.planId),
        durationMonths: Number(renewForm.durationMonths),
        amount: renewForm.amount === '' ? undefined : Number(renewForm.amount),
        paymentMethod: renewForm.paymentMethod,
        proofRef: renewForm.proofRef,
        remark: renewForm.remark,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '续费失败');
      return;
    }
    setRenewTarget(null);
    onNotify(`已为 ${renewTarget.tenantName} 续费成功`);
    await loadAll();
  };

  const handleTenantAction = async (
    t: SaasTenantSummary,
    action: 'suspend' | 'resume' | 'expire' | 'kick' | 'reset-token' | 'delete'
  ) => {
    if (action === 'delete' && !window.confirm(`确认彻底删除租户「${t.tenantName}」及其关联数据？此操作不可撤销。`)) return;
    if (action === 'reset-token' && !window.confirm(`确认重置「${t.tenantName}」的授权令牌？所有旧设备与旧会话将立即失效。`)) return;

    const url = action === 'delete' ? `/api/admin/tenants/${t.id}` : `/api/admin/tenants/${t.id}/${action}`;
    const res = await apiFetch(url, {
      method: action === 'delete' ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: action === 'delete' ? undefined : JSON.stringify({ reason: `总后台执行 ${action}` }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '操作失败');
      return;
    }
    if (action === 'reset-token' && data.agentToken) {
      setIssuedTokenInfo({ label: `租户 ${t.tenantName} 新授权令牌`, token: data.agentToken });
    }
    onNotify(`已对 ${t.tenantName} 执行 ${action}`);
    await loadAll();
  };

  const handleClearCredentialsSubmit = async () => {
    if (!clearTarget) return;
    const res = await apiFetch(`/api/admin/tenants/${clearTarget.id}/clear-credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: clearReason, deleteBusinessData: clearDeleteData }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '清零凭证失败');
      return;
    }
    setClearTarget(null);
    setClearDeleteData(false);
    onNotify(`已清零 ${clearTarget.tenantName} 的登录密码、令牌与设备绑定`);
    await loadAll();
  };

  const handleReprovisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reprovisionTarget) return;
    const nextExpire = Date.now() + Math.max(1, reprovisionMonths) * 30 * 24 * 3600 * 1000;
    const res = await apiFetch(`/api/admin/tenants/${reprovisionTarget.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        newPassword: reprovisionPassword,
        reprovisionActive: true,
        expireAt: nextExpire,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '重新开通失败');
      return;
    }
    setReprovisionTarget(null);
    setReprovisionPassword('');
    if (data.agentToken) {
      setIssuedTokenInfo({ label: `租户 ${reprovisionTarget.tenantName} 重新开通新令牌`, token: data.agentToken });
    }
    onNotify(`已重新开通 ${reprovisionTarget.tenantName}`);
    await loadAll();
  };

  const handleSendCommand = async (tenantId: number, commandType: RemoteCommandType) => {
    if (!tenantId) return;
    if ((commandType === 'CLEAR_CREDENTIALS' || commandType === 'DISABLE') && !window.confirm(`确认向该租户发送高危指令 ${commandType}？`)) return;
    const res = await apiFetch(`/api/admin/tenants/${tenantId}/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commandType, payload: { source: 'super_admin_console' } }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '发送指令失败');
      return;
    }
    onNotify(`已下发签名指令 ${commandType}`);
    await loadAll();
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      name: planForm.name,
      durationMonths: Number(planForm.durationMonths),
      price: Number(planForm.price),
      dailyLimit: Number(planForm.dailyLimit),
      monthlyLimit: Number(planForm.monthlyLimit),
      maxConcurrentTasks: Number(planForm.maxConcurrentTasks),
      batchSizeLimit: Number(planForm.batchSizeLimit),
      maxDevices: Number(planForm.maxDevices),
      status: planForm.status,
      featureFlags: {
        userscript: planForm.userscript,
        staffAccounts: planForm.staffAccounts,
        exportData: planForm.exportData,
        modules: ['collector', ...(planForm.staffAccounts ? ['dispatch'] : [])],
      },
    };
    const url = editingPlan ? `/api/admin/plans/${editingPlan.id}` : '/api/admin/plans';
    const res = await apiFetch(url, {
      method: editingPlan ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '保存套餐失败');
      return;
    }
    setShowPlanModal(false);
    setEditingPlan(null);
    onNotify(editingPlan ? '套餐已更新' : '套餐已创建');
    await loadAll();
  };

  const handleUpdateOrderStatus = async (orderId: number, paymentStatus: PaymentStatus) => {
    const res = await apiFetch(`/api/admin/orders/${orderId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentStatus }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '更新订单失败');
      return;
    }
    onNotify(paymentStatus === 'paid' ? '已确认收款并自动顺延租户有效期' : '订单状态已更新');
    await loadAll();
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    const res = await apiFetch('/api/admin/policy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(policy),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '保存策略失败');
      return;
    }
    setPolicy(data.policy);
    onNotify('全局采集策略已保存并立即生效');
  };

  const handleSweepExpiry = async () => {
    const res = await apiFetch('/api/admin/sweep-expiry', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      onNotify(`巡检完成：到期冻结 ${data.expiredCount} 家，生成提醒 ${data.remindersSent} 条`);
      await loadAll();
    }
  };

  const navItems: Array<{ id: SubTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'tenants', label: '租户管理', icon: Users },
    { id: 'plans', label: '套餐管理', icon: Package },
    { id: 'commands', label: '远程控制', icon: Radio },
    { id: 'usage', label: '用量统计', icon: BarChart3 },
    { id: 'orders', label: '续费订单', icon: Receipt },
    { id: 'audit', label: '操作日志', icon: FileText },
    { id: 'policy', label: '全局策略', icon: Sliders },
  ];

  const activeCount = tenants.filter((t) => t.status === 'ACTIVE').length;
  const expiredCount = tenants.filter((t) => t.status === 'EXPIRED' || t.status === 'PENDING_REPROVISION').length;
  const pendingOrders = orders.filter((o) => o.paymentStatus === 'pending').length;

  return (
    <div className="p-4 lg:p-6 max-w-[1320px] mx-auto space-y-5 text-slate-900">
      {/* 顶部标题与核心汇总 */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[15px] font-semibold text-slate-900">商业授权与子后台管理</h1>
            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              租户总数 {tenants.length} · 有效 {activeCount} · 到期/待重开 {expiredCount} · 待审订单 {pendingOrders}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSweepExpiry}
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg cursor-pointer"
            >
              巡检到期提醒
            </button>
            <button
              type="button"
              onClick={onOpenTenantPortal}
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <span>子后台入口 (/tenant)</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll()}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                className={`px-3 py-1.5 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white font-medium'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {issuedTokenInfo && (
        <section className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-semibold text-emerald-900">
              {issuedTokenInfo.label}（仅本次明文展示，请立即复制保存）
            </div>
            <div className="text-xs font-mono text-emerald-800 break-all">{issuedTokenInfo.token}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyToken(issuedTokenInfo.token)}
              className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedToken ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedToken ? '已复制' : '复制令牌'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIssuedTokenInfo(null)}
              className="p-1.5 text-emerald-700 hover:text-emerald-950 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {/* 1. 租户管理 */}
      {subTab === 'tenants' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={tenantFilter}
                onChange={(e) => setTenantFilter(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none"
              >
                <option value="ALL">全部状态</option>
                <option value="ACTIVE">正常有效</option>
                <option value="SUSPENDED">已暂停</option>
                <option value="EXPIRED">已到期</option>
                <option value="DISABLED">已禁用</option>
                <option value="PENDING_REPROVISION">待重新开通</option>
              </select>
              <input
                type="text"
                value={tenantSearch}
                onChange={(e) => setTenantSearch(e.target.value)}
                placeholder="搜租户名 / 账号"
                className="w-44 bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg px-3 py-1.5 text-xs outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowCreateTenant(true)}
              className="px-3.5 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>开通子后台</span>
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2.5 px-3 font-medium">租户 / 账号</th>
                  <th className="py-2.5 px-2 font-medium">套餐</th>
                  <th className="py-2.5 px-2 font-medium">状态</th>
                  <th className="py-2.5 px-2 font-medium">到期时间</th>
                  <th className="py-2.5 px-2 font-medium text-right">剩余天数</th>
                  <th className="py-2.5 px-2 font-medium text-right">设备</th>
                  <th className="py-2.5 px-2 font-medium text-right">今日/本月用量</th>
                  <th className="py-2.5 px-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tenants.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      暂无子后台租户，点击右上角「开通子后台」创建第一个付费客户
                    </td>
                  </tr>
                ) : (
                  tenants.map((t) => {
                    const meta = STATUS_META[t.status] || { label: t.status, color: 'text-slate-600' };
                    return (
                      <tr key={t.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">{t.tenantName}</div>
                          <div className="font-mono text-[11px] text-slate-500">@{t.username}</div>
                        </td>
                        <td className="py-2.5 px-2 text-slate-700 whitespace-nowrap">{t.planName}</td>
                        <td className={`py-2.5 px-2 font-medium whitespace-nowrap ${meta.color}`}>
                          {meta.label}
                          {t.remotePaused && t.status === 'ACTIVE' && <span className="ml-1 text-amber-600">(暂停中)</span>}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {fmtTime(t.expireAt)}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right font-semibold">
                          {t.remainingDays} 天
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-slate-600">
                          {t.activeDeviceCount}/{t.planLimits?.maxDevices ?? 1}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-slate-700">
                          {t.todayCollectedCount} / {t.monthCollectedCount}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setRenewTarget(t);
                                setRenewForm({
                                  planId: t.planId || plans[0]?.id || 0,
                                  durationMonths: 1,
                                  amount: '',
                                  paymentMethod: 'manual',
                                  proofRef: '',
                                  remark: '',
                                });
                              }}
                              className="text-blue-600 hover:underline cursor-pointer"
                            >
                              续费
                            </button>
                            {t.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                onClick={() => void handleTenantAction(t, 'suspend')}
                                className="text-amber-600 hover:underline cursor-pointer"
                              >
                                暂停
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleTenantAction(t, 'resume')}
                                className="text-emerald-600 hover:underline cursor-pointer"
                              >
                                恢复
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleTenantAction(t, 'reset-token')}
                              className="text-slate-600 hover:text-slate-900 hover:underline cursor-pointer"
                            >
                              重令牌
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setClearTarget(t);
                                setClearReason('到期清零凭证');
                                setClearDeleteData(false);
                              }}
                              className="text-rose-600 hover:underline cursor-pointer"
                            >
                              清零
                            </button>
                            {t.credentialCleared && (
                              <button
                                type="button"
                                onClick={() => setReprovisionTarget(t)}
                                className="text-emerald-700 font-medium hover:underline cursor-pointer"
                              >
                                重新开通
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleTenantAction(t, 'delete')}
                              className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 2. 套餐管理 */}
      {subTab === 'plans' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">订阅套餐配置</h2>
            <button
              type="button"
              onClick={() => {
                setEditingPlan(null);
                setPlanForm({
                  name: '', durationMonths: 1, price: 299, dailyLimit: 500, monthlyLimit: 10000,
                  maxConcurrentTasks: 1, batchSizeLimit: 30, maxDevices: 2,
                  userscript: true, staffAccounts: true, exportData: true, status: 'active',
                });
                setShowPlanModal(true);
              }}
              className="px-3.5 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新增套餐</span>
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {plans.map((p) => (
              <div key={p.id} className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/40">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{p.name}</div>
                    <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                      {p.durationMonths} 个月 · {p.status === 'active' ? '在售' : '停售'}
                    </div>
                  </div>
                  <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                    ¥{p.price}
                  </div>
                </div>
                <div className="text-xs text-slate-600 space-y-1 font-mono tabular-nums">
                  <div>日限 {p.dailyLimit.toLocaleString()} · 月限 {p.monthlyLimit.toLocaleString()}</div>
                  <div>并发 {p.maxConcurrentTasks} · 单批 {p.batchSizeLimit} · 设备 {p.maxDevices} 台</div>
                  <div>
                    脚本:{p.featureFlags.userscript ? '开' : '关'} · 员工:{p.featureFlags.staffAccounts ? '开' : '关'} · 导出:{p.featureFlags.exportData ? '开' : '关'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingPlan(p);
                    setPlanForm({
                      name: p.name,
                      durationMonths: p.durationMonths,
                      price: p.price,
                      dailyLimit: p.dailyLimit,
                      monthlyLimit: p.monthlyLimit,
                      maxConcurrentTasks: p.maxConcurrentTasks,
                      batchSizeLimit: p.batchSizeLimit,
                      maxDevices: p.maxDevices,
                      userscript: p.featureFlags.userscript,
                      staffAccounts: p.featureFlags.staffAccounts,
                      exportData: p.featureFlags.exportData,
                      status: p.status,
                    });
                    setShowPlanModal(true);
                  }}
                  className="w-full py-1.5 text-xs font-medium bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                >
                  编辑套餐
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3. 远程控制 */}
      {subTab === 'commands' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={selectedCmdTenantId}
              onChange={(e) => setSelectedCmdTenantId(Number(e.target.value))}
              className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 outline-none min-w-[200px]"
            >
              {tenants.length === 0 ? (
                <option value={0}>暂无租户</option>
              ) : (
                tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.tenantName} (@{t.username}) · {STATUS_META[t.status]?.label}
                  </option>
                ))
              )}
            </select>
            <div className="flex flex-wrap items-center gap-1.5">
              {CMD_TYPES.map((c) => (
                <button
                  key={c.type}
                  type="button"
                  disabled={!selectedCmdTenantId}
                  onClick={() => void handleSendCommand(selectedCmdTenantId, c.type)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer disabled:opacity-40 ${
                    c.danger
                      ? 'bg-rose-50 hover:bg-rose-100 border-rose-200 text-rose-700'
                      : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-800'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-3 font-medium">时间</th>
                  <th className="py-2 px-2 font-medium">租户</th>
                  <th className="py-2 px-2 font-medium">指令</th>
                  <th className="py-2 px-2 font-medium">状态</th>
                  <th className="py-2 px-2 font-medium">签名校验摘要</th>
                  <th className="py-2 px-3 font-medium">执行结果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {commands.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-slate-400">暂无远程指令记录</td></tr>
                ) : (
                  commands.map((cmd) => (
                    <tr key={cmd.id}>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">{fmtTime(cmd.issuedAt)}</td>
                      <td className="py-2 px-2 text-slate-800">{cmd.tenantName || `#${cmd.tenantId}`}</td>
                      <td className="py-2 px-2 font-mono font-medium text-slate-900">{cmd.commandType}</td>
                      <td className="py-2 px-2 font-mono text-slate-600">{cmd.status}</td>
                      <td className="py-2 px-2 font-mono text-[11px] text-slate-400">{cmd.signature.slice(0, 16)}…</td>
                      <td className="py-2 px-3 text-slate-600">{cmd.result || '-'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 4. 用量统计 */}
      {subTab === 'usage' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">租户日度用量统计</h2>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-3 font-medium">日期</th>
                  <th className="py-2 px-2 font-medium">租户</th>
                  <th className="py-2 px-2 font-medium text-right">采集数</th>
                  <th className="py-2 px-2 font-medium text-right">处理数</th>
                  <th className="py-2 px-2 font-medium text-right">分配数</th>
                  <th className="py-2 px-2 font-medium text-right">失败数</th>
                  <th className="py-2 px-3 font-medium text-right">运行时长(秒)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {usageList.length === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-400 font-sans">暂无用量上报记录</td></tr>
                ) : (
                  usageList.map((u) => (
                    <tr key={u.id}>
                      <td className="py-2 px-3 text-slate-700">{u.date}</td>
                      <td className="py-2 px-2 font-sans text-slate-900">{u.tenantName || `#${u.tenantId}`}</td>
                      <td className="py-2 px-2 text-right font-semibold">{u.collectedCount}</td>
                      <td className="py-2 px-2 text-right">{u.processedCount}</td>
                      <td className="py-2 px-2 text-right">{u.assignedCount}</td>
                      <td className="py-2 px-2 text-right text-rose-600">{u.failedCount}</td>
                      <td className="py-2 px-3 text-right text-slate-500">{u.taskDurationSeconds}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 5. 续费与订单 */}
      {subTab === 'orders' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">续费与付款记录</h2>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-3 font-medium">订单号</th>
                  <th className="py-2 px-2 font-medium">租户</th>
                  <th className="py-2 px-2 font-medium">套餐 / 周期</th>
                  <th className="py-2 px-2 font-medium text-right">金额</th>
                  <th className="py-2 px-2 font-medium">方式 / 凭证</th>
                  <th className="py-2 px-2 font-medium">状态</th>
                  <th className="py-2 px-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.length === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-400">暂无订单记录</td></tr>
                ) : (
                  orders.map((o) => (
                    <tr key={o.id}>
                      <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">{o.orderNo}</td>
                      <td className="py-2 px-2 text-slate-900">{o.tenantName || `#${o.tenantId}`}</td>
                      <td className="py-2 px-2 text-slate-600">{o.planName} · {o.durationMonths}月</td>
                      <td className="py-2 px-2 font-mono tabular-nums text-right font-medium">¥{o.amount}</td>
                      <td className="py-2 px-2 text-slate-600 max-w-[180px] truncate">
                        {o.paymentMethod}{o.proofRef ? ` · ${o.proofRef}` : ''}
                      </td>
                      <td className="py-2 px-2 font-medium">{o.paymentStatus}</td>
                      <td className="py-2 px-3 whitespace-nowrap space-x-2">
                        {o.paymentStatus === 'pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleUpdateOrderStatus(o.id, 'paid')}
                              className="text-emerald-600 hover:underline cursor-pointer"
                            >
                              确认收款
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleUpdateOrderStatus(o.id, 'rejected')}
                              className="text-rose-600 hover:underline cursor-pointer"
                            >
                              驳回
                            </button>
                          </>
                        )}
                        {o.paymentStatus === 'paid' && (
                          <button
                            type="button"
                            onClick={() => void handleUpdateOrderStatus(o.id, 'refunded')}
                            className="text-amber-600 hover:underline cursor-pointer"
                          >
                            登记退款
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 6. 操作审计日志 */}
      {subTab === 'audit' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">系统操作审计日志</h2>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-3 font-medium">时间</th>
                  <th className="py-2 px-2 font-medium">操作者</th>
                  <th className="py-2 px-2 font-medium">租户</th>
                  <th className="py-2 px-2 font-medium">动作</th>
                  <th className="py-2 px-3 font-medium">变更详情</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr><td colSpan={5} className="py-8 text-center text-slate-400">暂无审计日志</td></tr>
                ) : (
                  auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">{fmtTime(a.createdAt)}</td>
                      <td className="py-2 px-2 font-mono text-slate-700">{a.operatorType}#{a.operatorId ?? '-'}</td>
                      <td className="py-2 px-2 text-slate-700">{a.tenantName || (a.tenantId ? `#${a.tenantId}` : '-')}</td>
                      <td className="py-2 px-2 font-mono font-medium text-slate-900">{a.action}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500 max-w-[360px] truncate">
                        {a.afterData || a.beforeData || '-'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 7. 全局采集策略 */}
      {subTab === 'policy' && policy && (
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <form onSubmit={handleSavePolicy} className="space-y-4 max-w-3xl">
            <h2 className="text-sm font-semibold text-slate-900">全局采集与风控策略</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-600">允许开始时段 (HH:mm)</span>
                <input
                  type="text"
                  value={policy.allowedWindowStart}
                  onChange={(e) => setPolicy({ ...policy, allowedWindowStart: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">允许结束时段 (HH:mm)</span>
                <input
                  type="text"
                  value={policy.allowedWindowEnd}
                  onChange={(e) => setPolicy({ ...policy, allowedWindowEnd: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">心跳轮询间隔 (秒)</span>
                <input
                  type="number"
                  min={15}
                  max={120}
                  value={policy.pollIntervalSeconds}
                  onChange={(e) => setPolicy({ ...policy, pollIntervalSeconds: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">全局最大并发数</span>
                <input
                  type="number"
                  min={1}
                  value={policy.maxGlobalConcurrency}
                  onChange={(e) => setPolicy({ ...policy, maxGlobalConcurrency: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">每分钟请求上限</span>
                <input
                  type="number"
                  min={5}
                  value={policy.maxRequestsPerMinute}
                  onChange={(e) => setPolicy({ ...policy, maxRequestsPerMinute: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">默认离线宽限期 (分钟)</span>
                <input
                  type="number"
                  min={1}
                  value={policy.defaultOfflineGraceMinutes}
                  onChange={(e) => setPolicy({ ...policy, defaultOfflineGraceMinutes: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">随机延迟最小 (ms)</span>
                <input
                  type="number"
                  min={0}
                  value={policy.randomDelayMinMs}
                  onChange={(e) => setPolicy({ ...policy, randomDelayMinMs: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">随机延迟最大 (ms)</span>
                <input
                  type="number"
                  min={100}
                  value={policy.randomDelayMaxMs}
                  onChange={(e) => setPolicy({ ...policy, randomDelayMaxMs: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">数据默认保留 (天)</span>
                <input
                  type="number"
                  min={1}
                  value={policy.defaultDataRetentionDays}
                  onChange={(e) => setPolicy({ ...policy, defaultDataRetentionDays: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-600">到期提醒 Webhook 地址 (可选)</span>
              <input
                type="url"
                value={policy.webhookUrl}
                onChange={(e) => setPolicy({ ...policy, webhookUrl: e.target.value })}
                placeholder="https://..."
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono"
              />
            </label>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
            >
              保存全局策略
            </button>
          </form>
        </section>
      )}

      {/* 开通租户弹窗 */}
      {showCreateTenant && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTenant}
            className="bg-white border border-slate-200 rounded-xl p-5 w-full max-w-lg space-y-3.5 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">开通新子后台租户</h3>
              <button type="button" onClick={() => setShowCreateTenant(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <input required placeholder="客户/公会名称 *" value={newTenant.tenantName} onChange={(e) => setNewTenant({ ...newTenant, tenantName: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <input placeholder="联系人" value={newTenant.contactName} onChange={(e) => setNewTenant({ ...newTenant, contactName: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <input required placeholder="登录账号 *" value={newTenant.username} onChange={(e) => setNewTenant({ ...newTenant, username: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <input required type="password" placeholder="初始密码 (≥6位) *" value={newTenant.password} onChange={(e) => setNewTenant({ ...newTenant, password: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <select value={newTenant.planId} onChange={(e) => setNewTenant({ ...newTenant, planId: Number(e.target.value) })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name} (¥{p.price})</option>)}
              </select>
              <input type="number" min={1} placeholder="开通月数" value={newTenant.durationMonths} onChange={(e) => setNewTenant({ ...newTenant, durationMonths: Number(e.target.value) })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <input placeholder="手机号 (加密保存)" value={newTenant.contactPhone} onChange={(e) => setNewTenant({ ...newTenant, contactPhone: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <input placeholder="邮箱 (加密保存)" value={newTenant.contactEmail} onChange={(e) => setNewTenant({ ...newTenant, contactEmail: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <input placeholder="实收金额 (留空用套餐价)" value={newTenant.amount} onChange={(e) => setNewTenant({ ...newTenant, amount: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <input placeholder="付款凭证号/备注" value={newTenant.proofRef} onChange={(e) => setNewTenant({ ...newTenant, proofRef: e.target.value })} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreateTenant(false)} className="px-3.5 py-1.5 border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button type="submit" className="px-4 py-1.5 bg-slate-900 text-white font-medium rounded-lg cursor-pointer">确认开通</button>
            </div>
          </form>
        </div>
      )}

      {/* 续费弹窗 */}
      {renewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form onSubmit={handleRenewSubmit} className="bg-white border border-slate-200 rounded-xl p-5 w-full max-w-md space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">续费：{renewTarget.tenantName}</h3>
              <button type="button" onClick={() => setRenewTarget(null)} className="text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <select value={renewForm.planId} onChange={(e) => setRenewForm({ ...renewForm, planId: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} (¥{p.price})</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input type="number" min={1} value={renewForm.durationMonths} onChange={(e) => setRenewForm({ ...renewForm, durationMonths: Number(e.target.value) })} placeholder="续费月数" className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
              <input value={renewForm.amount} onChange={(e) => setRenewForm({ ...renewForm, amount: e.target.value })} placeholder="实收金额" className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
            </div>
            <input value={renewForm.proofRef} onChange={(e) => setRenewForm({ ...renewForm, proofRef: e.target.value })} placeholder="付款凭证号（禁止填卡号/密码）" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setRenewTarget(null)} className="px-3.5 py-1.5 border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button type="submit" className="px-4 py-1.5 bg-slate-900 text-white font-medium rounded-lg cursor-pointer">确认续费</button>
            </div>
          </form>
        </div>
      )}

      {/* 清零凭证二次确认弹窗 */}
      {clearTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-rose-200 rounded-xl p-5 w-full max-w-md space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-rose-700">高危确认：清零「{clearTarget.tenantName}」账号凭证</h3>
            <p className="text-slate-600 leading-relaxed">
              将立即清空密码哈希、所有登录会话、授权令牌与设备绑定，并停止正在运行的任务；账号进入「待重新开通」状态。
            </p>
            <input value={clearReason} onChange={(e) => setClearReason(e.target.value)} placeholder="操作原因" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={clearDeleteData} onChange={(e) => setClearDeleteData(e.target.checked)} className="accent-rose-600" />
              <span>同时删除该租户的主播数据与任务记录（默认保留）</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setClearTarget(null)} className="px-3.5 py-1.5 border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button type="button" onClick={() => void handleClearCredentialsSubmit()} className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-medium rounded-lg cursor-pointer">确认清零凭证</button>
            </div>
          </div>
        </div>
      )}

      {/* 重新开通弹窗 */}
      {reprovisionTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form onSubmit={handleReprovisionSubmit} className="bg-white border border-slate-200 rounded-xl p-5 w-full max-w-md space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">重新开通：{reprovisionTarget.tenantName}</h3>
            <input required type="password" value={reprovisionPassword} onChange={(e) => setReprovisionPassword(e.target.value)} placeholder="设置新登录密码 (≥6位)" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
            <input type="number" min={1} value={reprovisionMonths} onChange={(e) => setReprovisionMonths(Number(e.target.value))} placeholder="新有效期月数" className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 font-mono" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReprovisionTarget(null)} className="px-3.5 py-1.5 border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button type="submit" className="px-4 py-1.5 bg-emerald-600 text-white font-medium rounded-lg cursor-pointer">重新开通并生成新令牌</button>
            </div>
          </form>
        </div>
      )}

      {/* 套餐新建/编辑弹窗 */}
      {showPlanModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form onSubmit={handleSavePlan} className="bg-white border border-slate-200 rounded-xl p-5 w-full max-w-md space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">{editingPlan ? '编辑套餐' : '新增套餐'}</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <input required placeholder="套餐名称" value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} className="col-span-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />
              <label className="space-y-1"><span className="text-slate-500">月数</span><input type="number" min={1} value={planForm.durationMonths} onChange={(e) => setPlanForm({ ...planForm, durationMonths: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
              <label className="space-y-1"><span className="text-slate-500">价格 (¥)</span><input type="number" min={0} value={planForm.price} onChange={(e) => setPlanForm({ ...planForm, price: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
              <label className="space-y-1"><span className="text-slate-500">每日采集上限</span><input type="number" min={1} value={planForm.dailyLimit} onChange={(e) => setPlanForm({ ...planForm, dailyLimit: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
              <label className="space-y-1"><span className="text-slate-500">每月采集上限</span><input type="number" min={1} value={planForm.monthlyLimit} onChange={(e) => setPlanForm({ ...planForm, monthlyLimit: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
              <label className="space-y-1"><span className="text-slate-500">最大并发任务</span><input type="number" min={1} value={planForm.maxConcurrentTasks} onChange={(e) => setPlanForm({ ...planForm, maxConcurrentTasks: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
              <label className="space-y-1"><span className="text-slate-500">最大绑定设备</span><input type="number" min={1} value={planForm.maxDevices} onChange={(e) => setPlanForm({ ...planForm, maxDevices: Number(e.target.value) })} className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
            </div>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={planForm.userscript} onChange={(e) => setPlanForm({ ...planForm, userscript: e.target.checked })} />油猴脚本</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={planForm.staffAccounts} onChange={(e) => setPlanForm({ ...planForm, staffAccounts: e.target.checked })} />员工子账号</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={planForm.exportData} onChange={(e) => setPlanForm({ ...planForm, exportData: e.target.checked })} />允许导出</label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowPlanModal(false)} className="px-3.5 py-1.5 border border-slate-200 rounded-lg cursor-pointer">取消</button>
              <button type="submit" className="px-4 py-1.5 bg-slate-900 text-white font-medium rounded-lg cursor-pointer">保存套餐</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
