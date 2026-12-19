import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Copy,
  Check,
  Monitor,
  Server,
  Smartphone,
  HardDrive,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  InstallerCatalogResponse,
  InstallerEdition,
  InstallerPackageInfo,
} from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  downloadInstallerViaJsonChunks,
  type InstallerTargetKey,
  type ReadyInstallerBlob,
} from '../utils/safeInstallerDownload';

interface InstallerCenterViewProps {
  installedVersion: string;
  onNotify: (msg: string) => void;
}

type DownloadTaskPhase =
  | 'waiting'
  | 'preparing'
  | 'downloading'
  | 'verifying'
  | 'completed'
  | 'cancelled'
  | 'error';

type QueueOverallStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';

interface DownloadTaskState {
  edition: InstallerEdition;
  label: string;
  chineseFilename: string;
  defaultPort: number;
  phase: DownloadTaskPhase;
  loadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  percent: number;
  sha256Short: string;
  blobUrl?: string;
  errorMessage?: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 KB';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '-- KB/s';
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function phaseLabelText(phase: DownloadTaskPhase): string {
  switch (phase) {
    case 'waiting':
      return '排队等待中';
    case 'preparing':
      return '正在封装 PE64 自解压镜像';
    case 'downloading':
      return '正在高速接收数据流';
    case 'verifying':
      return '正在校验完整性并唤起保存';
    case 'completed':
      return '下载完成 · 已触发保存';
    case 'cancelled':
      return '已手动取消';
    case 'error':
      return '传输异常';
  }
}

export const InstallerCenterView: React.FC<InstallerCenterViewProps> = ({
  installedVersion,
  onNotify,
}) => {
  const [catalog, setCatalog] = useState<InstallerCatalogResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Sequential .exe download queue & standalone progress panel state
  const [overallStatus, setOverallStatus] = useState<QueueOverallStatus>('idle');
  const [tasks, setTasks] = useState<DownloadTaskState[]>([]);
  const [lastRequestedEditions, setLastRequestedEditions] = useState<InstallerEdition[]>([
    'collector',
    'master',
  ]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef<boolean>(true);
  const [directDownloadingKey, setDirectDownloadingKey] = useState<string | null>(null);
  const [directPercent, setDirectPercent] = useState<number>(0);
  const [readyDirectFile, setReadyDirectFile] = useState<ReadyInstallerBlob | null>(null);
  const readyDirectUrlRef = useRef<string | null>(null);
  const taskBlobUrlsRef = useRef<string[]>([]);

  const replaceReadyDirectFile = useCallback((next: ReadyInstallerBlob | null) => {
    if (readyDirectUrlRef.current && readyDirectUrlRef.current !== next?.blobUrl) {
      URL.revokeObjectURL(readyDirectUrlRef.current);
    }
    readyDirectUrlRef.current = next?.blobUrl || null;
    setReadyDirectFile(next);
  }, []);

  const mapUrlToTargetKey = (url: string): InstallerTargetKey => {
    if (url.includes('collector.exe')) return 'collector-exe';
    if (url.includes('master.exe')) return 'master-exe';
    if (url.includes('collector.zip')) return 'collector-zip';
    if (url.includes('master.zip')) return 'master-zip';
    return 'bundle';
  };

  const handleDirectDownload = async (url: string, filename: string, key: string) => {
    if (directDownloadingKey) return;
    setDirectDownloadingKey(key);
    setDirectPercent(2);
    replaceReadyDirectFile(null);
    onNotify(`正在当前窗口并发分片下载: ${filename}...`);
    try {
      const target = mapUrlToTargetKey(url);
      const result = await downloadInstallerViaJsonChunks(target, {
        filenameOverride: filename,
        onProgress: (p) => setDirectPercent(p.percent),
      });
      replaceReadyDirectFile(result);
      onNotify(`【已合成就绪】${filename} 已触发保存，若未弹窗可点击绿色「立即保存到电脑」按钮！`);
    } catch (err) {
      onNotify(
        `传输失败: ${err instanceof Error ? err.message : '网络波动'}，请点击重试或检查当前页面连接`
      );
    } finally {
      setDirectDownloadingKey(null);
      setDirectPercent(0);
    }
  };

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  useEffect(() => {
    mountedRef.current = true;
    fetch('/api/installer/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (mountedRef.current && data?.packages) {
          setCatalog(data as InstallerCatalogResponse);
        }
      })
      .catch(() => {});

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      if (readyDirectUrlRef.current) {
        URL.revokeObjectURL(readyDirectUrlRef.current);
        readyDirectUrlRef.current = null;
      }
      for (const u of taskBlobUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      taskBlobUrlsRef.current = [];
    };
  }, []);

