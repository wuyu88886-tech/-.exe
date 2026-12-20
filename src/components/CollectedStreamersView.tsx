import React, { useState, useEffect, useCallback } from 'react';
import {
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Filter,
  ArrowUpDown,
  Search,
  Copy,
  X,
  FileSpreadsheet,
  ScrollText,
  Download,
  Lock,
} from 'lucide-react';
import type {
  StreamerRecord,
  StreamersQueryResponse,
  VerifyLogEntry,
  ExportFileRecord,
  VerifyStatusCode,
} from '../types';
import { apiFetch } from '../authClient';

interface CollectedStreamersViewProps {
  totalStreamersHint: number;
  verifyQueueLength: number;
  onVerifySelected: (ids: string[]) => Promise<void>;
  onDeleteSelected: (ids: string[]) => Promise<void>;
  onImportHandles: (handles: string[], probeLive: boolean, source?: string) => Promise<void>;
  onNotify: (msg: string) => void;
  customFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  streamersEndpoint?: string;
  isTenantMode?: boolean;
}

const STATUS_BADGE_MAP: Record<
  VerifyStatusCode,
  { label: string; cellClass: string }
> = {
  invitable: {
    label: 'invitable · 可邀请',
    cellClass: 'bg-[#7be07b] text-slate-950 font-semibold',
  },
  advanced_invitable: {
    label: 'advanced · 进阶邀请',
    cellClass: 'bg-indigo-100 text-indigo-950 font-semibold',
  },
  other_guild: {
    label: 'other_guild · 其他公会',
    cellClass: 'bg-amber-50 text-amber-900',
  },
  region_mismatch: {
    label: 'region_mismatch · 大区不匹配',
    cellClass: 'bg-orange-50 text-orange-900',
  },
  unqualified: {
    label: 'unqualified · 资质不符合',
    cellClass: 'text-slate-600',
  },
  queuing: {
    label: 'queuing · 排队核验中',
    cellClass: 'bg-blue-50 text-blue-800',
  },
  failed: {
    label: 'failed · 核验失败',
    cellClass: 'bg-rose-50 text-rose-800',
  },
  pending: {
    label: 'pending · 待核验',
    cellClass: 'text-slate-400',
  },
};

