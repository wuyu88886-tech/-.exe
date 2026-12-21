import React, { useCallback, useEffect, useState } from 'react';
import {
  Plus,
  RefreshCw,
  KeyRound,
  Ban,
  CheckCircle2,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../authClient';
import type { SaasTenantSummary, TenantStatus } from '../saasTypes';

interface SaasAdminViewProps {
  onNotify: (msg: string) => void;
  onOpenTenantPortal?: () => void;
}

const STATUS_META: Record<TenantStatus, { label: string; badgeClass: string }> = {
  ACTIVE: { label: '已启用', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  DISABLED: { label: '已禁用', badgeClass: 'bg-slate-100 text-slate-600 border-slate-300' },
  SUSPENDED: { label: '已暂停', badgeClass: 'bg-amber-50 text-amber-700 border-amber-200' },
  EXPIRED: { label: '已到期', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
  PENDING_REPROVISION: { label: '待重置', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
};

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function defaultExpireDateInput(days = 30): string {
  const d = new Date(Date.now() + days * 24 * 3600 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const SaasAdminView: React.FC<SaasAdminViewProps> = ({
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [tenants, setTenants] = useState<SaasTenantSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchText, setSearchText] = useState('');

  // 创建子账户弹窗
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState({
    username: '',
    displayName: '',
    password: '',
    expireDate: defaultExpireDateInput(30),
  });

  // 重置密码弹窗
  const [resetTarget, setResetTarget] = useState<SaasTenantSummary | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetExtendDate, setResetExtendDate] = useState('');

  const loadTenants = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (searchText.trim()) qs.set('search', searchText.trim());
      const res = await apiFetch(`/api/admin/tenants?${qs.toString()}`);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        onNotify(d?.error || '获取子账户列表失败');
        return;
      }
      const data = await res.json();
      setTenants((data.items || []) as SaasTenantSummary[]);
    } catch {
      onNotify('网络异常，无法读取子账户列表');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchText, onNotify]);

  useEffect(() => {
    void loadTenants();
  }, [loadTenants]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const username = createForm.username.trim();
    const password = createForm.password.trim();
    if (!username) {
      onNotify('请输入子账户用户名');
      return;
    }
    if (password.length < 6) {
      onNotify('初始密码至少 6 位');
      return;
    }
    const parsedExpire = createForm.expireDate
      ? new Date(`${createForm.expireDate}T23:59:59`).getTime()
      : Date.now() + 30 * 24 * 3600 * 1000;
    if (!Number.isFinite(parsedExpire) || parsedExpire <= Date.now()) {
      onNotify('有效期必须晚于当前时间');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          tenantName: createForm.displayName.trim() || username,
          password,
          expireAt: parsedExpire,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify(data?.error || '创建子账户失败');
        return;
      }
      setShowCreateModal(false);
      setCreateForm({
        username: '',
        displayName: '',
        password: '',
        expireDate: defaultExpireDateInput(30),
      });
      onNotify(`子账户 @${username} 创建成功，可直接前往 /tenant 登录`);
      await loadTenants();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (t: SaasTenantSummary) => {
    const isCurrentlyActive = t.status === 'ACTIVE';
    const action = isCurrentlyActive ? 'disable' : 'enable';
    const confirmLabel = isCurrentlyActive ? '禁用' : '启用';
    if (isCurrentlyActive && !window.confirm(`确认禁用子账户「${t.username}」？禁用后将立即强制下线且无法登录。`)) {
      return;
    }
    const res = await apiFetch(`/api/admin/tenants/${t.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: `总后台手动${confirmLabel}` }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify(data?.error || `${confirmLabel}失败`);
      return;
    }
    onNotify(`已${confirmLabel}子账户 @${t.username}`);
    await loadTenants();
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || submitting) return;
    if (resetPassword.trim().length < 6) {
      onNotify('新密码至少 6 位');
      return;
    }
    const expireAt = resetExtendDate
      ? new Date(`${resetExtendDate}T23:59:59`).getTime()
      : undefined;

    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/admin/tenants/${resetTarget.id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newPassword: resetPassword.trim(),
          reprovisionActive: Boolean(expireAt && expireAt > Date.now()),
          expireAt: expireAt && expireAt > Date.now() ? expireAt : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify(data?.error || '重置密码失败');
        return;
      }
      onNotify(`已重置 @${resetTarget.username} 的登录密码`);
      setResetTarget(null);
      setResetPassword('');
      setResetExtendDate('');
      await loadTenants();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteTenant = async (t: SaasTenantSummary) => {
    if (!window.confirm(`确认删除子账户「${t.username}」及其关联数据？此操作不可撤销。`)) {
      return;
    }
    const res = await apiFetch(`/api/admin/tenants/${t.id}`, {
      method: 'DELETE',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      onNotify(data?.error || '删除失败');
      return;
    }
    onNotify(`已删除子账户 @${t.username}`);
    await loadTenants();
  };

  const activeCount = tenants.filter((t) => t.status === 'ACTIVE').length;
  const disabledCount = tenants.filter((t) => t.status === 'DISABLED' || t.status === 'SUSPENDED').length;
  const expiredCount = tenants.filter((t) => t.status === 'EXPIRED' || t.status === 'PENDING_REPROVISION').length;

  return (
    <div className="p-4 lg:p-6 max-w-[1200px] mx-auto space-y-5 text-slate-900">
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[15px] font-semibold text-slate-900">子账户管理</h1>
          <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            共 {tenants.length} 个 · 已启用 {activeCount} · 已禁用/暂停 {disabledCount} · 已到期 {expiredCount}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadTenants()}
            className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateForm({
                username: '',
                displayName: '',
                password: '',
                expireDate: defaultExpireDateInput(30),
              });
              setShowCreateModal(true);
            }}
            className="px-3.5 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>创建子账户</span>
          </button>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none"
          >
            <option value="ALL">全部状态</option>
            <option value="ACTIVE">已启用</option>
            <option value="DISABLED">已禁用</option>
            <option value="EXPIRED">已到期</option>
            <option value="SUSPENDED">已暂停</option>
          </select>
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="搜索用户名或名称"
            className="w-56 bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg px-3 py-1.5 text-xs outline-none"
          />
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
              <tr>
                <th className="py-2.5 px-3 font-medium">用户名 / 名称</th>
                <th className="py-2.5 px-3 font-medium">状态</th>
                <th className="py-2.5 px-3 font-medium">创建时间</th>
                <th className="py-2.5 px-3 font-medium">到期时间</th>
                <th className="py-2.5 px-3 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tenants.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    暂无子账户，点击右上角「创建子账户」开通登录账号
                  </td>
                </tr>
              ) : (
                tenants.map((t) => {
                  const meta = STATUS_META[t.status] || {
                    label: t.status,
                    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
                  };
                  const isActive = t.status === 'ACTIVE';
                  return (
                    <tr key={t.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-semibold text-slate-900">{t.username}</div>
                        {t.tenantName && t.tenantName !== t.username && (
                          <div className="text-[11px] text-slate-500">{t.tenantName}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`inline-block px-2 py-0.5 text-[11px] font-medium border rounded ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {fmtTime(t.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {fmtTime(t.expireAt)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleStatus(t)}
                            className={`inline-flex items-center gap-1 cursor-pointer hover:underline ${
                              isActive ? 'text-amber-600' : 'text-emerald-600'
                            }`}
                          >
                            {isActive ? <Ban className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                            <span>{isActive ? '禁用' : '启用'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetTarget(t);
                              setResetPassword('');
                              setResetExtendDate(
                                t.expireAt && t.expireAt > Date.now()
                                  ? new Date(t.expireAt).toISOString().slice(0, 10)
                                  : defaultExpireDateInput(30)
                              );
                            }}
                            className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-950 hover:underline cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>重置密码</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTenant(t)}
                            className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>删除</span>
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

      {/* 创建子账户弹窗 */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">创建子账户</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">用户名（子后台登录账号）*</span>
                <input
                  required
                  type="text"
                  value={createForm.username}
                  onChange={(e) => setCreateForm((p) => ({ ...p, username: e.target.value }))}
                  placeholder="例如：sub_team01"
                  className="w-full h-9 px-3 font-mono bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">备注名称（选填）</span>
                <input
                  type="text"
                  value={createForm.displayName}
                  onChange={(e) => setCreateForm((p) => ({ ...p, displayName: e.target.value }))}
                  placeholder="不填则默认与用户名相同"
                  className="w-full h-9 px-3 bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">初始密码（至少 6 位）*</span>
                <input
                  required
                  type="password"
                  minLength={6}
                  value={createForm.password}
                  onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                  placeholder="统一使用安全 scrypt 哈希入库"
                  className="w-full h-9 px-3 font-mono bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">有效期截止日期 *</span>
                <input
                  required
                  type="date"
                  value={createForm.expireDate}
                  onChange={(e) => setCreateForm((p) => ({ ...p, expireDate: e.target.value }))}
                  className="w-full h-9 px-3 font-mono bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-1.5 text-xs bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer disabled:opacity-50"
              >
                {submitting ? '创建中...' : '确认创建'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 重置密码弹窗 */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleResetPasswordSubmit}
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                重置密码 · @{resetTarget.username}
              </h2>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">新密码（至少 6 位）*</span>
                <input
                  required
                  type="password"
                  minLength={6}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="输入新登录密码"
                  className="w-full h-9 px-3 font-mono bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">同步调整有效期（可选）</span>
                <input
                  type="date"
                  value={resetExtendDate}
                  onChange={(e) => setResetExtendDate(e.target.value)}
                  className="w-full h-9 px-3 font-mono bg-slate-50 border border-slate-200 focus:border-slate-900 rounded-lg outline-none"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="px-3.5 py-1.5 text-xs bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer disabled:opacity-50"
              >
                {submitting ? '提交中...' : '确认重置'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