  const versionText = catalog?.version || installedVersion || '61011.5.0';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  const collectorPkg: InstallerPackageInfo = catalog?.packages.collector || {
    edition: 'collector',
    format: 'exe',
    packageName: '金狮采集器 · 独立采集核验安装程序 (.exe)',
    subtitle:
      '金狮集团 · 优选传媒 独立挂机采集与公会后台核验端（双击 .exe 自动释放并启动 · 免后台登录锁 · 默认端口 3010 · 同机双开自动推送合格主播）',
    version: versionText,
    defaultPort: 3010,
    filename: `GoldenLion_Collector_Setup_v${versionText}.exe`,
    chineseFilename: `金狮采集器_独立采集核验版安装程序_v${versionText}.exe`,
    downloadUrl: '/api/installer/download?edition=collector&format=exe',
    precompiledFrontendReady: true,
    supportedPlatforms: ['Windows 10 / 11 (x64 原生 .exe 自解压安装程序)'],
    includedModules: [
      '原生 Windows x64 PE32+ 自解压引导头 (双击自动释放目录并拉起本地服务)',
      '内置双实例浏览器 (TikTok 直播广场采集 + Live Backstage 公会后台)',
      '公会账号 Cookie 复用 + X-Bogus 签名 + 独立限速防风控核验队列',
      '全量 / 仅合格(invitable)主播 CSV 报表导出 + 自动推送本机总客户端公共池',
      '预编译前端 + 纯精简运行时依赖 (无需 C++ 编译环境，适配所有 Windows 10/11 电脑)',
    ],
  };

  const masterPkg: InstallerPackageInfo = catalog?.packages.master || {
    edition: 'master',
    format: 'exe',
    packageName: '金狮总客户端 · 主播分配总管理后台安装程序 (.exe)',
    subtitle:
      '金狮集团 · 优选传媒 管理员总控台 + 员工手机网页端服务（双击 .exe 自动释放并启动 · 含 SQLite 四表数据库 · 双层权限 · 端口 3000）',
    version: versionText,
    defaultPort: 3000,
    filename: `GoldenLion_MasterClient_Setup_v${versionText}.exe`,
    chineseFilename: `金狮总客户端_主播分配总管理后台安装程序_v${versionText}.exe`,
    downloadUrl: '/api/installer/download?edition=master&format=exe',
    precompiledFrontendReady: true,
    supportedPlatforms: ['Windows 10 / 11 (x64 原生 .exe 自解压安装程序)'],
    includedModules: [
      '原生 Windows x64 PE32+ 自解压引导头 (双击自动部署并打印局域网员工端地址)',
      'SQLite 核心四表数据库 (直连 Node 22.5+ 内置 node:sqlite，零 C++ 编译报错)',
      '总公共主播池 + 手动勾选分配 + 自动轮询均分 + 员工名下主播回收重分配',
      '员工账号管理 (新增 / 禁用即时下线 / 重置密码) + 员工邀约业绩看板',
      '内置员工手机网页端服务 (/staff 手机浏览器独立登录跟进) + 全套内置采集核验模块',
    ],
  };

  const getPackageByEdition = useCallback(
    (edition: InstallerEdition): InstallerPackageInfo =>
      edition === 'collector' ? collectorPkg : masterPkg,
    [collectorPkg, masterPkg]
  );

  const updateTask = useCallback(
    (edition: InstallerEdition, patch: Partial<DownloadTaskState>) => {
      if (!mountedRef.current) return;
      setTasks((prev) =>
        prev.map((item) => (item.edition === edition ? { ...item, ...patch } : item))
      );
    },
    []
  );

