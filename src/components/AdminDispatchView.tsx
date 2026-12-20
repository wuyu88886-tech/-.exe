import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Share2,
  RefreshCw,
  Copy,
  Check,
  RotateCcw,
  UserPlus,
  KeyRound,
  Plus,
  Search,
  BarChart3,
  ScrollText,
  FileText,
  Smartphone,
} from 'lucide-react';
import type {
  AuthUser,
  DispatchLogRecord,
  DispatchOverviewSummary,
  DispatchStatusCode,
  EmployeeAccount,
  EmployeePerformanceRow,
  InviteQualificationType,
  PoolStreamerItem,
  StaffOperationLogRecord,
} from '../dispatchTypes';
import { apiFetch, getDispatchActionLabel, getDispatchStatusMeta } from '../authClient';

interface AdminDispatchViewProps {
  currentAdmin: AuthUser;
  onNotify: (msg: string) => void;
  onOpenStaffPortalPreview: () => void;
  apiBasePath?: string;
  customFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  isTenantMode?: boolean;
}

type SubTabId = 'pool' | 'performance' | 'employees' | 'logs';
type PoolBucket = 'public_pool' | 'assigned_all' | 'all';

const ALL_DISPATCH_STATUSES: Array<{ value: DispatchStatusCode; label: string }> = [
  { value: 'pending_assign', label: '待分配' },
  { value: 'assigned', label: '已分配' },
  { value: 'inviting', label: '邀约进行中' },
  { value: 'invite_success', label: '邀约成功' },
  { value: 'invite_failed', label: '邀约失败' },
  { value: 'recycled', label: '回收重分配' },
];