export const CollectedStreamersView: React.FC<CollectedStreamersViewProps> = ({
  totalStreamersHint,
  verifyQueueLength,
  onVerifySelected,
  onDeleteSelected,
  onImportHandles,
  onNotify,
  customFetch = apiFetch,
  streamersEndpoint = '/api/streamers',
  isTenantMode = false,
}) => {
  const [items, setItems] = useState<StreamerRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageSize, setPageSize] = useState(50);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);

  // Selection & Filters
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [filterToSelectedOnly, setFilterToSelectedOnly] = useState(false);
  const [onlyQualified, setOnlyQualified] = useState(false);
  const [search, setSearch] = useState('');
  const [regionFilter, setRegionFilter] = useState('');
  const [countryFilter, setCountryFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [verifyStatusFilter, setVerifyStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('updatedAtMs');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [openFilterCol, setOpenFilterCol] = useState<string | null>(null);

  const [facets, setFacets] = useState<StreamersQueryResponse['facets']>({
    regions: [],
    countries: [],
    sources: [],
    streamTypes: [],
    verifyStatuses: [],
  });

  // Modals / Drawers
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  const [inspectRecord, setInspectRecord] = useState<StreamerRecord | null>(null);

  // CSV Export Center Modal (Desktop + Mobile Downloadable URLs)
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportFiles, setExportFiles] = useState<ExportFileRecord[]>([]);
  const [generatingCsv, setGeneratingCsv] = useState(false);

  // Dedicated Verification Audit Logs Drawer
  const [logsDrawerOpen, setLogsDrawerOpen] = useState(false);
  const [verifyLogs, setVerifyLogs] = useState<VerifyLogEntry[]>([]);
  const [logStatusFilter, setLogStatusFilter] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const fetchTable = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        sortBy,
        sortOrder,
      });
      if (search.trim()) params.set('search', search.trim());
      if (regionFilter) params.set('region', regionFilter);
      if (countryFilter) params.set('country', countryFilter);
      if (sourceFilter) params.set('source', sourceFilter);
      if (typeFilter) params.set('streamType', typeFilter);
      if (verifyStatusFilter) params.set('verifyStatus', verifyStatusFilter);
      if (onlyQualified) params.set('onlyQualified', 'true');
      if (filterToSelectedOnly && selectedIds.size > 0) {
        params.set('onlySelectedIds', Array.from(selectedIds).join(','));
      }

      const res = await customFetch(`${streamersEndpoint}?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as StreamersQueryResponse;
        setItems(data.items);
        setTotal(data.total);
        setTotalPages(data.totalPages);
        setPage(data.page);
        setPageInput(String(data.page));
        setFacets(data.facets);
      }
    } finally {
      setLoading(false);
    }
  }, [
    customFetch,
    streamersEndpoint,
    page,
    pageSize,
    search,
    regionFilter,
    countryFilter,
    sourceFilter,
    typeFilter,
    verifyStatusFilter,
    onlyQualified,
    sortBy,
    sortOrder,
    filterToSelectedOnly,
    selectedIds,
  ]);

  useEffect(() => {
    fetchTable();
  }, [fetchTable, totalStreamersHint, verifyQueueLength]);

  const fetchExportFiles = async () => {
    if (isTenantMode) return;
    const res = await customFetch('/api/exports');
    if (res.ok) {
      const data = await res.json();
      setExportFiles(data.files || []);
    }
  };

  const fetchVerifyLogs = useCallback(async () => {
    if (isTenantMode) return;
    const q = logStatusFilter ? `?status=${encodeURIComponent(logStatusFilter)}` : '';
    const res = await customFetch(`/api/verify/logs${q}`);
    if (res.ok) {
      const data = await res.json();
      setVerifyLogs(data.items || []);
    }
  }, [customFetch, isTenantMode, logStatusFilter]);

  useEffect(() => {
    if (logsDrawerOpen) {
      fetchVerifyLogs();
    }
  }, [logsDrawerOpen, fetchVerifyLogs, verifyQueueLength]);

  const handleGenerateCsv = async (scope: 'all' | 'invitable') => {
    if (isTenantMode) {
      onNotify('租户工作台暂不支持导出服务端全局 CSV，请直接使用复制用户名或分配控制台');
      return;
    }
    setGeneratingCsv(true);
    try {
      const res = await customFetch('/api/exports/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '生成 CSV 失败');
        return;
      }
      setExportFiles(data.files || []);
      onNotify(`已生成导出文件 (${data.file.rowCount} 条)，点击下方下载链接即可保存到本地或手机`);
    } finally {
      setGeneratingCsv(false);
    }
  };

  const hasActiveFilters = Boolean(
    search ||
      regionFilter ||
      countryFilter ||
      sourceFilter ||
      typeFilter ||
      verifyStatusFilter ||
      onlyQualified ||
      filterToSelectedOnly
  );

  const toggleSelectAllCurrentPage = () => {
    const allSelected = items.length > 0 && items.every((row) => selectedIds.has(row.id));
    const next = new Set(selectedIds);
    if (allSelected) {
      items.forEach((row) => next.delete(row.id));
    } else {
      items.forEach((row) => next.add(row.id));
    }
    setSelectedIds(next);
  };

  const toggleRow = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const handleCopySelectedIds = async () => {
    const selectedHandles = items
      .filter((r) => selectedIds.has(r.id))
      .map((r) => r.displayId);
    if (selectedHandles.length === 0) {
      onNotify('请先勾选至少一行主播记录');
      return;
    }
    try {
      await navigator.clipboard.writeText(selectedHandles.join('\n'));
      onNotify(`已拷贝 ${selectedHandles.length} 个主播 unique_id 到剪贴板`);
    } catch {
      onNotify(`已选中Id: ${selectedHandles.slice(0, 5).join(', ')}`);
    }
  };

  const handleVerifySelectedClick = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) {
      onNotify('请先勾选需要发起公会后台核验的主播记录');
      return;
    }
    await onVerifySelected(ids);
    await fetchTable();
  };

  const handleReverifySelectedClick = async () => {
    if (isTenantMode) {
      onNotify('当前主播已在本账号公海池中，可直接前往分配控制台分配给员工');
      return;
    }
    const ids = Array.from(selectedIds);
    if (ids.length === 0) {
      onNotify('请先勾选需要再次筛选的主播记录');
      return;
    }
    try {
      const res = await customFetch('/api/verify/reverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '再次筛选提交失败');
        return;
      }
      onNotify(data.message || `已加入 ${ids.length} 位主播进入多轮复筛队列！`);
      await fetchTable();
    } catch (e) {
      onNotify(`重筛请求失败: ${String(e)}`);
    }
  };

  const handleMultiRoundVerifyAll = async (scope: 'unqualified' | 'all') => {
    if (isTenantMode) {
      onNotify('租户工作台仅操作本账号隔离池，不支持触发全局复筛队列');
      return;
    }
    try {
      const res = await customFetch('/api/verify/reverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '多轮筛选启动失败');
        return;
      }
      onNotify(data.message || '已开启全量多轮筛选流程！');
      await fetchTable();
    } catch (e) {
      onNotify(`启动多轮筛选失败: ${String(e)}`);
    }
  };

  const handlePushToDispatchClick = async (forceAllQualified = false) => {
    if (isTenantMode) {
      onNotify('本账号主播已自动处于分配控制台公共池中');
      return;
    }
    const ids = forceAllQualified ? [] : Array.from(selectedIds);
    try {
      const res = await customFetch('/api/dispatch/bulk-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids,
          scope: forceAllQualified || ids.length === 0 ? 'qualified' : 'selected',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || '推送到分配中心失败');
        return;
      }
      onNotify(data.message || '已成功同步推送到分配中心公海池！');
      await fetchTable();
    } catch (e) {
      onNotify(`同步分配中心异常: ${String(e)}`);
    }
  };

  const handleDeleteSelectedClick = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) {
      onNotify('请先勾选需要删除的主播记录');
      return;
    }
    await onDeleteSelected(ids);
    setSelectedIds(new Set());
    setFilterToSelectedOnly(false);
    await fetchTable();
  };

  const handleCancelFilters = () => {
    setSearch('');
    setRegionFilter('');
    setCountryFilter('');
    setSourceFilter('');
    setTypeFilter('');
    setVerifyStatusFilter('');
    setOnlyQualified(false);
    setFilterToSelectedOnly(false);
    setPage(1);
    setOpenFilterCol(null);
    onNotify('已重置所有过滤条件');
  };

  const toggleSort = (colKey: string) => {
    if (sortBy === colKey) {
      setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(colKey);
      setSortOrder('desc');
    }
    setPage(1);
  };

  const allPageChecked = items.length > 0 && items.every((r) => selectedIds.has(r.id));

  return (
    <div className="flex flex-col h-[calc(100vh-49px)] bg-white select-none">
      {/* Top Action & Pagination Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50 border-b border-slate-200 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={fetchTable}
            className="h-7 px-2.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            刷新
          </button>

          <button
            type="button"
            onClick={handleCopySelectedIds}
            className="h-7 px-2.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            拷贝选中Id
          </button>

          <button
            type="button"
            onClick={handleVerifySelectedClick}
            className="h-7 px-2.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            筛选选中 {verifyQueueLength > 0 ? `(队列${verifyQueueLength})` : ''}
          </button>

          <button
            type="button"
            onClick={async () => {
              await onVerifySelected([]);
              await fetchTable();
            }}
            className="h-7 px-2.5 text-xs font-medium bg-indigo-700 hover:bg-indigo-800 text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            待验队列核验(≤30人)
          </button>

          <button
            type="button"
            onClick={() =>
              selectedIds.size > 0
                ? void handleReverifySelectedClick()
                : void handleMultiRoundVerifyAll('unqualified')
            }
            className="h-7 px-2.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white transition-colors whitespace-nowrap cursor-pointer"
            title="选中行时复筛所选主播；未勾选时自动多轮复筛全部未合格主播"
          >
            {selectedIds.size > 0 ? '复筛选中' : '多轮复筛未合格'}
          </button>

          <button
            type="button"
            onClick={() => handlePushToDispatchClick(false)}
            className="h-7 px-3 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-colors whitespace-nowrap cursor-pointer flex items-center gap-1"
            title="将勾选的主播（或所有可邀请/进阶邀请主播）直接推送入库到主播分配中心公海池"
          >
            <span>🦁 入库分配中心</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setOnlyQualified((v) => !v);
              setVerifyStatusFilter('');
              setPage(1);
            }}
            className={`h-7 px-2.5 text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
              onlyQualified
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300'
            }`}
          >
            只看合格
          </button>

          <button
            type="button"
            onClick={() => {
              setOnlyQualified(false);
              setVerifyStatusFilter((prev) => (prev === 'invitable' ? '' : 'invitable'));
              setPage(1);
            }}
            className={`h-7 px-2.5 text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
              verifyStatusFilter === 'invitable'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-300'
            }`}
          >
            常规邀请
          </button>

          <button
            type="button"
            onClick={() => {
              setOnlyQualified(false);
              setVerifyStatusFilter((prev) =>
                prev === 'advanced_invitable' ? '' : 'advanced_invitable'
              );
              setPage(1);
            }}
            className={`h-7 px-2.5 text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
              verifyStatusFilter === 'advanced_invitable'
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white hover:bg-indigo-50 text-indigo-800 border-indigo-300'
            }`}
          >
            进阶邀请
          </button>

          <button
            type="button"
            disabled={!hasActiveFilters}
            onClick={handleCancelFilters}
            className="h-7 px-2.5 text-xs font-medium bg-slate-100 enabled:hover:bg-slate-200 text-slate-800 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            取消过滤
          </button>

          <button
            type="button"
            onClick={handleDeleteSelectedClick}
            className="h-7 px-2.5 text-xs font-medium bg-slate-100 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 text-slate-800 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            删除选中
          </button>

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="h-7 px-2.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            导入Id
          </button>

          <button
            type="button"
            onClick={() => {
              fetchExportFiles();
              setExportModalOpen(true);
            }}
            className="h-7 px-3 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>CSV导出</span>
          </button>

          <button
            type="button"
            onClick={() => setLogsDrawerOpen(true)}
            className="h-7 px-2.5 text-xs font-medium bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
          >
            <ScrollText className="w-3.5 h-3.5" />
            <span>核验日志</span>
          </button>

          <div className="relative ml-0.5">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜主播ID/昵称/备注..."
              className="h-7 w-40 pl-7 pr-2 text-xs bg-white border border-slate-300 text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        {/* Right Pagination Controls */}
        <div className="flex items-center gap-2 text-xs text-slate-700 font-mono tabular-nums">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(1)}
              aria-label="第一页"
              className="w-6 h-6 flex items-center justify-center hover:bg-slate-200 disabled:opacity-35 cursor-pointer"
            >
              <ChevronsLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="上一页"
              className="w-6 h-6 flex items-center justify-center hover:bg-slate-200 disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="下一页"
              className="w-6 h-6 flex items-center justify-center hover:bg-slate-200 disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(totalPages)}
              aria-label="最后一页"
              className="w-6 h-6 flex items-center justify-center hover:bg-slate-200 disabled:opacity-35 cursor-pointer"
            >
              <ChevronsRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1 whitespace-nowrap">
            <span>第</span>
            <input
              type="text"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const target = Math.max(1, Math.min(totalPages, Number(pageInput) || 1));
                  setPage(target);
                }
              }}
              onBlur={() => {
                const target = Math.max(1, Math.min(totalPages, Number(pageInput) || 1));
                setPage(target);
              }}
              className="w-10 h-6 px-1 text-center border border-slate-300 bg-white focus:outline-none focus:border-blue-600"
            />
            <span>页, 共 {totalPages} 页</span>
          </div>

          <div className="flex items-center gap-1 whitespace-nowrap">
            <span>每页</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-6 px-1.5 border border-slate-300 bg-white focus:outline-none cursor-pointer"
            >
              {[20, 50, 100, 200].map((sz) => (
                <option key={sz} value={sz}>
                  {sz}
                </option>
              ))}
            </select>
            <span>条</span>
          </div>

          <div className="whitespace-nowrap font-semibold text-slate-900">
            总 {total.toLocaleString()} 条
          </div>
        </div>
      </div>

      {/* High-Density Spreadsheet Grid */}
      <div className="flex-1 overflow-auto relative">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-slate-100 text-slate-800 shadow-[0_1px_0_0_#cbd5e1]">
            <tr>
              <th className="w-8 px-2 py-2 border-r border-slate-300 text-center">
                <input
                  type="checkbox"
                  checked={allPageChecked}
                  onChange={toggleSelectAllCurrentPage}
                  aria-label="全选当前页"
                  className="w-3.5 h-3.5 accent-blue-600 cursor-pointer"
                />
              </th>
              <th className="w-10 px-2 py-2 border-r border-slate-300 text-left font-semibold">#</th>
              <th className="min-w-[140px] px-2 py-2 border-r border-slate-300 text-left font-semibold">
                <button
                  type="button"
                  onClick={() => toggleSort('displayId')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span>主播ID (unique_id)</span>
                  <ArrowUpDown className="w-3 h-3 text-slate-500" />
                </button>
              </th>
              <th className="min-w-[115px] px-2 py-2 border-r border-slate-300 text-left font-semibold">
                昵称
              </th>

              {/* 区域 */}
              <th className="relative w-18 px-2 py-2 border-r border-slate-300 text-left font-semibold">
                <button
                  type="button"
                  onClick={() => setOpenFilterCol(openFilterCol === 'region' ? null : 'region')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span className={regionFilter ? 'text-blue-700' : ''}>区域</span>
                  <Filter className={`w-3 h-3 ${regionFilter ? 'text-blue-700' : 'text-slate-500'}`} />
                </button>
                {openFilterCol === 'region' && (
                  <div className="absolute left-0 top-full mt-0.5 w-32 bg-white border border-slate-300 shadow-md z-30 py-1 font-normal">
                    <button
                      type="button"
                      onClick={() => {
                        setRegionFilter('');
                        setOpenFilterCol(null);
                        setPage(1);
                      }}
                      className="w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer"
                    >
                      全部区域
                    </button>
                    {facets.regions.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setRegionFilter(r);
                          setOpenFilterCol(null);
                          setPage(1);
                        }}
                        className={`w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer ${
                          regionFilter === r ? 'bg-blue-50 text-blue-700 font-semibold' : ''
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                )}
              </th>

              {/* 来源 */}
              <th className="relative w-20 px-2 py-2 border-r border-slate-300 text-left font-semibold">
                <button
                  type="button"
                  onClick={() => setOpenFilterCol(openFilterCol === 'source' ? null : 'source')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span className={sourceFilter ? 'text-blue-700' : ''}>来源</span>
                  <Filter className={`w-3 h-3 ${sourceFilter ? 'text-blue-700' : 'text-slate-500'}`} />
                </button>
                {openFilterCol === 'source' && (
                  <div className="absolute left-0 top-full mt-0.5 w-36 bg-white border border-slate-300 shadow-md z-30 py-1 font-normal">
                    <button
                      type="button"
                      onClick={() => {
                        setSourceFilter('');
                        setOpenFilterCol(null);
                        setPage(1);
                      }}
                      className="w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer"
                    >
                      全部来源
                    </button>
                    {facets.sources.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => {
                          setSourceFilter(s);
                          setOpenFilterCol(null);
                          setPage(1);
                        }}
                        className={`w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer ${
                          sourceFilter === s ? 'bg-blue-50 text-blue-700 font-semibold' : ''
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </th>

              {/* Numeric Columns */}
              {[
                { key: 'followers', label: '粉丝数', width: 'w-22' },
                { key: 'todayDiamonds', label: '今日钻石', width: 'w-22' },
                { key: 'todayEarnings', label: '今日收益', width: 'w-20' },
                { key: 'todayRevenue', label: '今日营收', width: 'w-20' },
                { key: 'viewers', label: '观众', width: 'w-16' },
              ].map((col) => (
                <th
                  key={col.key}
                  className={`${col.width} px-2 py-2 border-r border-slate-300 text-right font-semibold whitespace-nowrap`}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(col.key)}
                    className="w-full flex items-center justify-end gap-1 cursor-pointer"
                  >
                    <span className={sortBy === col.key ? 'text-blue-700' : ''}>{col.label}</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-500 shrink-0" />
                  </button>
                </th>
              ))}

              <th className="w-20 px-2 py-2 border-r border-slate-300 text-center font-semibold whitespace-nowrap">
                合格锁定
              </th>

              <th className="w-32 px-2 py-2 border-r border-slate-300 text-left font-semibold whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => toggleSort('createdAtMs')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span>采集时间</span>
                  <ArrowUpDown className="w-3 h-3 text-slate-500" />
                </button>
              </th>

              <th className="w-32 px-2 py-2 border-r border-slate-300 text-left font-semibold whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => toggleSort('verifiedAtMs')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span>核验时间</span>
                  <ArrowUpDown className="w-3 h-3 text-slate-500" />
                </button>
              </th>

              {/* 核验状态 */}
              <th className="relative min-w-[150px] px-2 py-2 border-r border-slate-300 text-left font-semibold whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => setOpenFilterCol(openFilterCol === 'verify' ? null : 'verify')}
                  className="w-full flex items-center justify-between gap-1 cursor-pointer"
                >
                  <span className={verifyStatusFilter ? 'text-blue-700' : ''}>核验状态</span>
                  <Filter
                    className={`w-3 h-3 ${verifyStatusFilter ? 'text-blue-700' : 'text-slate-500'}`}
                  />
                </button>
                {openFilterCol === 'verify' && (
                  <div className="absolute right-0 top-full mt-0.5 w-48 bg-white border border-slate-300 shadow-md z-30 py-1 font-normal">
                    <button
                      type="button"
                      onClick={() => {
                        setVerifyStatusFilter('');
                        setOpenFilterCol(null);
                        setPage(1);
                      }}
                      className="w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer"
                    >
                      全部核验状态
                    </button>
                    {(
                      [
                        'invitable',
                        'advanced_invitable',
                        'other_guild',
                        'region_mismatch',
                        'unqualified',
                        'queuing',
                        'pending',
                        'failed',
                      ] as VerifyStatusCode[]
                    ).map((stCode) => (
                      <button
                        key={stCode}
                        type="button"
                        onClick={() => {
                          setVerifyStatusFilter(stCode);
                          setOpenFilterCol(null);
                          setPage(1);
                        }}
                        className={`w-full px-2.5 py-1 text-left hover:bg-slate-100 cursor-pointer ${
                          verifyStatusFilter === stCode
                            ? 'bg-blue-50 text-blue-700 font-semibold'
                            : ''
                        }`}
                      >
                        {STATUS_BADGE_MAP[stCode].label}
                      </button>
                    ))}
                  </div>
                )}
              </th>

              <th className="min-w-[200px] px-2 py-2 text-left font-semibold whitespace-nowrap">
                状态备注
              </th>
            </tr>
          </thead>

          <tbody>
            {loading && items.length === 0 ? (
              Array.from({ length: 10 }).map((_, i) => (
                <tr key={i} className="h-7 border-b border-slate-200 animate-pulse">
                  <td colSpan={16} className="px-3 py-1.5 bg-slate-50/60" />
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={16} className="py-16 text-center text-slate-500 space-y-3">
                  <div>
                    {hasActiveFilters
                      ? '当前筛选条件下没有匹配的主播记录'
                      : '暂无已采集主播，请前往“TT直播页面”浏览直播流或点击右上角“启动自动采集”'}
                  </div>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={handleCancelFilters}
                      className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium cursor-pointer"
                    >
                      重置筛选条件
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              items.map((row, idx) => {
                const isChecked = selectedIds.has(row.id);
                const rowNumber = (page - 1) * pageSize + idx + 1;
                const badge = STATUS_BADGE_MAP[row.verifyStatus || 'pending'];

                return (
                  <tr
                    key={row.id}
                    onClick={() => toggleRow(row.id)}
                    className={`h-7 border-b border-slate-200 transition-colors cursor-pointer ${
                      isChecked ? 'bg-[#c7d9f8]' : 'hover:bg-blue-50/50'
                    }`}
                  >
                    <td
                      className="px-2 border-r border-slate-200 text-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleRow(row.id)}
                        className="w-3.5 h-3.5 accent-blue-600 cursor-pointer"
                      />
                    </td>
                    <td className="px-2 border-r border-slate-200 font-mono tabular-nums text-slate-700">
                      {rowNumber}
                    </td>
                    <td
                      className="px-2 border-r border-slate-200 font-medium text-blue-700 hover:underline truncate max-w-[170px]"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspectRecord(row);
                      }}
                      title="点击查看核验返回原始信息与详情"
                    >
                      {row.displayId}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-slate-800 truncate max-w-[140px]">
                      {row.nickname || row.displayId}
                    </td>
                    <td className="px-2 border-r border-slate-200 font-mono text-slate-800 whitespace-nowrap">
                      {row.region}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-slate-800 whitespace-nowrap">
                      {row.source}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-right font-mono tabular-nums text-slate-900">
                      {row.followers.toLocaleString()}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {Number(row.todayDiamonds ?? row.coins ?? 0).toLocaleString()}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-right font-mono tabular-nums text-emerald-700">
                      {Number(row.todayEarnings || 0) > 0 ? `$${Number(row.todayEarnings).toLocaleString()}` : '-'}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-right font-mono tabular-nums text-slate-700">
                      {Number(row.todayRevenue || 0) > 0 ? `$${Number(row.todayRevenue).toLocaleString()}` : '-'}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-right font-mono tabular-nums text-slate-800">
                      {row.viewers}
                    </td>
                    <td className="px-2 border-r border-slate-200 text-center whitespace-nowrap">
                      {row.isQualifiedLocked ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <Lock className="w-3 h-3" />
                          <span>已锁定</span>
                        </span>
                      ) : (
                        <span className="text-slate-400">未锁定</span>
                      )}
                    </td>
                    <td className="px-2 border-r border-slate-200 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {row.createdAt}
                    </td>
                    <td className="px-2 border-r border-slate-200 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {row.verifiedAt || '-'}
                    </td>
                    <td className={`px-2 border-r border-slate-200 whitespace-nowrap ${badge.cellClass}`}>
                      {badge.label}
                    </td>
                    <td className="px-2 text-slate-700 truncate max-w-[260px]" title={row.statusNote}>
                      {row.statusNote || '-'}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Bottom Summary Strip */}
      <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-700 shrink-0">
        <div className="flex items-center gap-4 font-mono tabular-nums">
          <span>选中数目: {selectedIds.size}</span>
          <span>独立核验队列: {verifyQueueLength} 条待核验</span>
        </div>
        <div className="text-slate-500">
          点击主播ID可查看公会后台核验返回的原始 JSON 报文
        </div>
      </div>

      {/* CSV Export & Mobile/Web Download Center Modal */}
      {exportModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 w-full max-w-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  CSV 导出下载中心（支持电脑网页端与手机浏览器直接下载）
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  导出字段：主播ID、昵称、粉丝数、金币、采集时间、核验状态、状态备注（UTF-8 BOM 编码防乱码）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={generatingCsv}
                onClick={() => handleGenerateCsv('invitable')}
                className="p-3.5 border border-emerald-600 bg-emerald-50/70 hover:bg-emerald-100/80 text-left space-y-1 transition-colors cursor-pointer disabled:opacity-55"
              >
                <div className="text-xs font-bold text-emerald-950">
                  只导出合格主播 (可邀请 + 进阶邀请)
                </div>
                <div className="text-[11px] text-emerald-800">
                  仅导出通过公会后台批量邀请查询锁定的可邀请与进阶邀请主播名单
                </div>
              </button>

              <button
                type="button"
                disabled={generatingCsv}
                onClick={() => handleGenerateCsv('all')}
                className="p-3.5 border border-slate-300 bg-slate-50 hover:bg-slate-100 text-left space-y-1 transition-colors cursor-pointer disabled:opacity-55"
              >
                <div className="text-xs font-bold text-slate-900">全量导出全部已采集主播</div>
                <div className="text-[11px] text-slate-600">
                  导出包含可邀请、其他公会、大区不匹配、资质不符合及待核验全量数据
                </div>
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700">
                已生成的 CSV 文件下载链接（手机端可直接点击下载或复制链接打开）：
              </div>
              <div className="max-h-60 overflow-y-auto border border-slate-200 divide-y divide-slate-100">
                {exportFiles.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">
                    点击上方按钮生成 CSV 导出文件，下载链接将显示在此处
                  </div>
                ) : (
                  exportFiles.map((f) => {
                    const fullDownloadLink = `${window.location.origin}${f.downloadUrl}`;
                    return (
                      <div
                        key={f.id}
                        className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-mono font-semibold text-slate-900 truncate">
                            {f.filename}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {f.scopeLabel} · {f.rowCount} 条 · {(f.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                            {f.createdAt}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(fullDownloadLink);
                              onNotify('已复制手机/网页通用下载链接');
                            }}
                            className="h-7 px-2.5 text-xs border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>复制链接</span>
                          </button>

                          <a
                            href={f.downloadUrl}
                            download={f.filename}
                            className="h-7 px-3 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>点击下载 CSV</span>
                          </a>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Independent Verification Audit Logs Drawer */}
      {logsDrawerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-2xl bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">公会后台独立核验日志</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  单独限速队列执行记录 · 包含 X-Bogus 签名、代理链路及每条主播核验原始返回报文
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLogsDrawerOpen(false)}
                className="text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-600">状态筛选:</span>
                <select
                  value={logStatusFilter}
                  onChange={(e) => setLogStatusFilter(e.target.value)}
                  className="h-7 px-2 border border-slate-300 bg-white"
                >
                  <option value="">全部日志</option>
                  <option value="invitable">invitable (可邀请)</option>
                  <option value="other_guild">other_guild (其他公会)</option>
                  <option value="region_mismatch">region_mismatch (大区不匹配)</option>
                  <option value="unqualified">unqualified (资质不符合)</option>
                  <option value="failed">failed (核验失败)</option>
                </select>
                <button
                  type="button"
                  onClick={fetchVerifyLogs}
                  className="h-7 px-2.5 border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                >
                  刷新日志
                </button>
              </div>

              <button
                type="button"
                onClick={async () => {
                  if (isTenantMode) return;
                  await customFetch('/api/verify/logs/clear', { method: 'POST' });
                  setVerifyLogs([]);
                  onNotify('已清空核验日志');
                }}
                className="h-7 px-2.5 border border-slate-300 bg-white hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
              >
                清空日志
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-200 text-xs">
              {verifyLogs.length === 0 ? (
                <div className="py-16 text-center text-slate-400">暂无核验日志记录</div>
              ) : (
                verifyLogs.map((log) => {
                  const badge = STATUS_BADGE_MAP[log.verifyStatus || 'pending'];
                  const expanded = expandedLogId === log.id;
                  return (
                    <div key={log.id} className="p-3.5 space-y-2 hover:bg-slate-50/70">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            @{log.displayId}
                          </span>
                          <span className={`px-1.5 py-0.5 text-[11px] ${badge.cellClass}`}>
                            {badge.label}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {log.timeText} · {log.durationMs}ms
                        </span>
                      </div>

                      <div className="text-slate-700">{log.statusNote}</div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
                        <span>X-Bogus: {log.xBogus || '-'} · 代理: {log.proxyUsed}</span>
                        <button
                          type="button"
                          onClick={() => setExpandedLogId(expanded ? null : log.id)}
                          className="text-blue-700 hover:underline cursor-pointer"
                        >
                          {expanded ? '收起原始返回报文' : '查看原始返回报文'}
                        </button>
                      </div>

                      {expanded && (
                        <pre className="p-2.5 bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all">
                          {log.rawResponse || '{}'}
                        </pre>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk Import IDs Modal */}
      {importModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">批量导入主播 unique_id</h3>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <textarea
              rows={7}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={`每行一个主播 unique_id（仅收集用户名），开启“自动核验”后将自动进入独立限速核验队列`}
              className="w-full p-2.5 text-xs font-mono border border-slate-300 focus:outline-none focus:border-blue-600"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="h-8 px-3.5 text-xs font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={async () => {
                  const list = importText
                    .split(/[\n,\s]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  if (list.length === 0) {
                    onNotify('请先输入至少一个主播 unique_id');
                    return;
                  }
                  setImporting(true);
                  try {
                    await onImportHandles(list, false, '手动导入');
                    setImportText('');
                    setImportModalOpen(false);
                    await fetchTable();
                  } finally {
                    setImporting(false);
                  }
                }}
                className="h-8 px-4 text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-55"
              >
                {importing ? '正在导入...' : '导入并入队'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Streamer Detail & Raw Verification JSON Drawer */}
      {inspectRecord && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 flex justify-end">
          <div className="w-full max-w-lg bg-white h-full border-l border-slate-200 p-5 flex flex-col justify-between overflow-y-auto">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">@{inspectRecord.displayId}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    昵称: {inspectRecord.nickname} · 区域: {inspectRecord.region} ·{' '}
                    {inspectRecord.isQualifiedLocked ? '已锁定合格主播' : '未锁定'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectRecord(null)}
                  className="text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 border border-slate-200 bg-slate-50">
                  <div className="text-slate-500">粉丝数 / 金币</div>
                  <div className="font-mono font-semibold text-slate-900 mt-1 tabular-nums">
                    {inspectRecord.followers.toLocaleString()} /{' '}
                    {inspectRecord.coins.toLocaleString()}
                  </div>
                </div>
                <div className="p-3 border border-slate-200 bg-slate-50">
                  <div className="text-slate-500">核验状态</div>
                  <div className="font-semibold text-slate-900 mt-1">
                    {STATUS_BADGE_MAP[inspectRecord.verifyStatus || 'pending'].label}
                  </div>
                </div>
              </div>

              <div className="p-3 border border-slate-200 bg-slate-50 text-xs space-y-1">
                <div className="text-slate-500">状态备注</div>
                <div className="text-slate-900">{inspectRecord.statusNote || '-'}</div>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="font-semibold text-slate-800">核验返回原始信息 (Raw Response)</div>
                <pre className="p-3 bg-slate-900 text-slate-100 text-[11px] font-mono max-h-60 overflow-auto whitespace-pre-wrap break-all">
                  {inspectRecord.verifyRawJson || '尚未执行公会后台核验'}
                </pre>
              </div>

              <div className="space-y-2 pt-2">
                <button
                  type="button"
                  onClick={async () => {
                    await onVerifySelected([inspectRecord.id]);
                    setInspectRecord(null);
                    await fetchTable();
                  }}
                  className="w-full h-8 px-3 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                >
                  加入独立限速队列重新核验
                </button>

              </div>
            </div>

            <div className="pt-4 text-[11px] text-slate-400 font-mono tabular-nums">
              采集时间: {inspectRecord.createdAt} · 核验时间: {inspectRecord.verifiedAt || '-'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