  const startDownloadQueue = useCallback(
    async (editions: InstallerEdition[]) => {
      if (overallStatus === 'running') {
        onNotify('当前已有安装包正在下载传输中，请等待完成或先点击取消下载');
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setLastRequestedEditions(editions);
      const initialTasks: DownloadTaskState[] = editions.map((ed, idx) => {
        const pkg = getPackageByEdition(ed);
        return {
          edition: ed,
          label:
            ed === 'collector'
              ? `${editions.length > 1 ? `0${idx + 1}. ` : ''}金狮采集器 · 独立采集端`
              : `${editions.length > 1 ? `0${idx + 1}. ` : ''}金狮总控台 · 管理后台`,
          chineseFilename: pkg.chineseFilename,
          defaultPort: pkg.defaultPort,
          phase: 'waiting',
          loadedBytes: 0,
          totalBytes: 0,
          speedBytesPerSec: 0,
          percent: 0,
          sha256Short: '',
        };
      });

      setTasks(initialTasks);
      setOverallStatus('running');

      if (editions.length > 1) {
        onNotify('已启动双端 Windows .exe 安装包顺序连下队列（共 2 个文件）');
      } else {
        const singlePkg = getPackageByEdition(editions[0]);
        onNotify(`开始下载：${singlePkg.chineseFilename}`);
      }

      for (let i = 0; i < editions.length; i++) {
        const ed = editions[i];
        const pkg = getPackageByEdition(ed);

        if (controller.signal.aborted) break;

        updateTask(ed, {
          phase: 'preparing',
          loadedBytes: 0,
          totalBytes: 0,
          speedBytesPerSec: 0,
          percent: 2,
          errorMessage: undefined,
        });

        try {
          const targetKey: InstallerTargetKey = ed === 'collector' ? 'collector-exe' : 'master-exe';
          const result = await downloadInstallerViaJsonChunks(targetKey, {
            filenameOverride: pkg.chineseFilename,
            signal: controller.signal,
            onProgress: (p) => {
              updateTask(ed, {
                phase: p.phase,
                loadedBytes: p.loadedBytes,
                totalBytes: p.totalBytes,
                speedBytesPerSec: p.speedBytesPerSec,
                percent: p.percent,
                sha256Short: p.sha256Short,
              });
            },
          });

          if (controller.signal.aborted) break;

          if (result.blobUrl) {
            taskBlobUrlsRef.current.push(result.blobUrl);
          }

          updateTask(ed, {
            phase: 'completed',
            loadedBytes: result.totalBytes,
            totalBytes: result.totalBytes,
            percent: 100,
            sha256Short: result.sha256Short,
            blobUrl: result.blobUrl,
          });

          // Brief pause before auto-triggering the next independent .exe download
          if (i < editions.length - 1 && !controller.signal.aborted) {
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(resolve, 380);
              controller.signal.addEventListener(
                'abort',
                () => {
                  window.clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
            });
          }
        } catch (err) {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            if (mountedRef.current) {
              setTasks((prev) =>
                prev.map((item) =>
                  item.phase === 'completed'
                    ? item
                    : { ...item, phase: 'cancelled', speedBytesPerSec: 0 }
                )
              );
              setOverallStatus('cancelled');
              onNotify('已取消当前安装包下载任务');
            }
            return;
          }

          const message = err instanceof Error ? err.message : '网络传输失败';
          updateTask(ed, {
            phase: 'error',
            speedBytesPerSec: 0,
            errorMessage: message,
          });
          if (mountedRef.current) {
            setOverallStatus('error');
            onNotify(`下载失败：${message}`);
          }
          return;
        }
      }

      if (mountedRef.current && !controller.signal.aborted) {
        setOverallStatus('completed');
        onNotify(
          editions.length > 1
            ? '采集器独立端与总客户端 .exe 安装包已依次下载完毕！'
            : 'Windows .exe 安装程序已下载完毕！'
        );
      }
    },
    [getPackageByEdition, onNotify, overallStatus, updateTask]
  );

  const handleCancelDownload = () => {
    abortControllerRef.current?.abort();
  };

  const handleDismissPanel = () => {
    if (overallStatus === 'running') return;
    setOverallStatus('idle');
    setTasks([]);
  };

