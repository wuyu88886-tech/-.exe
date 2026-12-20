import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  ExternalLink,
  RefreshCw,
  Play,
  Pause,
  AlertTriangle,
  Copy,
  Check,
  ShieldCheck,
  RotateCcw,
  ArrowRight,
  Download,
  Users,
  UserPlus,
  KeyRound,
  Smartphone,
  Search,
} from 'lucide-react';
import type {
  CollectorConfig,
  ExternalBridgeStatus,
  NavTabId,
} from '../types';
import type { EmployeeAccount, PoolStreamerItem } from '../dispatchTypes';
import { apiFetch } from '../authClient';

interface WorkbenchViewProps {
  config: CollectorConfig;
  totalStreamersCount: number;
  pendingVerifyCount: number;
  standardInvitableCount: number;
  advancedInvitableCount: number;
  dispatchPoolCount: number;
  isCollecting: boolean;
  externalBridge: ExternalBridgeStatus | null;
  probingProxy: boolean;
  isMasterEdition?: boolean;
  dispatchApiBase?: string;
  customFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  isTenantMode?: boolean;
  onToggleCollecting: () => Promise<void> | void;
  onDetectPcLocation: () => Promise<boolean>;
  onUpdateMinCoins: (minCoins: number) => Promise<void>;
  onUnfreezeQueue: (resume?: boolean) => Promise<void>;
  onRefreshSummary: () => Promise<void>;
  onNavigateTab: (tab: NavTabId) => void;
  onNotify: (msg: string) => void;
}