export const AdminDispatchView: React.FC<AdminDispatchViewProps> = ({
  currentAdmin,
  onNotify,
  onOpenStaffPortalPreview,
  apiBasePath = '/api/admin/dispatch',
  customFetch = apiFetch,
  isTenantMode = false,
}) => {
  const [subTab, setSubTab] = useState<SubTabId>('pool');

  // Overview, Employees & Performance state
  const [overview, setOverview] = useState<DispatchOverviewSummary | null>(null);
  const [employees, setEmployees] = useState<EmployeeAccount[]>([]);
  const [performance, setPerformance] = useState<EmployeePerformanceRow[]>([]);

  // Streamer Pool & Assignment state
  const [bucket, setBucket] = useState<PoolBucket>('public_pool');
  const [qualificationFilter, setQualificationFilter] = useState<string>('');
  const [regionFilter, setRegionFilter] = useState<string>('');
  const [availableRegions, setAvailableRegions] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [employeeFilter, setEmployeeFilter] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [streamers, setStreamers] = useState<PoolStreamerItem[]>([]);
  const [loadingStreamers, setLoadingStreamers] = useState(false);

  // Selection & Dispatch controls
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [targetEmployeeId, setTargetEmployeeId] = useState<number>(0);
  const [roundRobinCount, setRoundRobinCount] = useState<string>('10');
  const [dispatchBusy, setDispatchBusy] = useState(false);

  // Employee Management state
  const [newEmpUsername, setNewEmpUsername] = useState('');
  const [newEmpDisplayName, setNewEmpDisplayName] = useState('');
  const [newEmpPassword, setNewEmpPassword] = useState('');
  const [creatingEmp, setCreatingEmp] = useState(false);

  // Logs state
  const [logMode, setLogMode] = useState<'dispatch' | 'staff_ops'>('dispatch');
  const [logActionFilter, setLogActionFilter] = useState('');
  const [logEmployeeFilter, setLogEmployeeFilter] = useState<number>(0);
  const [logSearch, setLogSearch] = useState('');
  const [dispatchLogs, setDispatchLogs] = useState<DispatchLogRecord[]>([]);
  const [dispatchLogsTotal, setDispatchLogsTotal] = useState(0);
  const [staffOpLogs, setStaffOpLogs] = useState<StaffOperationLogRecord[]>([]);

  // Modals
  const [copiedPortalUrl, setCopiedPortalUrl] = useState(false);
  const [resetPwdTarget, setResetPwdTarget] = useState<EmployeeAccount | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState('');
  const [manualAddModalOpen, setManualAddModalOpen] = useState(false);
  const [manualHandlesInput, setManualHandlesInput] = useState('');
  const [manualQualification, setManualQualification] = useState<InviteQualificationType>('invitable');
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [scriptDraft, setScriptDraft] = useState('');
  const [adminPwdModalOpen, setAdminPwdModalOpen] = useState(false);
  const [oldAdminPwd, setOldAdminPwd] = useState('');
  const [newAdminPwd, setNewAdminPwd] = useState('');

  const fallbackStaffUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/staff` : '/staff';
  const [staffPortalUrl, setStaffPortalUrl] = useState<string>(fallbackStaffUrl);
  const [availableStaffUrls, setAvailableStaffUrls] = useState<string[]>([]);
  const [staffLinkHint, setStaffLinkHint] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/network/staff-links')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.ok) return;
        const list = Array.from(
          new Set(
            [data.recommendedUrl, ...(Array.isArray(data.lanUrls) ? data.lanUrls : []), data.currentOriginUrl]
              .map((u) => String(u || '').trim())
              .filter(Boolean)
          )
        );
        setAvailableStaffUrls(list);
        if (data.recommendedUrl) {
          setStaffPortalUrl(String(data.recommendedUrl));
        }
        if (data.isDevPreviewOrigin) {
          setStaffLinkHint('当前为开发预览地址，发给外部员工手机请使用已发布共享链接或本地客户端局域网地址');
        } else if (data.isLoopbackOrigin && data.lanUrls?.length > 0) {
          setStaffLinkHint('已自动切换为局域网可访问 IP，避免复制 127.0.0.1 导致手机无法打开');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const activeEmployees = employees.filter((e) => e.isActive);

  const fetchOverviewData = useCallback(async () => {
    const res = await customFetch(`${apiBasePath}/overview`);
    if (!res.ok) return;
    const data = await res.json();
    setOverview(data.overview);
    setPerformance(data.performance || []);
    const empList = (data.employees || []) as EmployeeAccount[];
    setEmployees(empList);
    setScriptDraft(data.overview?.inviteScriptTemplate || '');
    setTargetEmployeeId((prev) => {
      if (prev && empList.some((e) => e.id === prev && e.isActive)) return prev;
      const firstActive = empList.find((e) => e.isActive);
      return firstActive ? firstActive.id : 0;
    });
  }, [apiBasePath, customFetch]);

  const fetchPoolStreamers = useCallback(async () => {
    setLoadingStreamers(true);
    try {
      const qs = new URLSearchParams({
        bucket,
        page: String(page),
        pageSize: '50',
      });
      if (qualificationFilter) qs.set('qualification', qualificationFilter);
      if (regionFilter) qs.set('region', regionFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (employeeFilter > 0 && bucket !== 'public_pool') {
        qs.set('employeeId', String(employeeFilter));
      }
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const res = await customFetch(`${apiBasePath}/streamers?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      setStreamers(data.items || []);
      setTotalItems(data.total || 0);
      setTotalPages(data.totalPages || 1);
      if (data.facets?.regions) {
        setAvailableRegions(data.facets.regions);
      }
      setSelectedIds(new Set());
    } finally {
      setLoadingStreamers(false);
    }
  }, [apiBasePath, customFetch, bucket, page, qualificationFilter, regionFilter, statusFilter, employeeFilter, searchQuery]);

  const fetchLogs = useCallback(async () => {
    if (logMode === 'dispatch') {
      const qs = new URLSearchParams({ limit: '200' });
      if (logActionFilter) qs.set('actionType', logActionFilter);
      if (logEmployeeFilter > 0) qs.set('employeeId', String(logEmployeeFilter));
      if (logSearch.trim()) qs.set('search', logSearch.trim());
      const res = await customFetch(`${apiBasePath}/logs?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setDispatchLogs(data.items || []);
        setDispatchLogsTotal(data.total || 0);
      }
    } else {
      const qs = new URLSearchParams({ limit: '150' });
      if (logEmployeeFilter > 0) qs.set('employeeId', String(logEmployeeFilter));
      const res = await customFetch(`${apiBasePath}/staff-logs?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setStaffOpLogs(data.items || []);
      }
    }
  }, [apiBasePath, customFetch, logMode, logActionFilter, logEmployeeFilter, logSearch]);

  useEffect(() => {
    fetchOverviewData();
  }, [fetchOverviewData]);

  useEffect(() => {
    if (subTab === 'pool') {
      fetchPoolStreamers();
      if (!isTenantMode) {
        // 每次切入公共池时自动静默同步一次核验合格主播库，确保最新核验数据无缝入池
        customFetch(`${apiBasePath}/sync-from-collector`, { method: 'POST' })
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (data?.newlyAdded && data.newlyAdded > 0) {
              setOverview(data.overview);
              fetchPoolStreamers();
            }
          })
          .catch(() => {});
      }
    } else if (subTab === 'logs') {
      fetchLogs();
    } else {
      fetchOverviewData();
    }
  }, [subTab, fetchPoolStreamers, fetchLogs, fetchOverviewData, isTenantMode, apiBasePath, customFetch]);

  const handleCopyStaffPortalUrl = async () => {
    try {
      await navigator.clipboard.writeText(staffPortalUrl);
      setCopiedPortalUrl(true);
      setTimeout(() => setCopiedPortalUrl(false), 2000);
      onNotify('已复制员工手机端登录链接，可发送给员工在手机浏览器打开登录');
    } catch {
      onNotify('复制失败，请手动复制链接');
    }
  };

  const handleSyncFromCollector = async () => {
    const res = await customFetch(`${apiBasePath}/sync-from-collector`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      setOverview(data.overview);
      fetchPoolStreamers();
      onNotify(
        data.newlyAdded > 0
          ? `已同步 ${data.newlyAdded} 名新核验合格(可邀请/进阶邀请)主播进入公共池`
          : `已扫描 ${data.totalQualifiedScanned} 名合格主播，公共池已是最新状态`
      );
    }
  };

  const handleManualAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = manualHandlesInput
      .split(/[\r\n,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      onNotify('请输入至少一个可邀请主播 ID');
      return;
    }
    const res = await customFetch(`${apiBasePath}/manual-add-pool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handles: lines, inviteQualification: manualQualification }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '补录失败');
      return;
    }
    setOverview(data.overview);
    setManualHandlesInput('');
    setManualAddModalOpen(false);
    setBucket('public_pool');
    fetchPoolStreamers();
    onNotify(
      `成功录入 ${data.addedCount} 名${manualQualification === 'advanced_invitable' ? '进阶邀请' : '可邀请'}主播至总公共主播池`
    );
  };

  const handleManualAssign = async () => {
    if (selectedIds.size === 0) {
      onNotify('请先在表格中勾选要分配的主播');
      return;
    }
    if (!targetEmployeeId) {
      onNotify('请先选择目标员工（若无员工请先前往「员工账号管理」新增）');
      return;
    }
    setDispatchBusy(true);
    try {
      const res = await customFetch(`${apiBasePath}/assign/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignmentIds: Array.from(selectedIds),
          targetEmployeeId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '手动分配失败');
        return;
      }
      setOverview(data.overview);
      setPerformance(data.performance || []);
      await fetchPoolStreamers();
      onNotify(`已手动分配 ${data.assignedCount} 名主播给 ${data.targetEmployeeName}`);
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleRoundRobinAssign = async () => {
    const count = Math.floor(Number(roundRobinCount) || 0);
    if (count <= 0) {
      onNotify('请输入大于 0 的单次轮询分配数量');
      return;
    }
    setDispatchBusy(true);
    try {
      const res = await customFetch(`${apiBasePath}/assign/round-robin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ singleBatchCount: count }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '自动轮询分配失败');
        return;
      }
      setOverview(data.overview);
      setPerformance(data.performance || []);
      await fetchPoolStreamers();
      const detail = (data.breakdown || [])
        .map((b: { displayName: string; count: number }) => `${b.displayName}: ${b.count}人`)
        .join(' · ');
      onNotify(`自动轮询均分完成（共 ${data.assignedCount} 人）— ${detail}`);
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleRecycleIds = async (ids: number[]) => {
    if (ids.length === 0) {
      onNotify('请勾选要从员工名下收回的主播');
      return;
    }
    setDispatchBusy(true);
    try {
      const res = await customFetch(`${apiBasePath}/recycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignmentIds: ids }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '回收失败');
        return;
      }
      setOverview(data.overview);
      setPerformance(data.performance || []);
      await fetchPoolStreamers();
      onNotify(`已收回 ${data.recycledCount} 名主播并放回公共池（状态标记为：回收重分配）`);
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmpUsername.trim() || !newEmpPassword.trim()) {
      onNotify('请填写员工登录账号和初始密码');
      return;
    }
    setCreatingEmp(true);
    try {
      const res = await customFetch(`${apiBasePath}/employees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: newEmpUsername.trim(),
          displayName: newEmpDisplayName.trim() || newEmpUsername.trim(),
          password: newEmpPassword.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '新增员工失败');
        return;
      }
      setEmployees(data.employees || []);
      setOverview(data.overview);
      setNewEmpUsername('');
      setNewEmpDisplayName('');
      setNewEmpPassword('');
      fetchOverviewData();
      onNotify(`已创建员工账号 ${data.employee.displayName} (${data.employee.username})`);
    } finally {
      setCreatingEmp(false);
    }
  };

  const handleToggleEmployeeActive = async (emp: EmployeeAccount) => {
    const res = await customFetch(`${apiBasePath}/employees/${emp.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !emp.isActive }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '状态更新失败');
      return;
    }
    setEmployees(data.employees || []);
    setOverview(data.overview);
    setPerformance(data.performance || []);
    onNotify(
      !emp.isActive
        ? `已重新启用员工 ${emp.displayName}`
        : `已禁用员工 ${emp.displayName}（其手机端登录态已立即强制下线）`
    );
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPwdTarget || !resetPwdValue.trim()) return;
    const res = await customFetch(`${apiBasePath}/employees/${resetPwdTarget.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: resetPwdValue.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '重置密码失败');
      return;
    }
    onNotify(`已重置员工 ${resetPwdTarget.displayName} (${resetPwdTarget.username}) 的密码`);
    setResetPwdTarget(null);
    setResetPwdValue('');
  };

  const handleSaveScriptTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await customFetch(`${apiBasePath}/script-template`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: scriptDraft }),
    });
    const data = await res.json();
    if (res.ok) {
      setOverview((prev) =>
        prev ? { ...prev, inviteScriptTemplate: data.inviteScriptTemplate } : prev
      );
      setScriptModalOpen(false);
      onNotify('已更新员工端一键复制的全局邀约话术模板');
    }
  };

  const handleChangeAdminPwd = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwdEndpoint = isTenantMode ? '/api/tenant/auth/change-password' : '/api/auth/change-password';
    const res = await customFetch(pwdEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: oldAdminPwd, newPassword: newAdminPwd }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '密码修改失败');
      return;
    }
    setAdminPwdModalOpen(false);
    setOldAdminPwd('');
    setNewAdminPwd('');
    onNotify('总管理员密码修改成功');
  };

  const toggleRowSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allCurrentSelected =
    streamers.length > 0 && streamers.every((s) => selectedIds.has(s.id));

  const toggleSelectAllCurrent = () => {
    if (allCurrentSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(streamers.map((s) => s.id)));
    }
  };

  return (
    <div className="p-4 space-y-4 max-w-[1600px] mx-auto">
      {/* Top Pipeline KPI Strip + Mobile Portal Link Bar */}
      <div className="border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="space-y-0.5">
            <h1 className="text-sm font-bold text-slate-900">
              主播分配总管理系统 · 当前登录: {currentAdmin.displayName} ({currentAdmin.username})
            </h1>
            <p className="text-xs text-slate-500">
              业务全链路：采集地区 https://www.tikleap.com · 每次最多30人放入公会【邀请功能】核验 · 可邀请/进阶邀请自动入池分配
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center border border-slate-300 bg-slate-50 h-8 px-2.5 text-xs font-mono text-slate-700">
              <span className="text-slate-500 mr-1.5 font-sans">员工手机端入口:</span>
              {availableStaffUrls.length > 1 ? (
                <select
                  aria-label="选择员工手机端链接"
                  value={staffPortalUrl}
                  onChange={(e) => setStaffPortalUrl(e.target.value)}
                  className="bg-transparent text-xs font-mono text-slate-800 focus:outline-none max-w-[260px]"
                >
                  {availableStaffUrls.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="truncate max-w-[260px] select-all">{staffPortalUrl}</span>
              )}
            </div>
            <button
              type="button"
              onClick={handleCopyStaffPortalUrl}
              className="h-8 px-3 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copiedPortalUrl ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                  <span>已复制手机端链接</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制手机端入口</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenStaffPortalPreview}
              title={staffLinkHint || '全机型手机/浏览器均可直接打开登录'}
              className="h-8 px-3 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>打开员工端 (/staff)</span>
            </button>
            <button
              type="button"
              onClick={() => setScriptModalOpen(true)}
              className="h-8 px-3 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>邀约话术模板</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminPwdModalOpen(true)}
              className="h-8 px-3 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>改密</span>
            </button>
          </div>
        </div>

        {/* 6 Pipeline Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
          <div>
            <div className="text-slate-500">公共主播池可分配</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {(overview?.publicPoolAvailableCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              可邀请 {overview?.standardInvitablePoolCount ?? 0} · 进阶邀请 {overview?.advancedInvitablePoolCount ?? 0} · 回收 {overview?.recycledPoolCount ?? 0}
            </div>
          </div>

          <div>
            <div className="text-slate-500">员工名下已分配</div>
            <div className="text-xl font-bold font-mono tabular-nums text-blue-700 mt-0.5">
              {(overview?.assignedActiveCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">待员工首次触达</div>
          </div>

          <div>
            <div className="text-slate-500">邀约进行中</div>
            <div className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-0.5">
              {(overview?.invitingCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">员工正在建联跟进</div>
          </div>

          <div>
            <div className="text-slate-500">累计邀约成功</div>
            <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
              {(overview?.inviteSuccessCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">成功签约入会主播</div>
          </div>

          <div>
            <div className="text-slate-500">邀约失败</div>
            <div className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-0.5">
              {(overview?.inviteFailedCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">支持收回重分配</div>
          </div>

          <div>
            <div className="text-slate-500">启用员工 / 总员工</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {overview?.activeEmployeesCount ?? 0} / {overview?.totalEmployeesCount ?? 0}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">独立账号权限隔离</div>
          </div>
        </div>
      </div>

      {/* Sub-Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex items-center gap-1 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubTab('pool')}
            className={`h-8 px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'pool'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>主播分配与公共池</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('performance')}
            className={`h-8 px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'performance'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>员工邀约业绩看板</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('employees')}
            className={`h-8 px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'employees'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>员工账号管理 ({employees.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('logs')}
            className={`h-8 px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'logs'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ScrollText className="w-3.5 h-3.5" />
            <span>分配记录与操作日志</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            fetchOverviewData();
            if (subTab === 'pool') fetchPoolStreamers();
            if (subTab === 'logs') fetchLogs();
          }}
          className="h-8 px-3 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>刷新数据</span>
        </button>
      </div>

      {/* ==================== SUB-TAB 1: 主播分配与公共池 ==================== */}
      {subTab === 'pool' && (
        <div className="border border-slate-200 bg-white">
          {/* Pool Scope & Filter Bar */}
          <div className="p-3.5 border-b border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Bucket Selector */}
              <div className="flex items-center gap-1 bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setBucket('public_pool');
                    setStatusFilter('');
                    setEmployeeFilter(0);
                    setPage(1);
                  }}
                  className={`h-7 px-3 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    bucket === 'public_pool'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  公共主播池 · 待分配 ({overview?.publicPoolAvailableCount ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBucket('assigned_all');
                    setStatusFilter('');
                    setPage(1);
                  }}
                  className={`h-7 px-3 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    bucket === 'assigned_all'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  已分配员工名下 (支持收回重分配)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBucket('all');
                    setStatusFilter('');
                    setPage(1);
                  }}
                  className={`h-7 px-3 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    bucket === 'all'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  总池全部主播 ({overview?.totalPoolStreamers ?? 0})
                </button>
              </div>

              {/* Sync & Manual Add */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncFromCollector}
                  className="h-7 px-3 text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-xs"
                  title="立即扫描采集库并将所有可邀请、进阶邀请的主播同步导入公海池"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
                  <span>🦁 立即同步采集合格库入池</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManualAddModalOpen(true)}
                  className="h-7 px-2.5 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>手动录入可邀约主播</span>
                </button>
              </div>
            </div>

            {/* Dispatch Operations Toolbar + Filters */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              {bucket === 'public_pool' ? (
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  {/* Manual Assign */}
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-600 font-medium whitespace-nowrap">手动分配给:</span>
                    <select
                      value={targetEmployeeId}
                      onChange={(e) => setTargetEmployeeId(Number(e.target.value))}
                      className="h-8 px-2 border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-slate-900"
                    >
                      {activeEmployees.length === 0 ? (
                        <option value={0}>暂无启用员工 (请先新增员工)</option>
                      ) : (
                        activeEmployees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.displayName} ({emp.username}) — 已分 {emp.assignedCount} 人
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={dispatchBusy || selectedIds.size === 0 || !targetEmployeeId}
                      onClick={handleManualAssign}
                      className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white font-semibold whitespace-nowrap cursor-pointer"
                    >
                      手动分配选中 ({selectedIds.size})
                    </button>
                  </div>

                  <span className="text-slate-300 hidden sm:inline">|</span>

                  {/* Auto Round-Robin Equal Dispatch */}
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-600 font-medium whitespace-nowrap">
                      自动轮询单次数量:
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={roundRobinCount}
                      onChange={(e) => setRoundRobinCount(e.target.value)}
                      className="w-20 h-8 px-2 font-mono tabular-nums border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                    <button
                      type="button"
                      disabled={dispatchBusy || activeEmployees.length === 0}
                      onClick={handleRoundRobinAssign}
                      className="h-8 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-45 text-white font-semibold whitespace-nowrap cursor-pointer"
                    >
                      自动轮询均分 ({activeEmployees.length}名启用员工)
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={dispatchBusy || selectedIds.size === 0}
                    onClick={() => handleRecycleIds(Array.from(selectedIds))}
                    className="h-8 px-3 bg-amber-700 hover:bg-amber-800 disabled:opacity-45 text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>收回选中放回公共池 ({selectedIds.size})</span>
                  </button>

                  <select
                    value={employeeFilter}
                    onChange={(e) => {
                      setEmployeeFilter(Number(e.target.value));
                      setPage(1);
                    }}
                    className="h-8 px-2 border border-slate-300 bg-white text-slate-800 text-xs focus:outline-none"
                  >
                    <option value={0}>全部员工</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.displayName} ({emp.username}){!emp.isActive ? ' [已禁用]' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Right Filters */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={regionFilter}
                  onChange={(e) => {
                    setRegionFilter(e.target.value);
                    setPage(1);
                  }}
                  aria-label="按地区筛选"
                  className="h-8 px-2 border border-slate-300 bg-white text-slate-800 text-xs focus:outline-none"
                >
                  <option value="">全部地区</option>
                  {availableRegions.map((reg) => (
                    <option key={reg} value={reg}>
                      地区: {reg}
                    </option>
                  ))}
                </select>

                <select
                  value={qualificationFilter}
                  onChange={(e) => {
                    setQualificationFilter(e.target.value);
                    setPage(1);
                  }}
                  className="h-8 px-2 border border-slate-300 bg-white text-slate-800 text-xs focus:outline-none"
                >
                  <option value="">全部合格资格</option>
                  <option value="advanced_invitable">仅看进阶邀请</option>
                  <option value="invitable">仅看常规可邀请</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="h-8 px-2 border border-slate-300 bg-white text-slate-800 text-xs focus:outline-none"
                >
                  <option value="">全部状态</option>
                  {ALL_DISPATCH_STATUSES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    placeholder="搜主播ID / 昵称 / 备注"
                    className="h-8 w-48 pl-8 pr-2 border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-slate-900"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* High-Density Streamers Dispatch Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                  <th className="py-2.5 px-3 w-9">
                    <input
                      type="checkbox"
                      checked={allCurrentSelected}
                      onChange={toggleSelectAllCurrent}
                      aria-label="全选当前页"
                      className="w-3.5 h-3.5 accent-slate-900 cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">主播ID</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">昵称</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">区域</th>
                  <th className="py-2.5 px-2 font-semibold text-right whitespace-nowrap">粉丝数</th>
                  <th className="py-2.5 px-2 font-semibold text-right whitespace-nowrap">今日钻石</th>
                  <th className="py-2.5 px-2 font-semibold text-right whitespace-nowrap">今日收益</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">邀请资格</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">主播状态</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">当前归属员工</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">入池 / 分配时间</th>
                  <th className="py-2.5 px-2 font-semibold text-right whitespace-nowrap">回收次数</th>
                  <th className="py-2.5 px-2 font-semibold whitespace-nowrap">跟进 / 核验备注</th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingStreamers ? (
                  <tr>
                    <td colSpan={14} className="py-10 text-center text-slate-400">
                      正在加载主播分配池数据...
                    </td>
                  </tr>
                ) : streamers.length === 0 ? (
                  <tr>
                    <td colSpan={14} className="py-12 text-center space-y-2">
                      <div className="text-slate-600 font-medium">
                        {bucket === 'public_pool'
                          ? '公共主播池当前暂无待分配主播'
                          : '当前筛选条件下暂无主播记录'}
                      </div>
                      <div className="text-slate-400">
                        采集主播经公会后台【邀请功能】批量查询为「可邀请」或「进阶邀请」后将自动流入此处，您也可点击右上角「同步核验合格库入池」或「手动录入可邀约主播」。
                      </div>
                    </td>
                  </tr>
                ) : (
                  streamers.map((item) => {
                    const stMeta = getDispatchStatusMeta(item.dispatchStatus);
                    const isChecked = selectedIds.has(item.id);
                    const isAdvanced = item.inviteQualification === 'advanced_invitable';
                    return (
                      <tr
                        key={item.id}
                        className={`hover:bg-slate-50/90 transition-colors ${
                          isChecked ? 'bg-blue-50/50' : ''
                        }`}
                      >
                        <td className="py-2 px-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleRowSelect(item.id)}
                            className="w-3.5 h-3.5 accent-slate-900 cursor-pointer"
                          />
                        </td>
                        <td className="py-2 px-2 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          <span>@{item.streamerUid}</span>
                          {item.isContacted && (
                            <span className="ml-1.5 text-[10px] font-sans font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                              已建联
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-slate-700 max-w-[140px] truncate">
                          {item.nickname}
                        </td>
                        <td className="py-2 px-2 font-mono text-slate-600 whitespace-nowrap">
                          {item.region || '-'}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-right text-slate-800">
                          {item.followers.toLocaleString()}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-right font-semibold text-slate-900">
                          {Number(item.todayDiamonds ?? item.coins ?? 0).toLocaleString()}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-right text-emerald-700">
                          {Number(item.todayEarnings || 0) > 0 ? `$${Number(item.todayEarnings).toLocaleString()}` : '-'}
                        </td>
                        <td
                          className={`py-2 px-2 font-semibold whitespace-nowrap ${
                            isAdvanced ? 'text-indigo-700' : 'text-emerald-700'
                          }`}
                        >
                          {isAdvanced ? '进阶邀请' : '可邀请'}
                        </td>
                        <td className={`py-2 px-2 font-semibold whitespace-nowrap ${stMeta.textColorClass}`}>
                          {stMeta.label}
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap text-slate-800">
                          {item.assignedEmployeeId ? (
                            <span>
                              {item.assignedEmployeeName}{' '}
                              <span className="font-mono text-slate-500">
                                ({item.assignedEmployeeUsername})
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400">公共池待分配</span>
                          )}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {item.assignedAtText || item.enteredPoolAtText}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-right text-slate-600">
                          {item.recycleCount}
                        </td>
                        <td className="py-2 px-2 text-slate-600 max-w-[220px] truncate">
                          {item.staffRemark || item.verifyNote || '-'}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-2">
                          {item.assignedEmployeeId !== null ? (
                            <button
                              type="button"
                              onClick={() => handleRecycleIds([item.id])}
                              className="text-amber-700 hover:text-amber-900 underline font-medium cursor-pointer"
                            >
                              收回重分配
                            </button>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Table Pagination Footer */}
          <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
            <span>
              共 {totalItems.toLocaleString()} 名主播 · 已勾选 {selectedIds.size} 项
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
              >
                上一页
              </button>
              <span>
                第 {page} / {totalPages} 页
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
              >
                下一页
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== SUB-TAB 2: 员工邀约业绩看板 ==================== */}
      {subTab === 'performance' && (
        <div className="border border-slate-200 bg-white">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">员工邀约业绩看板</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                实时统计每位员工当前名下分配数量、邀约成功数量与转化成功率
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                  <th className="py-2.5 px-4 font-semibold whitespace-nowrap">排名</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">员工姓名 / 账号</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">账号状态</th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                    当前名下分配数量
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                    历史累计分配数
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                    邀约进行中
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                    邀约成功数量
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                    邀约失败数
                  </th>
                  <th className="py-2.5 px-4 font-semibold whitespace-nowrap w-52">
                    邀约成功率
                  </th>
                  <th className="py-2.5 px-4 font-semibold text-right whitespace-nowrap">
                    明细管理
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {performance.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-500">
                      暂无员工数据，请先前往「员工账号管理」创建员工账号
                    </td>
                  </tr>
                ) : (
                  performance.map((row, index) => (
                    <tr key={row.employeeId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono font-bold tabular-nums text-slate-700">
                        #{index + 1}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">
                        {row.displayName}{' '}
                        <span className="font-mono font-normal text-slate-500">
                          ({row.username})
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            row.isActive
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-400 font-medium'
                          }
                        >
                          {row.isActive ? '正常启用' : '已禁用'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right font-semibold text-slate-900">
                        {row.currentAssignedCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-600">
                        {row.cumulativeDispatchedCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-amber-700">
                        {row.invitingCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right font-bold text-emerald-700">
                        {row.inviteSuccessCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-rose-700">
                        {row.inviteFailedCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-2 bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-emerald-600"
                              style={{ width: `${Math.min(100, row.successRate)}%` }}
                            />
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 w-12 text-right">
                            {row.successRate.toFixed(1)}%
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setBucket('assigned_all');
                            setEmployeeFilter(row.employeeId);
                            setSubTab('pool');
                          }}
                          className="text-blue-700 hover:text-blue-900 underline font-medium cursor-pointer"
                        >
                          查看名下主播
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== SUB-TAB 3: 员工账号管理 ==================== */}
      {subTab === 'employees' && (
        <div className="space-y-4">
          {/* Create Employee Form */}
          <form
            onSubmit={handleCreateEmployee}
            className="border border-slate-200 bg-white p-4 flex flex-wrap items-end gap-3"
          >
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700">
                新增员工登录账号 (英文/数字)
              </label>
              <input
                type="text"
                value={newEmpUsername}
                onChange={(e) => setNewEmpUsername(e.target.value)}
                placeholder="例如: emp01"
                className="h-8 w-44 px-2.5 text-xs font-mono border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700">
                员工姓名 / 经纪人花名
              </label>
              <input
                type="text"
                value={newEmpDisplayName}
                onChange={(e) => setNewEmpDisplayName(e.target.value)}
                placeholder="例如: 阿泽-TR组"
                className="h-8 w-44 px-2.5 text-xs border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700">初始登录密码</label>
              <input
                type="text"
                value={newEmpPassword}
                onChange={(e) => setNewEmpPassword(e.target.value)}
                placeholder="至少 4 位密码"
                className="h-8 w-44 px-2.5 text-xs font-mono border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={creatingEmp}
              className="h-8 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{creatingEmp ? '创建中...' : '新增员工账号'}</span>
            </button>

            <span className="text-xs text-slate-500 ml-auto">
              权限隔离说明：员工登录手机端后仅能查看和跟进分配给自己名下的主播，无权查看公共池、导出CSV或管理账号。
            </span>
          </form>

          {/* Employee Accounts Table */}
          <div className="border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                  <th className="py-2.5 px-4 font-semibold">ID</th>
                  <th className="py-2.5 px-3 font-semibold">登录账号</th>
                  <th className="py-2.5 px-3 font-semibold">员工姓名</th>
                  <th className="py-2.5 px-3 font-semibold">状态</th>
                  <th className="py-2.5 px-3 font-semibold text-right">当前名下主播</th>
                  <th className="py-2.5 px-3 font-semibold text-right">邀约成功</th>
                  <th className="py-2.5 px-3 font-semibold text-right">成功率</th>
                  <th className="py-2.5 px-4 font-semibold text-right">账号操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {employees.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      尚未创建员工账号，请在上方表单新增员工
                    </td>
                  </tr>
                ) : (
                  employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                        {emp.id}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                        {emp.username}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {emp.displayName}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={
                            emp.isActive
                              ? 'text-emerald-700 font-semibold'
                              : 'text-rose-700 font-semibold'
                          }
                        >
                          {emp.isActive ? '启用中' : '已禁用 (禁止登录/不参与轮询)'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-800">
                        {emp.assignedCount}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-emerald-700 font-semibold">
                        {emp.successCount}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-800">
                        {emp.successRate.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          onClick={() => {
                            setResetPwdTarget(emp);
                            setResetPwdValue('');
                          }}
                          className="text-blue-700 hover:text-blue-900 underline font-medium cursor-pointer"
                        >
                          重置密码
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleEmployeeActive(emp)}
                          className={
                            emp.isActive
                              ? 'text-rose-700 hover:text-rose-900 underline font-medium cursor-pointer'
                              : 'text-emerald-700 hover:text-emerald-900 underline font-medium cursor-pointer'
                          }
                        >
                          {emp.isActive ? '禁用账号' : '启用账号'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== SUB-TAB 4: 分配记录与操作日志 ==================== */}
      {subTab === 'logs' && (
        <div className="border border-slate-200 bg-white">
          <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setLogMode('dispatch')}
                className={`h-7 px-3 text-xs font-semibold cursor-pointer ${
                  logMode === 'dispatch'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                分配与回收记录日志 ({dispatchLogsTotal})
              </button>
              <button
                type="button"
                onClick={() => setLogMode('staff_ops')}
                className={`h-7 px-3 text-xs font-semibold cursor-pointer ${
                  logMode === 'staff_ops'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                员工移动端操作日志
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {logMode === 'dispatch' && (
                <select
                  value={logActionFilter}
                  onChange={(e) => setLogActionFilter(e.target.value)}
                  className="h-8 px-2 border border-slate-300 bg-white text-slate-800"
                >
                  <option value="">全部动作</option>
                  <option value="manual_assign">手动分配</option>
                  <option value="round_robin_assign">自动轮询分配</option>
                  <option value="recycle">回收重分配</option>
                </select>
              )}

              <select
                value={logEmployeeFilter}
                onChange={(e) => setLogEmployeeFilter(Number(e.target.value))}
                className="h-8 px-2 border border-slate-300 bg-white text-slate-800"
              >
                <option value={0}>全部员工</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.displayName} ({emp.username})
                  </option>
                ))}
              </select>

              {logMode === 'dispatch' && (
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="搜主播ID / 分配对象"
                  className="h-8 w-44 px-2.5 border border-slate-300 bg-white text-slate-900"
                />
              )}
            </div>
          </div>

          {logMode === 'dispatch' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                    <th className="py-2.5 px-4 font-semibold whitespace-nowrap">时间</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">动作类型</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">主播ID</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">谁分配 (操作管理员)</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">分给谁 / 回收流向</th>
                    <th className="py-2.5 px-4 font-semibold whitespace-nowrap">批次号</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dispatchLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-500">
                        暂无分配或回收记录
                      </td>
                    </tr>
                  ) : (
                    dispatchLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50">
                        <td className="py-2 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {log.createdTimeText}
                        </td>
                        <td className="py-2 px-3 font-semibold text-slate-800 whitespace-nowrap">
                          {getDispatchActionLabel(log.actionType)}
                        </td>
                        <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          @{log.streamerUid}
                        </td>
                        <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                          {log.operatorName}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                          {log.targetEmployeeName}
                        </td>
                        <td className="py-2 px-4 font-mono text-slate-400 whitespace-nowrap">
                          {log.batchId}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                    <th className="py-2.5 px-4 font-semibold whitespace-nowrap">操作时间</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">员工</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">操作类型</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">关联主播ID</th>
                    <th className="py-2.5 px-4 font-semibold whitespace-nowrap">状态变更 / 详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {staffOpLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500">
                        暂无员工移动端操作记录
                      </td>
                    </tr>
                  ) : (
                    staffOpLogs.map((op) => (
                      <tr key={op.id} className="hover:bg-slate-50">
                        <td className="py-2 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {op.createdTimeText}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                          {op.employeeName} ({op.employeeUsername})
                        </td>
                        <td className="py-2 px-3 text-slate-800 whitespace-nowrap">
                          {op.operationType === 'login'
                            ? '员工登录'
                            : op.operationType === 'update_status'
                            ? '修改邀约状态'
                            : op.operationType === 'contact_tiktok'
                            ? '点击跳转 TikTok 建联'
                            : '复制邀约话术'}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-900 whitespace-nowrap">
                          {op.streamerUid ? `@${op.streamerUid}` : '-'}
                        </td>
                        <td className="py-2 px-4 text-slate-600">
                          {op.oldStatus && op.newStatus
                            ? `${getDispatchStatusMeta(op.oldStatus as DispatchStatusCode).label} → ${
                                getDispatchStatusMeta(op.newStatus as DispatchStatusCode).label
                              } (${op.detail})`
                            : op.detail}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Modal: Reset Employee Password */}
      {resetPwdTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleConfirmResetPassword}
            className="w-full max-w-sm bg-white border border-slate-200 p-5 shadow-xl space-y-4"
          >
            <h3 className="text-sm font-bold text-slate-900">
              重置员工密码 · {resetPwdTarget.displayName} ({resetPwdTarget.username})
            </h3>
            <p className="text-xs text-slate-500">
              重置后该员工已登录的手机浏览器会话将自动下线，需凭新密码重新登录。
            </p>
            <input
              type="text"
              autoFocus
              value={resetPwdValue}
              onChange={(e) => setResetPwdValue(e.target.value)}
              placeholder="请输入新密码（至少 4 位）"
              className="w-full h-9 px-3 text-xs font-mono border border-slate-300 focus:outline-none focus:border-slate-900"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPwdTarget(null)}
                className="h-8 px-3 text-xs border border-slate-300 bg-white text-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                确认重置密码
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Manual Add Qualified Streamers to Public Pool */}
      {manualAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleManualAddSubmit}
            className="w-full max-w-md bg-white border border-slate-200 p-5 shadow-xl space-y-4"
          >
            <h3 className="text-sm font-bold text-slate-900">手动补录可邀约主播至公共池</h3>
            <p className="text-xs text-slate-500">
              每行输入一个核验合格的主播 TikTok 用户名，录入后状态为「待分配」。
            </p>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-600 font-medium">邀请资格类型:</span>
              <select
                value={manualQualification}
                onChange={(e) =>
                  setManualQualification(
                    e.target.value === 'advanced_invitable' ? 'advanced_invitable' : 'invitable'
                  )
                }
                className="h-8 px-2 border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              >
                <option value="invitable">常规可邀请 (可邀请)</option>
                <option value="advanced_invitable">进阶邀请 (高潜主播)</option>
              </select>
            </div>
            <textarea
              rows={6}
              value={manualHandlesInput}
              onChange={(e) => setManualHandlesInput(e.target.value)}
              placeholder={'07gozde\nallahmdullah2211\nsandyastur'}
              className="w-full p-2.5 text-xs font-mono border border-slate-300 focus:outline-none focus:border-slate-900"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setManualAddModalOpen(false)}
                className="h-8 px-3 text-xs border border-slate-300 bg-white text-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                录入公共池
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Global Invite Script Template */}
      {scriptModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleSaveScriptTemplate}
            className="w-full max-w-lg bg-white border border-slate-200 p-5 shadow-xl space-y-4"
          >
            <h3 className="text-sm font-bold text-slate-900">配置员工手机端「复制邀约话术」模板</h3>
            <p className="text-xs text-slate-500">
              支持变量占位符：<span className="font-mono text-slate-800">{'{unique_id}'}</span>（自动替换为主播账号）与{' '}
              <span className="font-mono text-slate-800">{'{nickname}'}</span>（自动替换为主播昵称）。
            </p>
            <textarea
              rows={5}
              value={scriptDraft}
              onChange={(e) => setScriptDraft(e.target.value)}
              className="w-full p-3 text-xs border border-slate-300 leading-relaxed focus:outline-none focus:border-slate-900"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setScriptModalOpen(false)}
                className="h-8 px-3 text-xs border border-slate-300 bg-white text-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                保存话术模板
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Change Admin Own Password */}
      {adminPwdModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleChangeAdminPwd}
            className="w-full max-w-sm bg-white border border-slate-200 p-5 shadow-xl space-y-3.5"
          >
            <h3 className="text-sm font-bold text-slate-900">
              {isTenantMode ? '修改登录密码' : '修改总管理员登录密码'}
            </h3>
            <input
              type="password"
              value={oldAdminPwd}
              onChange={(e) => setOldAdminPwd(e.target.value)}
              placeholder="当前原密码"
              className="w-full h-9 px-3 text-xs font-mono border border-slate-300 focus:outline-none focus:border-slate-900"
            />
            <input
              type="password"
              value={newAdminPwd}
              onChange={(e) => setNewAdminPwd(e.target.value)}
              placeholder="新密码（至少 4 位）"
              className="w-full h-9 px-3 text-xs font-mono border border-slate-300 focus:outline-none focus:border-slate-900"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAdminPwdModalOpen(false)}
                className="h-8 px-3 text-xs border border-slate-300 bg-white text-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                保存新密码
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