  const copyToClipboard = async (text: string, key: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
      onNotify(msg);
    } catch {
      onNotify('复制失败，请手动选中文本框链接复制');
    }
  };

  const handlePWAInstall = async () => {
    const accepted = await install();
    if (accepted) {
      onNotify('已成功安装桌面/手机快捷应用');
    }
  };

  // Compute aggregate progress metrics for the standalone transfer panel
  const totalTasksCount = tasks.length;
  const completedTasksCount = tasks.filter((t) => t.phase === 'completed').length;
  const activeTaskIndex = Math.min(
    totalTasksCount,
    Math.max(
      1,
      tasks.findIndex(
        (t) =>
          t.phase === 'preparing' ||
          t.phase === 'downloading' ||
          t.phase === 'verifying'
      ) + 1 || completedTasksCount + 1
    )
  );
  const overallPercent =
    totalTasksCount > 0
      ? Math.round(tasks.reduce((acc, t) => acc + t.percent, 0) / totalTasksCount)
      : 0;
  const isQueueRunning = overallStatus === 'running';

  const renderPackageCard = (
    pkg: InstallerPackageInfo,
    indexLabel: string,
    IconComp: React.ComponentType<{ className?: string }>,
    accentBtnClass: string
  ) => {
    const fullUrl = `${origin}${pkg.downloadUrl}`;
    const isCopied = copiedKey === pkg.edition;
    const currentTask = tasks.find((t) => t.edition === pkg.edition);
    const isThisCardRunning =
      isQueueRunning &&
      currentTask &&
      (currentTask.phase === 'preparing' ||
        currentTask.phase === 'downloading' ||
        currentTask.phase === 'verifying');

    return (
      <section className="border border-[#d4af37]/35 bg-[#0e111a] p-5 flex flex-col justify-between space-y-5 shadow-xl text-slate-100">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3 border-b border-[#252a3b] pb-3.5">
            <div className="flex items-start gap-2.5">
              <IconComp className="w-5 h-5 text-[#f6e090] mt-0.5 shrink-0" />
              <div>
                <div className="flex items-center gap-2 text-xs text-[#c59b27]">
                  <span className="font-semibold text-[#f6e090]">{indexLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>Windows x64 自解压安装程序</span>
                </div>
                <h2 className="text-base font-extrabold text-white mt-0.5">{pkg.packageName}</h2>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">{pkg.subtitle}</p>
              </div>
            </div>
            <span className="font-mono text-xs font-semibold text-[#f6e090] tabular-nums whitespace-nowrap bg-[#181c28] px-2 py-0.5 border border-[#d4af37]/30">
              v{pkg.version}
            </span>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-xs bg-[#131622] p-3 border border-[#2b3245]">
            <div>
              <dt className="text-[#a89972]">安装包格式与系统</dt>
              <dd className="font-medium text-slate-200 mt-0.5">
                Windows 10 / 11 (.exe)
              </dd>
            </div>
            <div>
              <dt className="text-[#a89972]">默认运行端口</dt>
              <dd className="font-mono tabular-nums font-semibold text-[#f6e090] mt-0.5">
                127.0.0.1:{pkg.defaultPort} (支持同机双开)
              </dd>
            </div>
            <div>
              <dt className="text-[#a89972]">前端界面打包状态</dt>
              <dd className="font-medium text-emerald-400 mt-0.5">
                {pkg.precompiledFrontendReady ? '已预编译生产包 · 双击即部署' : '含完整源码'}
              </dd>
            </div>
            <div>
              <dt className="text-[#a89972]">浏览器内核调用</dt>
              <dd className="font-medium text-slate-200 mt-0.5">
                自动复用本机 Chrome / Edge
              </dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#d4af37]">金狮安装包内置模块清单：</h3>
            <ul className="space-y-1.5 text-xs text-slate-300">
              {pkg.includedModules.map((mod, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <HardDrive className="w-3.5 h-3.5 text-[#d4af37] mt-0.5 shrink-0" />
                  <span>{mod}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="text-xs font-medium text-[#a89972] block">
              外部浏览器直接下载 .exe 直链：
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={fullUrl}
                className="flex-1 h-8 px-2.5 text-xs font-mono bg-[#141824] border border-[#333b50] text-[#f6e090] focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  copyToClipboard(
                    fullUrl,
                    pkg.edition,
                    `已复制「${pkg.packageName}」下载直链，可粘贴到电脑浏览器直接下载`
                  )
                }
                className="h-8 px-3 text-xs font-semibold border border-[#d4af37]/40 bg-[#181c28] hover:bg-[#242a3d] text-[#f6e090] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {isCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-[#f6e090]" />
                    <span>复制直链</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-[#252a3b] space-y-2">
          <button
            type="button"
            disabled={isQueueRunning}
            onClick={() => void startDownloadQueue([pkg.edition])}
            className="w-full h-10 px-4 bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f3e5ab] hover:brightness-110 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0 cursor-pointer shadow-md"
          >
            {isThisCardRunning ? (
              <>
                <Loader2 className="w-4 h-4 shrink-0 animate-spin text-slate-950" />
                <span className="font-mono tabular-nums text-slate-950">
                  正在传输 {pkg.chineseFilename} ({currentTask.percent}%)
                </span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 shrink-0 text-slate-950" />
                <span>单独流式下载 {pkg.chineseFilename}</span>
              </>
            )}
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={Boolean(directDownloadingKey)}
              onClick={() =>
                handleDirectDownload(
                  `/download/${pkg.edition}.zip`,
                  `金狮集团_优选传媒_${pkg.edition === 'collector' ? '独立采集端' : '总客户端管理后台'}_免安装包_v${versionText}.zip`,
                  `${pkg.edition}-zip`
                )
              }
              className="h-9 px-3 text-xs font-semibold border border-[#2b3245] bg-[#141824] hover:bg-[#1e2336] text-[#f6e090] inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5 shrink-0 text-[#d4af37]" />
              <span>
                {directDownloadingKey === `${pkg.edition}-zip` ? `分片下载中 (${directPercent}%)` : '📦 绿色免安装 (.zip 推荐)'}
              </span>
            </button>
            <button
              type="button"
              disabled={Boolean(directDownloadingKey)}
              onClick={() =>
                handleDirectDownload(
                  `/download/${pkg.edition}.exe`,
                  pkg.chineseFilename,
                  `${pkg.edition}-exe`
                )
              }
              className="h-9 px-3 text-xs font-semibold border border-[#2b3245] bg-[#141824] hover:bg-[#1e2336] text-slate-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5 shrink-0 text-slate-400" />
              <span>
                {directDownloadingKey === `${pkg.edition}-exe` ? `分片下载中 (${directPercent}%)` : '⚡ 原生自解压 (.exe)'}
              </span>
            </button>
          </div>
        </div>
      </section>
    );
  };

  return (
    <div className="p-5 max-w-[1440px] mx-auto space-y-5">
      {/* Primary Top Banner with One-Click Sequential Dual .exe Shortcut */}
      <div className="border border-[#d4af37]/35 bg-[#0c0e15] p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5 shadow-2xl">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-[#a89972]">
            <span className="text-[#f6e090] font-bold">🦁 金狮集团 · 优选传媒</span>
            <span aria-hidden="true">·</span>
            <span>当前构建版本</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono font-semibold text-[#f6e090] tabular-nums">
              v{versionText}
            </span>
            <span aria-hidden="true">·</span>
            <span>Windows x64 原生安装程序</span>
          </div>
          <h1 className="text-lg font-extrabold text-white tracking-tight">
            软件安装包下载中心 · 一键获取采集器独立端与总客户端管理后台
          </h1>
          <p className="text-xs text-slate-300 max-w-3xl leading-relaxed">
            点击右侧快捷按钮将自动按序触发「金狮采集器独立端 (.exe)」与「金狮总客户端管理后台 (.exe)」两个独立安装程序下载，避免浏览器拦截多文件并发保存；同机双开时端口自动隔离为 3010 与 3000，合格主播自动推入总客户端公共池。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={Boolean(directDownloadingKey)}
            onClick={() =>
              handleDirectDownload(
                '/download/all-in-one.zip',
                `金狮集团_优选传媒_全套安装包_双端合集_v${versionText}.zip`,
                'all-bundle'
              )
            }
            className="h-10 px-4 text-xs font-bold border border-[#d4af37]/60 bg-[#16140d] hover:bg-[#252014] text-[#f6e090] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 shadow-sm cursor-pointer disabled:opacity-60"
          >
            <Download className={`w-4 h-4 shrink-0 text-[#f6e090] ${directDownloadingKey === 'all-bundle' ? 'animate-bounce' : ''}`} />
            <span>
              {directDownloadingKey === 'all-bundle' ? `正在安全拉取合集 (${directPercent}%)...` : '免拦截合集直下 (双端 ZIP+EXE)'}
            </span>
          </button>

          <button
            type="button"
            disabled={isQueueRunning}
            onClick={() => void startDownloadQueue(['collector', 'master'])}
            className="h-10 px-5 text-xs font-bold bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f3e5ab] hover:brightness-110 disabled:opacity-65 disabled:cursor-not-allowed text-slate-950 inline-flex items-center gap-2 transition-all whitespace-nowrap shrink-0 cursor-pointer shadow-lg"
          >
            {isQueueRunning ? (
              <>
                <Loader2 className="w-4 h-4 shrink-0 animate-spin text-slate-950" />
                <span className="font-mono tabular-nums text-slate-950">
                  正在连下双端安装包 ({activeTaskIndex}/{totalTasksCount} · {overallPercent}%)
                </span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 shrink-0 text-slate-950" />
                <span>一键连下双端最新 .exe 安装包</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Windows 10/11 Environment Compatibility & Node 22 LTS Guide */}
      <div className="border border-[#2b3348] bg-[#0e111a] px-5 py-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3 text-xs">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[#f6e090] font-bold">
            <span>Windows 10 / 11 全机型兼容运行说明</span>
            <span aria-hidden="true" className="text-[#a89972]">·</span>
            <span className="font-normal text-slate-300">免 C++ 编译 · 精简纯生产依赖 · 直连 Node 22 内置 SQLite</span>
          </div>
          <p className="text-slate-400 leading-relaxed">
            仅需本机已安装 <strong className="text-slate-200 font-mono">Node.js 22.5+ LTS</strong> 与 Edge / Chrome 浏览器；启动器会自动校验版本并采用国内镜像极速安装精简运行组件，无需 Visual Studio 或 Python 编译环境。
          </p>
        </div>
        <a
          href="https://nodejs.org/zh-cn/download"
          target="_blank"
          rel="noopener noreferrer"
          className="h-9 px-3.5 text-xs font-semibold border border-[#d4af37]/45 bg-[#16140d] hover:bg-[#242014] text-[#f6e090] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <Download className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
          <span>前往官网下载 Node.js 22 LTS</span>
        </a>
      </div>

      {/* Ready-to-Save Synchronous Download Banner for Chrome Iframes */}
      {readyDirectFile && (
        <div className="border border-emerald-500/60 bg-[#0d1c16] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xl">
          <div className="flex items-center gap-2.5 text-xs">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
            <div className="space-y-0.5">
              <div className="font-bold text-emerald-300">
                安装包已在本地内存合成就绪：{readyDirectFile.filename}
              </div>
              <div className="text-[11px] text-emerald-200/80">
                大小 {formatBytes(readyDirectFile.totalBytes)} · 若浏览器未自动弹窗保存，请直接点击右侧绿色按钮立即保存到电脑。
              </div>
            </div>
          </div>
          <a
            href={readyDirectFile.blobUrl}
            download={readyDirectFile.filename}
            className="h-9 px-4 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 shadow cursor-pointer transition-colors"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>立即保存到电脑</span>
          </a>
        </div>
      )}

      {/* Download Troubleshoot & Anti-Block Warning Box */}
      <div className="border border-[#d4af37]/40 bg-[#10131e] p-4 text-xs text-slate-300 space-y-3 shadow-lg">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-[#f6e090] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h2 className="font-bold text-[#f6e090] text-xs">
              【内置加密 JSON 分片直传】防 ERR_CONNECTION_RESET / 防浏览器拦截说明
            </h2>
            <p className="text-slate-300 leading-relaxed">
              请勿直接在新浏览器标签打开外部地址下载（部分网络会对预览域名新标签或二进制 `.exe/.zip` 直链重置连接报 ERR_CONNECTION_RESET）。本页面所有下载按钮均已升级为<strong className="text-[#f6e090]">页面内加密 JSON 分片通道</strong>：在当前已打开的页面内部自动分片拉取并本地合成文件保存，无需跳转外部网址，100% 不掉线、不被拦截！
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
          {/* Option 1: Green ZIP Packages */}
          <div className="bg-[#151926] p-3 border border-[#2b3348] space-y-2">
            <div className="font-bold text-white flex items-center justify-between">
              <span>① 绿色 ZIP 压缩包 (强烈推荐)</span>
              <span className="text-[10px] text-[#f6e090] bg-[#221c0e] px-1 border border-[#d4af37]/40">绝不拦截</span>
            </div>
            <p className="text-slate-400 text-[11px] leading-relaxed">
              标准 ZIP 压缩包，杜绝杀毒与浏览器误报。右键解压后双击 .bat 即可秒启：
            </p>
            <div className="flex flex-col gap-1.5 pt-1">
              <button
                type="button"
                disabled={Boolean(directDownloadingKey)}
                onClick={() =>
                  handleDirectDownload(
                    '/download/master.zip',
                    `金狮集团_优选传媒_总管理后台免拦截包_v${versionText}.zip`,
                    'sub-mas-zip'
                  )
                }
                className="h-7 px-2 text-[11px] font-semibold bg-[#1e2336] hover:bg-[#282f48] text-[#f6e090] border border-[#d4af37]/30 inline-flex items-center justify-between transition-colors cursor-pointer disabled:opacity-60"
              >
                <span>📦 金狮总客户端管理后台.zip</span>
                <Download className="w-3 h-3 text-[#d4af37]" />
              </button>
              <button
                type="button"
                disabled={Boolean(directDownloadingKey)}
                onClick={() =>
                  handleDirectDownload(
                    '/download/collector.zip',
                    `金狮集团_优选传媒_独立采集端免拦截包_v${versionText}.zip`,
                    'sub-col-zip'
                  )
                }
                className="h-7 px-2 text-[11px] font-semibold bg-[#1e2336] hover:bg-[#282f48] text-[#f6e090] border border-[#d4af37]/30 inline-flex items-center justify-between transition-colors cursor-pointer disabled:opacity-60"
              >
                <span>📦 金狮采集器独立端.zip</span>
                <Download className="w-3 h-3 text-[#d4af37]" />
              </button>
              <button
                type="button"
                disabled={Boolean(directDownloadingKey)}
                onClick={() =>
                  handleDirectDownload(
                    '/download/all-in-one.zip',
                    `金狮集团_优选传媒_全套安装包_双端合集_v${versionText}.zip`,
                    'sub-all-zip'
                  )
                }
                className="h-7 px-2 text-[11px] font-semibold bg-gradient-to-r from-[#b8860b] to-[#d4af37] text-slate-950 inline-flex items-center justify-between font-bold cursor-pointer disabled:opacity-60"
              >
                <span>📦 双端合集全套打包.zip</span>
                <Download className="w-3 h-3 text-slate-950" />
              </button>
            </div>
          </div>

          {/* Option 2: Windows PowerShell One-liner */}
          <div className="bg-[#151926] p-3 border border-[#2b3348] space-y-2 md:col-span-2">
            <div className="font-bold text-white flex items-center justify-between">
              <span>② Windows PowerShell 一键极速命令（100% 绕过任何浏览器下载限制）</span>
              <span className="text-[10px] text-[#a89972] font-normal">按 Win+R 输入 powershell 粘贴回车</span>
            </div>
            <div className="space-y-2 pt-1 text-[11px]">
              <div>
                <div className="flex items-center justify-between pb-1 text-slate-300 font-medium">
                  <span>总客户端管理后台（主播分配+员工手机端）：</span>
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard(
                        `iwr -useb "${origin}/download/master.zip" -OutFile master.zip; Expand-Archive -Force master.zip; & (Get-Item .\\*\\一键安装并启动_总客户端管理后台_Windows.bat).FullName`,
                        'ps-master',
                        '已复制总客户端 PowerShell 一键拉取启动命令！在电脑按 Win+R 输入 powershell 回车粘贴即可'
                      )
                    }
                    className="text-[#f6e090] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'ps-master' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'ps-master' ? '已复制命令' : '复制一键命令'}</span>
                  </button>
                </div>
                <div className="font-mono text-[10px] bg-[#0c0e15] text-[#f6e090] p-1.5 select-all overflow-x-auto whitespace-pre border border-[#2e3549]">
                  {`iwr -useb "${origin}/download/master.zip" -OutFile master.zip; Expand-Archive -Force master.zip; & (Get-Item .\\*\\一键安装并启动_总客户端管理后台_Windows.bat).FullName`}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between pb-1 text-slate-300 font-medium">
                  <span>采集器独立端（直播广场采集+公会后台核验）：</span>
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard(
                        `iwr -useb "${origin}/download/collector.zip" -OutFile collector.zip; Expand-Archive -Force collector.zip; & (Get-Item .\\*\\一键安装并启动_采集器独立版_Windows.bat).FullName`,
                        'ps-collector',
                        '已复制采集器 PowerShell 一键拉取启动命令！在电脑按 Win+R 输入 powershell 回车粘贴即可'
                      )
                    }
                    className="text-[#f6e090] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'ps-collector' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'ps-collector' ? '已复制' : '复制一键命令'}</span>
                  </button>
                </div>
                <div className="font-mono text-[10px] bg-[#0c0e15] text-[#f6e090] p-1.5 select-all overflow-x-auto whitespace-pre border border-[#2e3549]">
                  {`iwr -useb "${origin}/download/collector.zip" -OutFile collector.zip; Expand-Archive -Force collector.zip; & (Get-Item .\\*\\一键安装并启动_采集器独立版_Windows.bat).FullName`}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Standalone Real-Time Download Transfer Progress Panel */}
      {overallStatus !== 'idle' && tasks.length > 0 && (
        <section
          aria-live="polite"
          className="border border-[#d4af37]/40 bg-[#0e111a] divide-y divide-[#252a3b] text-slate-100 shadow-2xl"
        >
          {/* Panel Header: Queue Stage + Aggregate Percentage + Cancel / Retry / Dismiss */}
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 bg-[#141824]">
            <div className="flex items-center gap-2.5 min-w-0">
              {overallStatus === 'running' && (
                <Loader2 className="w-4 h-4 text-[#f6e090] animate-spin shrink-0" />
              )}
              {overallStatus === 'completed' && (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              {overallStatus === 'cancelled' && (
                <XCircle className="w-4 h-4 text-amber-400 shrink-0" />
              )}
              {overallStatus === 'error' && (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}

              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  {overallStatus === 'running' && (
                    <span>
                      下载任务队列进行中 · 第{' '}
                      <span className="font-mono text-[#f6e090] tabular-nums">{activeTaskIndex}</span> /{' '}
                      <span className="font-mono text-[#f6e090] tabular-nums">{totalTasksCount}</span> 项
                    </span>
                  )}
                  {overallStatus === 'completed' && (
                    <span className="text-emerald-400">
                      全部安装包校验通过并已触发浏览器保存 ({completedTasksCount}/{totalTasksCount})
                    </span>
                  )}
                  {overallStatus === 'cancelled' && (
                    <span className="text-amber-400">已取消安装包传输队列</span>
                  )}
                  {overallStatus === 'error' && (
                    <span className="text-rose-400">安装包下载中断，请点击右侧重试</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono text-xs font-bold text-[#f6e090] tabular-nums">
                总进度 {overallPercent}%
              </span>

              {overallStatus === 'running' ? (
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="h-8 px-3 text-xs font-semibold border border-rose-800 bg-[#251218] hover:bg-[#361822] text-rose-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span>取消下载</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startDownloadQueue(lastRequestedEditions)}
                    className="h-8 px-3 text-xs font-semibold border border-[#d4af37]/40 bg-[#1a1e2c] hover:bg-[#252b3d] text-[#f6e090] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>重新下载</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDismissPanel}
                    className="h-8 px-3 text-xs font-medium border border-[#2d3448] bg-[#121520] hover:bg-[#1a1f2e] text-slate-300 inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>收起面板</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Aggregate Compositor Progress Bar */}
          <div className="h-1.5 w-full bg-[#1b2030] overflow-hidden">
            <div
              className={`h-full w-full origin-left transition-transform duration-150 ${
                overallStatus === 'completed'
                  ? 'bg-emerald-500'
                  : overallStatus === 'error'
                  ? 'bg-rose-500'
                  : overallStatus === 'cancelled'
                  ? 'bg-amber-400'
                  : 'bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f6e090]'
              }`}
              style={{ transform: `scaleX(${Math.max(0, Math.min(1, overallPercent / 100))})` }}
            />
          </div>

          {/* Per-Package Real-Time Progress Rows */}
          <div className="divide-y divide-[#252a3b]">
            {tasks.map((task) => {
              const isRowActive =
                task.phase === 'preparing' ||
                task.phase === 'downloading' ||
                task.phase === 'verifying';

              return (
                <div key={task.edition} className="px-5 py-3.5 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-bold text-white whitespace-nowrap">
                        {task.label}
                      </span>
                      <span aria-hidden="true" className="text-[#a89972]">
                        ·
                      </span>
                      <span className="font-mono text-xs text-[#f6e090] truncate">
                        {task.chineseFilename}
                      </span>
                      <span aria-hidden="true" className="text-[#a89972] hidden md:inline">
                        ·
                      </span>
                      <span className="font-mono text-xs text-[#a89972] tabular-nums hidden md:inline whitespace-nowrap">
                        端口 {task.defaultPort}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums shrink-0">
                      <span
                        className={`font-sans font-medium ${
                          task.phase === 'completed'
                            ? 'text-emerald-400'
                            : task.phase === 'error'
                            ? 'text-rose-400'
                            : task.phase === 'cancelled'
                            ? 'text-amber-400'
                            : isRowActive
                            ? 'text-[#f6e090]'
                            : 'text-slate-400'
                        }`}
                      >
                        {task.errorMessage || phaseLabelText(task.phase)}
                      </span>
                      <span aria-hidden="true" className="text-slate-500">
                        ·
                      </span>
                      <span className="text-slate-200">
                        {formatBytes(task.loadedBytes)} /{' '}
                        {task.totalBytes > 0 ? formatBytes(task.totalBytes) : '计算中'}
                      </span>

                      {task.phase === 'downloading' && (
                        <>
                          <span aria-hidden="true" className="text-slate-500">
                            ·
                          </span>
                          <span className="text-[#f6e090]">
                            {formatSpeed(task.speedBytesPerSec)}
                          </span>
                        </>
                      )}

                      {task.phase === 'completed' && task.sha256Short && (
                        <>
                          <span aria-hidden="true" className="text-slate-500">
                            ·
                          </span>
                          <span className="text-[#a89972]">SHA256:{task.sha256Short}</span>
                        </>
                      )}

                      <span aria-hidden="true" className="text-slate-500">
                        ·
                      </span>
                      <span className="font-bold text-[#f6e090] w-9 text-right">
                        {task.percent}%
                      </span>

                      {task.phase === 'completed' && task.blobUrl && (
                        <a
                          href={task.blobUrl}
                          download={task.chineseFilename}
                          className="ml-1 px-2 py-0.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-sans font-bold text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <Download className="w-3 h-3 shrink-0" />
                          <span>保存</span>
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="h-1.5 w-full bg-[#191d2c] overflow-hidden">
                    <div
                      className={`h-full w-full origin-left transition-transform duration-150 ${
                        task.phase === 'completed'
                          ? 'bg-emerald-500'
                          : task.phase === 'error'
                          ? 'bg-rose-500'
                          : task.phase === 'cancelled'
                          ? 'bg-amber-400'
                          : 'bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f6e090]'
                      }`}
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, task.percent / 100))})`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Dual Standalone Installer Detail Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        {renderPackageCard(
          collectorPkg,
          '01. 采集与核验节点专用',
          Monitor,
          'bg-emerald-700 hover:bg-emerald-800'
        )}

        {renderPackageCard(
          masterPkg,
          '02. 管理员总控与员工分配专用',
          Server,
          'bg-slate-900 hover:bg-slate-800'
        )}
      </div>

      {/* Cloud PWA & Employee Mobile Web Access Strip */}
      <section className="border border-[#d4af37]/35 bg-[#0e111a] p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-xl">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-[#f6e090]">
            <Smartphone className="w-4 h-4 shrink-0 text-[#d4af37]" />
            <span>员工手机网页端与免配置云端桌面快捷安装</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            员工无需下载电脑安装程序，直接在手机浏览器访问{' '}
            <span className="font-mono text-[#f6e090]">{origin}/staff</span>{' '}
            即可登录查看分给自己的主播卡片并修改邀约状态、复制主播主页与邀约话术。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() =>
              copyToClipboard(
                `${origin}/staff`,
                'staff-url',
                '已复制员工手机网页端登录网址 (/staff)'
              )
            }
            className="h-9 px-3.5 text-xs font-semibold border border-[#d4af37]/40 bg-[#181c28] hover:bg-[#242a3d] text-[#f6e090] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {copiedKey === 'staff-url' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span>已复制员工端链接</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>复制员工手机端网址 (/staff)</span>
              </>
            )}
          </button>

          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={handlePWAInstall}
              className="h-9 px-3.5 text-xs font-bold bg-gradient-to-r from-[#b8860b] to-[#d4af37] hover:brightness-110 text-slate-950 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>一键生成当前云端桌面图标</span>
            </button>
          )}

          {!isInstalled && isIOS && (
            <button
              type="button"
              onClick={() => setShowIOSGuide(true)}
              className="h-9 px-3.5 text-xs font-bold bg-gradient-to-r from-[#b8860b] to-[#d4af37] hover:brightness-110 text-slate-950 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>iOS 添加到主屏幕指引</span>
            </button>
          )}
        </div>
      </section>

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-sm bg-[#0e111a] border border-[#d4af37]/40 p-5 shadow-2xl space-y-3 text-slate-100">
            <h3 className="text-sm font-bold text-[#f6e090]">在 iPhone / iPad 上添加到主屏幕</h3>
            <ol className="space-y-2 text-xs text-slate-300 leading-relaxed">
              <li>1. 使用 Safari 打开网页地址。</li>
              <li>2. 点击底部工具栏的「分享」图标。</li>
              <li>3. 选择「添加到主屏幕」即可生成独立图标。</li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full h-8 bg-gradient-to-r from-[#b8860b] to-[#d4af37] text-slate-950 text-xs font-bold cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