const MIN_COIN_PRESETS = [0, 500, 1000, 5000];

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  config,
  totalStreamersCount,
  pendingVerifyCount,
  standardInvitableCount,
  advancedInvitableCount,
  dispatchPoolCount,
  isCollecting,
  externalBridge,
  probingProxy,
  isMasterEdition = true,
  dispatchApiBase = '/api/admin/dispatch',
  customFetch = apiFetch,
  isTenantMode = false,
  onToggleCollecting,
  onDetectPcLocation,
  onUpdateMinCoins,
  onUnfreezeQueue,
  onRefreshSummary,
  onNavigateTab,
  onNotify,
}) => {
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [minCoinsInput, setMinCoinsInput] = useState<string>(() =>
    String(Math.max(0, Number(config.minCoins) || 0))
  );
  const [savingMinCoins, setSavingMinCoins] = useState(false);
  const [unfreezing, setUnfreezing] = useState(false);

  // 首页员工创建与主播分配状态
  const [employees, setEmployees] = useState<EmployeeAccount[]>([]);
  const [poolStreamers, setPoolStreamers] = useState<PoolStreamerItem[]>([]);
  const [poolTotalCount, setPoolTotalCount] = useState(0);
  const [loadingDispatch, setLoadingDispatch] = useState(false);
  const [newEmpUsername, setNewEmpUsername] = useState('');
  const [newEmpDisplayName, setNewEmpDisplayName] = useState('');
  const [newEmpPassword, setNewEmpPassword] = useState('');
  const [creatingEmp, setCreatingEmp] = useState(false);
  const [resetPwdEmpId, setResetPwdEmpId] = useState<number | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState('');
  const [copiedStaffUrl, setCopiedStaffUrl] = useState(false);
  const [selectedPoolIds, setSelectedPoolIds] = useState<Set<number>>(new Set());
  const [targetEmployeeId, setTargetEmployeeId] = useState<number>(0);
  const [roundRobinCount, setRoundRobinCount] = useState('10');
  const [assignBusy, setAssignBusy] = useState(false);
  const [poolQualFilter, setPoolQualFilter] = useState('');
  const [poolRegionFilter, setPoolRegionFilter] = useState('');
  const [poolAvailableRegions, setPoolAvailableRegions] = useState<string[]>([]);
  const [poolSearch, setPoolSearch] = useState('');

  const checkTmV3Ready = (): boolean => {
    if (typeof window === 'undefined') return false;
    const win = window as unknown as {
      __GL_TM_CONSOLE_READY__?: boolean;
      __GL_TM_VERSION__?: string;
    };
    const attr = document.documentElement.getAttribute('data-gl-tm-ready');
    return attr === '3.5.0' || (Boolean(win.__GL_TM_CONSOLE_READY__) && win.__GL_TM_VERSION__ === '3.5.0');
  };

  const [tmConsoleReady, setTmConsoleReady] = useState<boolean>(checkTmV3Ready);

  const loadHomepageDispatchData = useCallback(async (syncFirst = false) => {
    if (!isMasterEdition) return;
    setLoadingDispatch(true);
    try {
      if (syncFirst && !isTenantMode) {
        await customFetch(`${dispatchApiBase}/sync-from-collector`, { method: 'POST' }).catch(() => {});
      }
      const qs = new URLSearchParams({ bucket: 'public_pool', page: '1', pageSize: '30' });
      if (poolQualFilter) qs.set('qualification', poolQualFilter);
      if (poolRegionFilter) qs.set('region', poolRegionFilter);
      if (poolSearch.trim()) qs.set('search', poolSearch.trim());

      const [empRes, poolRes] = await Promise.all([
        customFetch(`${dispatchApiBase}/employees`),
        customFetch(`${dispatchApiBase}/streamers?${qs.toString()}`),
      ]);
      if (empRes.ok) {
        const empData = await empRes.json();
        const empList = (empData.employees || []) as EmployeeAccount[];
        setEmployees(empList);
        setTargetEmployeeId((prev) => {
          if (prev && empList.some((e) => e.id === prev && e.isActive)) return prev;
          const firstActive = empList.find((e) => e.isActive);
          return firstActive ? firstActive.id : 0;
        });
      }
      if (poolRes.ok) {
        const pData = await poolRes.json();
        setPoolStreamers(pData.items || []);
        setPoolTotalCount(pData.total || 0);
        if (pData.facets?.regions) {
          setPoolAvailableRegions(pData.facets.regions);
        }
        setSelectedPoolIds(new Set());
      }
    } finally {
      setLoadingDispatch(false);
    }
  }, [isMasterEdition, isTenantMode, dispatchApiBase, customFetch, poolQualFilter, poolRegionFilter, poolSearch]);

  useEffect(() => {
    void loadHomepageDispatchData(false);
  }, [loadHomepageDispatchData, dispatchPoolCount]);

  useEffect(() => {
    setMinCoinsInput(String(Math.max(0, Number(config.minCoins) || 0)));
  }, [config.minCoins]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const checkReady = () => {
      if (checkTmV3Ready()) setTmConsoleReady(true);
    };
    checkReady();
    const onReadyEvent = () => {
      if (checkTmV3Ready()) setTmConsoleReady(true);
    };
    window.addEventListener('__GL_TM_CONSOLE_READY_EVENT__', onReadyEvent);
    const timer = setInterval(checkReady, 1500);
    return () => {
      window.removeEventListener('__GL_TM_CONSOLE_READY_EVENT__', onReadyEvent);
      clearInterval(timer);
    };
  }, []);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';
  const userscriptUrl = `/api/external-bridge/userscript.user.js?origin=${encodeURIComponent(origin)}`;
  const consoleInjectSnippet = `fetch('${origin}/api/external-bridge/userscript.user.js?origin=${encodeURIComponent(
    origin
  )}').then(r=>r.text()).then(eval);`;

  const handleCopyExtUrl = async () => {
    try {
      await navigator.clipboard.writeText('chrome://extensions/');
      onNotify('已复制 chrome://extensions/ ，请粘贴到 Chrome 地址栏打开并开启篡改猴的「允许用户脚本」');
    } catch {
      onNotify('请手动在 Chrome 地址栏输入 chrome://extensions/ 或右键篡改猴图标 → 管理扩展程序');
    }
  };

  const handleCopySyncScript = async () => {
    try {
      await navigator.clipboard.writeText(consoleInjectSnippet);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2000);
      onNotify('已复制外置 Chrome 同步脚本，可在本地 Chrome 控制台粘贴或安装油猴脚本');
    } catch {
      onNotify('复制失败，请手动下载油猴脚本文件');
    }
  };

  const handleApplyMinCoins = async (targetVal?: number) => {
    const parsed =
      targetVal !== undefined
        ? Math.max(0, Math.floor(targetVal))
        : Math.max(0, Math.floor(Number(minCoinsInput) || 0));
    setMinCoinsInput(String(parsed));
    setSavingMinCoins(true);
    try {
      await onUpdateMinCoins(parsed);
    } finally {
      setSavingMinCoins(false);
    }
  };

  const handleResetAllData = async () => {
    if (isTenantMode) {
      onNotify('子后台无权执行全局清空重置操作');
      setConfirmReset(false);
      return;
    }
    setResetting(true);
    try {
      const res = await customFetch('/api/collector/reset', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        setConfirmReset(false);
        onNotify(
          data.message || '已全量清空所有主播、分配池及员工账号，系统已重新初始化'
        );
        await onRefreshSummary();
      } else {
        onNotify(data.error || '全量重置失败');
      }
    } finally {
      setResetting(false);
    }
  };

  const handleUnfreeze = async (resume = true) => {
    setUnfreezing(true);
    try {
      await onUnfreezeQueue(resume);
    } finally {
      setUnfreezing(false);
    }
  };

  const fallbackStaffUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/staff` : '/staff';
  const [staffPortalUrl, setStaffPortalUrl] = useState<string>(fallbackStaffUrl);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/network/staff-links')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.ok && data.recommendedUrl) {
          setStaffPortalUrl(String(data.recommendedUrl));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const activeEmployees = employees.filter((e) => e.isActive);
  const allPoolSelected =
    poolStreamers.length > 0 && poolStreamers.every((s) => selectedPoolIds.has(s.id));

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmpUsername.trim() || !newEmpPassword.trim()) {
      onNotify('请填写员工登录账号和初始密码');
      return;
    }
    setCreatingEmp(true);
    try {
      const res = await customFetch(`${dispatchApiBase}/employees`, {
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
        onNotify(data.error || '创建员工失败');
        return;
      }
      setNewEmpUsername('');
      setNewEmpDisplayName('');
      setNewEmpPassword('');
      await loadHomepageDispatchData(false);
      onNotify(`已创建员工账号 ${data.employee.displayName} (${data.employee.username})`);
    } finally {
      setCreatingEmp(false);
    }
  };

  const handleToggleEmpStatus = async (emp: EmployeeAccount) => {
    const res = await customFetch(`${dispatchApiBase}/employees/${emp.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !emp.isActive }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '更新员工状态失败');
      return;
    }
    await loadHomepageDispatchData(false);
    onNotify(emp.isActive ? `已禁用员工 ${emp.displayName}` : `已启用员工 ${emp.displayName}`);
  };

  const handleSaveInlineResetPwd = async (emp: EmployeeAccount) => {
    if (!resetPwdValue.trim()) {
      onNotify('请输入新密码');
      return;
    }
    const res = await customFetch(`${dispatchApiBase}/employees/${emp.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: resetPwdValue.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      onNotify(data.error || '重置密码失败');
      return;
    }
    setResetPwdEmpId(null);
    setResetPwdValue('');
    onNotify(`已更新员工 ${emp.displayName} 的登录密码`);
  };

  const handleManualAssignSelected = async () => {
    if (selectedPoolIds.size === 0) {
      onNotify('请先勾选要分配的可邀请主播');
      return;
    }
    if (!targetEmployeeId) {
      onNotify('请先创建并选择一位启用中的员工');
      return;
    }
    setAssignBusy(true);
    try {
      const res = await customFetch(`${dispatchApiBase}/assign/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignmentIds: Array.from(selectedPoolIds),
          targetEmployeeId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '分配主播失败');
        return;
      }
      await Promise.all([loadHomepageDispatchData(false), onRefreshSummary()]);
      onNotify(`已分配 ${data.assignedCount} 位可邀请主播给 ${data.targetEmployeeName}`);
    } finally {
      setAssignBusy(false);
    }
  };

  const handleRoundRobinAssign = async () => {
    const count = Math.floor(Number(roundRobinCount) || 0);
    if (count <= 0) {
      onNotify('请输入大于 0 的单次均分人数');
      return;
    }
    setAssignBusy(true);
    try {
      const res = await customFetch(`${dispatchApiBase}/assign/round-robin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ singleBatchCount: count }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '自动轮询分配失败');
        return;
      }
      await Promise.all([loadHomepageDispatchData(false), onRefreshSummary()]);
      onNotify(`自动轮询均分完成（共分配 ${data.assignedCount} 位可邀请主播）`);
    } finally {
      setAssignBusy(false);
    }
  };

  const handleCopyStaffPortalUrl = async () => {
    try {
      await navigator.clipboard.writeText(staffPortalUrl);
      setCopiedStaffUrl(true);
      setTimeout(() => setCopiedStaffUrl(false), 2000);
      onNotify(`已复制员工手机端入口链接: ${staffPortalUrl}`);
    } catch {
      onNotify('复制失败，请手动复制链接');
    }
  };

  const isProxyVerified =
    config.proxyVerifySource === 'browser_direct' && Boolean(config.pcCountryCode);
  const isMismatchBlocked = Boolean(config.proxyMismatchBlocked);
  const bridgeConnected = Boolean(externalBridge?.connected);
  const bridgeParityOk = Boolean(externalBridge?.parityMatched);
  const activeMinCoins = Math.max(0, Number(config.minCoins) || 0);
  const isQueueFrozen = Boolean(externalBridge?.queueFrozen);
  const freezeReason = externalBridge?.freezeReason || '';
  const bridgeErrorLogs = externalBridge?.errorLogs || [];

  return (
    <div className="p-4 lg:p-6 max-w-[1280px] mx-auto space-y-5 text-slate-900">
      {isQueueFrozen && (
        <section className="bg-rose-50 border border-rose-200 rounded-xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-rose-900">
                  风控告警 · 队列已暂停
                </div>
                <p className="text-xs text-rose-700 leading-relaxed">
                  {freezeReason || '检测到异常弹窗、人机验证或校验未通过，已暂停自动化且未消耗待查验队列。'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={unfreezing}
              onClick={() => void handleUnfreeze(true)}
              className="px-3.5 py-2 text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {unfreezing ? '解除中...' : '解除冻结并恢复'}
            </button>
          </div>
          {bridgeErrorLogs.length > 0 && (
            <div className="border-t border-rose-200/80 pt-2 space-y-1 max-h-24 overflow-y-auto">
              {bridgeErrorLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="text-[11px] font-mono tabular-nums text-rose-700">
                  <span className="text-rose-500">[{log.timeText}]</span> [{log.category}] {log.message}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 1. 顶部精简状态与控制栏 */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              {isMismatchBlocked ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : isProxyVerified ? (
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Globe className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <h1 className="text-[15px] font-semibold text-slate-900">
                {isMismatchBlocked
                  ? '代理地区不一致，已拦截入库'
                  : isCollecting
                  ? '正在采集与查验'
                  : '外置采集工作台'}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
              <span>
                采集地区{' '}
                <strong className="text-slate-900 font-medium">
                  {config.region || 'https://www.tikleap.com'}
                </strong>
              </span>
              <span className="text-slate-300">·</span>
              <span>
                锁定{' '}
                <strong className="text-slate-900 font-medium">
                  {config.pcCountryCode || '--'}
                </strong>
              </span>
              <span className="text-slate-300">·</span>
              <span>
                出口{' '}
                <strong className="text-slate-700 font-medium">
                  {config.pcProxyIp || '未探测'}
                </strong>
              </span>
              <span className="text-slate-300">·</span>
              <span>
                外置浏览器{' '}
                <strong
                  className={`font-medium ${
                    !bridgeConnected
                      ? 'text-slate-500'
                      : bridgeParityOk
                      ? 'text-emerald-600'
                      : 'text-rose-600'
                  }`}
                >
                  {externalBridge?.bridgeCountryCode
                    ? `${externalBridge.bridgeCountryCode}${
                        externalBridge.bridgeProxyIp ? ` (${externalBridge.bridgeProxyIp})` : ''
                      }`
                    : '待接入'}
                </strong>
              </span>
              {externalBridge?.parityStatusText && (
                <>
                  <span className="text-slate-300">·</span>
                  <span
                    className={
                      isMismatchBlocked
                        ? 'text-rose-600'
                        : bridgeConnected && bridgeParityOk
                        ? 'text-emerald-600'
                        : 'text-slate-500'
                    }
                  >
                    {externalBridge.parityStatusText}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={probingProxy}
              onClick={() => void onDetectPcLocation()}
              className="px-3 py-2 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${probingProxy ? 'animate-spin' : ''}`} />
              {probingProxy ? '探测中...' : '校准定位'}
            </button>

            <button
              type="button"
              onClick={() => void onToggleCollecting()}
              className={`px-4 py-2 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                isCollecting
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
            >
              {isCollecting ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isCollecting ? '采集中 · 暂停' : '启动采集'}
            </button>

            {!confirmReset ? (
              <button
                type="button"
                onClick={() => {
                  setResetConfirmText('');
                  setConfirmReset(true);
                }}
                className="px-3 py-2 text-xs font-medium bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-200 text-slate-500 hover:text-rose-600 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                清零
              </button>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                <input
                  type="text"
                  value={resetConfirmText}
                  onChange={(e) => setResetConfirmText(e.target.value)}
                  placeholder="输入：确认清零"
                  className="w-24 bg-white border border-rose-200 rounded px-2 py-1 text-xs text-slate-900 outline-none"
                />
                <button
                  type="button"
                  disabled={resetting || resetConfirmText.trim() !== '确认清零'}
                  onClick={() => void handleResetAllData()}
                  className="px-2.5 py-1 text-xs bg-rose-600 hover:bg-rose-700 text-white font-medium rounded whitespace-nowrap cursor-pointer disabled:opacity-40"
                >
                  {resetting ? '清零中' : '确认'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReset(false);
                    setResetConfirmText('');
                  }}
                  className="px-2 py-1 text-xs text-slate-600 hover:text-slate-900 whitespace-nowrap cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>

        {(isMismatchBlocked || !isProxyVerified) && (
          <div
            className={`px-3.5 py-2 text-xs rounded-lg border ${
              isMismatchBlocked
                ? 'bg-rose-50 border-rose-200 text-rose-700'
                : 'bg-slate-50 border-slate-200 text-slate-600'
            }`}
          >
            {isMismatchBlocked
              ? config.proxyMismatchReason ||
                '检测到外置 Chrome 出口地区与电脑锁定代理不一致，已暂停写入。'
              : '请先开启代理后点击「校准定位」读取电脑真实出口 IP。'}
          </div>
        )}

        <div className="border-t border-slate-100 pt-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="workbench-min-coins"
              className="text-xs font-medium text-slate-700 whitespace-nowrap"
            >
              最低今日钻石
            </label>
            <input
              id="workbench-min-coins"
              type="number"
              min={0}
              step={100}
              value={minCoinsInput}
              onChange={(e) => setMinCoinsInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleApplyMinCoins();
              }}
              className="w-28 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 outline-none"
              placeholder="0"
            />
            <button
              type="button"
              disabled={savingMinCoins}
              onClick={() => void handleApplyMinCoins()}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {savingMinCoins ? '应用中' : '应用'}
            </button>

            <div className="flex items-center gap-1">
              {MIN_COIN_PRESETS.map((preset) => {
                const isSelected = activeMinCoins === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={savingMinCoins}
                    onClick={() => void handleApplyMinCoins(preset)}
                    className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded-md border cursor-pointer whitespace-nowrap transition-colors ${
                      isSelected
                        ? 'bg-slate-900 border-slate-900 text-white font-medium'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {preset === 0 ? '不限' : `≥${preset}`}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="text-xs font-mono tabular-nums text-slate-500">
            当前门槛{' '}
            <strong className={activeMinCoins > 0 ? 'text-slate-900 font-semibold' : 'text-slate-600'}>
              {activeMinCoins > 0 ? `≥ ${activeMinCoins.toLocaleString()} 今日钻石` : '不限'}
            </strong>
          </div>
        </div>
      </section>

      {/* 2. 四项核心统计条 */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="px-5 py-4">
            <div className="text-xs text-slate-500">已采集主播</div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {totalStreamersCount}
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs text-slate-500">待查验队列（满30出批）</div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {pendingVerifyCount}
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs text-slate-500">常规可邀请</div>
            <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-600">
              {standardInvitableCount}
            </div>
          </div>

          <div className="px-5 py-4 flex items-center justify-between gap-2">
            <div>
              <div className="text-xs text-slate-500">进阶邀请</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-600">
                {advancedInvitableCount}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('dispatch')}
              className="px-3 py-1.5 text-xs font-medium bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0"
            >
              <span>分配 ({dispatchPoolCount})</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* 3. 外置浏览器入口与油猴脚本 */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">外置浏览器与同步脚本</h2>
          <div className="text-xs font-mono tabular-nums text-slate-500">
            中继{' '}
            <strong className={tmConsoleReady ? 'text-emerald-600 font-medium' : 'text-slate-700 font-medium'}>
              {tmConsoleReady ? '已就绪' : '待升级 v3.5.0'}
            </strong>
            <span className="mx-1.5 text-slate-300">·</span>
            通信{' '}
            <strong className={bridgeConnected ? 'text-emerald-600 font-medium' : 'text-slate-500 font-medium'}>
              {bridgeConnected ? '已连接' : '待激活'}
            </strong>
            <span className="mx-1.5 text-slate-300">·</span>
            <span>同步 {externalBridge?.liveIngestedCount || 0}</span>
            <span className="mx-1.5 text-slate-300">·</span>
            <span>查验 {externalBridge?.backstageVerifiedCount || 0}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">01. TikLeap 今日榜采集页</div>
              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                https://www.tikleap.com/ · 自动提取今日钻石、收益与营收
              </div>
            </div>
            <a
              href="https://www.tikleap.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>打开</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">02. Live Backstage 公会后台</div>
              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                满 30 出批查验资格，保留今日数据直通分配池
              </div>
            </div>
            <a
              href="https://live-backstage.tiktok.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>打开</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {!tmConsoleReady ? (
            <button
              type="button"
              onClick={() => void handleCopyExtUrl()}
              className="text-xs text-slate-500 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
            >
              未检测到 v3.5.0 脚本，点此复制扩展管理地址并开启「允许用户脚本」
            </button>
          ) : (
            <span className="text-xs text-slate-500">
              支持读取 TikLeap 今日钻石 / 收益 / 营收并同步至后台筛选与分配池
            </span>
          )}

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopySyncScript()}
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copiedScript ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedScript ? '已复制' : '复制注入命令'}
            </button>

            <a
              href={userscriptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              安装 / 升级脚本
            </a>

            <a
              href={userscriptUrl}
              download="goldenlion-bridge.user.js"
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              下载
            </a>
          </div>
        </div>
      </section>

      {/* 4. 可邀请主播分配池与员工管理 */}
      {isMasterEdition && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-900">可邀请主播分配池</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                · {poolTotalCount} 待分配
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyStaffPortalUrl()}
                title={staffPortalUrl}
                className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {copiedStaffUrl ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Smartphone className="w-3.5 h-3.5 text-slate-500" />
                )}
                <span>{copiedStaffUrl ? '已复制手机端链接' : '复制手机端入口'}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('dispatch')}
                className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <span>完整分配台</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 左侧：员工账号 */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-slate-500" />
                  <span>员工账号</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  启用 {activeEmployees.length} / {employees.length}
                </span>
              </div>

              <form onSubmit={handleCreateEmployee} className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newEmpUsername}
                    onChange={(e) => setNewEmpUsername(e.target.value)}
                    placeholder="登录账号"
                    className="bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-2.5 py-1.5 text-xs text-slate-900 outline-none"
                  />
                  <input
                    type="text"
                    value={newEmpDisplayName}
                    onChange={(e) => setNewEmpDisplayName(e.target.value)}
                    placeholder="姓名 (可选)"
                    className="bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-2.5 py-1.5 text-xs text-slate-900 outline-none"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newEmpPassword}
                    onChange={(e) => setNewEmpPassword(e.target.value)}
                    placeholder="初始密码 (≥4位)"
                    className="flex-1 min-w-0 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg px-2.5 py-1.5 text-xs text-slate-900 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={creatingEmp}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {creatingEmp ? '创建中' : '新增'}
                  </button>
                </div>
              </form>

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-60 overflow-y-auto bg-white">
                {employees.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    暂无员工账号
                  </div>
                ) : (
                  employees.map((emp) => (
                    <div key={emp.id} className="px-3 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 truncate">
                          <span className="font-medium text-slate-900">{emp.displayName}</span>
                          <span className="ml-1 font-mono text-[11px] text-slate-400">
                            @{emp.username}
                          </span>
                          {!emp.isActive && (
                            <span className="ml-1.5 text-[11px] text-rose-600">停用</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0 text-[11px]">
                          <span className="font-mono tabular-nums text-slate-500">
                            {emp.assignedCount}/{emp.successCount}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setResetPwdEmpId(resetPwdEmpId === emp.id ? null : emp.id);
                              setResetPwdValue('');
                            }}
                            className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleEmpStatus(emp)}
                            className={`${
                              emp.isActive ? 'text-rose-600' : 'text-emerald-600'
                            } hover:underline cursor-pointer`}
                          >
                            {emp.isActive ? '禁用' : '启用'}
                          </button>
                        </div>
                      </div>
                      {resetPwdEmpId === emp.id && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <input
                            type="text"
                            value={resetPwdValue}
                            onChange={(e) => setResetPwdValue(e.target.value)}
                            placeholder="新密码 (≥4位)"
                            className="flex-1 bg-slate-50 border border-slate-200 focus:border-slate-900 rounded px-2 py-1 text-xs text-slate-900 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveInlineResetPwd(emp)}
                            className="px-2.5 py-1 text-[11px] font-medium bg-slate-900 text-white rounded cursor-pointer"
                          >
                            保存
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 右侧：可邀请主播列表（含今日钻石 & 今日收益） */}
            <div className="lg:col-span-8 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={poolRegionFilter}
                    onChange={(e) => setPoolRegionFilter(e.target.value)}
                    className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 outline-none"
                  >
                    <option value="">全部地区</option>
                    {poolAvailableRegions.map((reg) => (
                      <option key={reg} value={reg}>
                        {reg}
                      </option>
                    ))}
                  </select>
                  <select
                    value={poolQualFilter}
                    onChange={(e) => setPoolQualFilter(e.target.value)}
                    className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 outline-none"
                  >
                    <option value="">全部类型</option>
                    <option value="invitable">常规邀请</option>
                    <option value="advanced_invitable">进阶邀请</option>
                  </select>
                  <div className="relative">
                    <Search className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={poolSearch}
                      onChange={(e) => setPoolSearch(e.target.value)}
                      placeholder="搜主播 ID"
                      className="w-32 bg-slate-50 border border-slate-200 focus:border-slate-900 focus:bg-white rounded-lg pl-7 pr-2 py-1.5 text-xs text-slate-900 outline-none"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={loadingDispatch}
                  onClick={() => void loadHomepageDispatchData(true)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingDispatch ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs">
                <select
                  value={targetEmployeeId}
                  onChange={(e) => setTargetEmployeeId(Number(e.target.value))}
                  className="bg-white border border-slate-200 rounded-md px-2 py-1 text-xs text-slate-800 outline-none min-w-[140px]"
                >
                  {activeEmployees.length === 0 ? (
                    <option value={0}>请先创建员工</option>
                  ) : (
                    activeEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.displayName} · 已分 {emp.assignedCount}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  disabled={assignBusy || selectedPoolIds.size === 0 || !targetEmployeeId}
                  onClick={() => void handleManualAssignSelected()}
                  className="px-3 py-1 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-md cursor-pointer whitespace-nowrap"
                >
                  分配 ({selectedPoolIds.size})
                </button>

                <span className="text-slate-300 hidden sm:inline">|</span>

                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={roundRobinCount}
                    onChange={(e) => setRoundRobinCount(e.target.value)}
                    className="w-14 bg-white border border-slate-200 rounded-md px-2 py-1 text-xs font-mono tabular-nums text-slate-900 outline-none"
                  />
                  <button
                    type="button"
                    disabled={assignBusy || activeEmployees.length === 0 || poolTotalCount === 0}
                    onClick={() => void handleRoundRobinAssign()}
                    className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-md disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    均分
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg max-h-64 overflow-y-auto bg-white">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                    <tr>
                      <th className="py-2 px-3 w-8">
                        <input
                          type="checkbox"
                          checked={allPoolSelected}
                          onChange={() => {
                            if (allPoolSelected) {
                              setSelectedPoolIds(new Set());
                            } else {
                              setSelectedPoolIds(new Set(poolStreamers.map((s) => s.id)));
                            }
                          }}
                          className="w-3.5 h-3.5 accent-slate-900 cursor-pointer"
                        />
                      </th>
                      <th className="py-2 px-2 font-medium">主播 ID</th>
                      <th className="py-2 px-2 font-medium">昵称</th>
                      <th className="py-2 px-2 font-medium">类型</th>
                      <th className="py-2 px-2 font-medium text-right">今日钻石</th>
                      <th className="py-2 px-2 font-medium text-right">今日收益</th>
                      <th className="py-2 px-3 font-medium">地区</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {poolStreamers.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          暂无待分配主播，筛选通过后将携带今日钻石与收益自动入池
                        </td>
                      </tr>
                    ) : (
                      poolStreamers.map((s) => {
                        const checked = selectedPoolIds.has(s.id);
                        const isAdv = s.inviteQualification === 'advanced_invitable';
                        const todayDiamondsVal = Number(s.todayDiamonds ?? s.coins ?? 0);
                        const todayEarningsVal = Number(s.todayEarnings ?? 0);
                        return (
                          <tr
                            key={s.id}
                            className={`hover:bg-slate-50/80 transition-colors ${checked ? 'bg-slate-50' : ''}`}
                          >
                            <td className="py-2 px-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setSelectedPoolIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(s.id)) next.delete(s.id);
                                    else next.add(s.id);
                                    return next;
                                  });
                                }}
                                className="w-3.5 h-3.5 accent-slate-900 cursor-pointer"
                              />
                            </td>
                            <td className="py-2 px-2 font-mono font-medium text-slate-900 whitespace-nowrap">
                              @{s.streamerUid}
                            </td>
                            <td className="py-2 px-2 text-slate-600 max-w-[120px] truncate">
                              {s.nickname}
                            </td>
                            <td
                              className={`py-2 px-2 font-medium whitespace-nowrap ${
                                isAdv ? 'text-blue-600' : 'text-emerald-600'
                              }`}
                            >
                              {isAdv ? '进阶邀请' : '常规邀请'}
                            </td>
                            <td className="py-2 px-2 font-mono tabular-nums text-right font-semibold text-slate-900 whitespace-nowrap">
                              {todayDiamondsVal.toLocaleString()}
                            </td>
                            <td className="py-2 px-2 font-mono tabular-nums text-right text-emerald-600 whitespace-nowrap">
                              {todayEarningsVal > 0 ? `$${todayEarningsVal.toLocaleString()}` : '-'}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                              {s.region || '-'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
