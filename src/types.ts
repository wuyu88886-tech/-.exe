export type NavTabId = 'workbench' | 'streamers' | 'dispatch' | 'saas' | 'installer' | 'profile';
export type BrowserSlot = 'tt-live' | 'backstage';
export type BrowserConnectionMode =
  | 'cdp_external'
  | 'desktop_external'
  | 'bridge_only'
  | 'local_fallback';

export interface BrowserHealthStatus {
  connected: boolean;
  mode: BrowserConnectionMode;
  cdpUrl: string;
  binaryPath: string;
  launchStrategy: string;
  version: string;
  crashCount: number;
  lastError: string;
  uptimeSec: number;
  screencastEnabled: boolean;
  slots?: {
    'tt-live': { url: string; tabCount: number; screencastActive: boolean; isLoggedIn: boolean };
    backstage: { url: string; tabCount: number; screencastActive: boolean; isLoggedIn: boolean };
  };
}

export interface BridgeErrorLogEntry {
  id: string;
  timestampMs: number;
  timeText: string;
  category: string;
  message: string;
}

export interface ExternalBridgeStatus {
  connected: boolean;
  lastActivityAtMs: number;
  lastPageUrl: string;
  liveIngestedCount: number;
  backstageVerifiedCount: number;
  standardQualifiedCount: number;
  advancedQualifiedCount: number;
  bridgeProxyIp?: string;
  bridgeCountryCode?: string;
  bridgeLocationLabel?: string;
  parityMatched?: boolean;
  parityStatusText?: string;
  lastRejectReason?: string;
  queueFrozen?: boolean;
  freezeReason?: string;
  frozenAtMs?: number;
  errorLogs?: BridgeErrorLogEntry[];
}

export type AutomationLogLevel = 'info' | 'warn' | 'error' | 'success';

export interface BackstageAutomationLogEntry {
  id: string;
  timestampMs: number;
  timeText: string;
  level: AutomationLogLevel;
  stage: string;
  message: string;
}

export interface BackstageAutomationPipelineStatus {
  isRunning: boolean;
  isPaused: boolean;
  pauseReason: string;
  currentStep: number;
  isRecruitPageReady?: boolean;
  validationError?: string;
  currentUrl?: string;
  consecutiveFailures?: number;
  latestScreenshot?: string | null;
  preCheckPassed?: boolean;
  preCheckDetail?: string;
  systemProxyLabel?: string;
  systemProxyEnabled?: boolean;
  proxyReachable?: boolean;
  proxyStatusText?: string;
  disconnectCount?: number;
  loginRetryCount?: number;
  maxLoginRetries?: number;
  lastLoginRetryDetail?: string;
  loginStateLabel?: string;
}

export type VerifyStatusCode =
  | 'pending'
  | 'queuing'
  | 'invitable'
  | 'advanced_invitable'
  | 'other_guild'
  | 'region_mismatch'
  | 'unqualified'
  | 'failed';

export function isQualifiedVerifyStatus(status: VerifyStatusCode | string | undefined): boolean {
  return status === 'invitable' || status === 'advanced_invitable';
}

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

export interface BrowserStatusMeta {
  slot: BrowserSlot;
  url: string;
  title: string;
  isLoading: boolean;
  isLoggedIn: boolean;
  detectedRegion: string;
  cookieCount: number;
  tabs: BrowserTabInfo[];
  lastScrapedCount?: number;
  accountLabel?: string;
  inviteFeatureReady?: boolean;
}

export interface CollectorConfig {
  region: string;
  verifyRegion: string;
  lockPcLocation?: boolean;
  pcLocationLabel?: string;
  pcCountryCode?: string;
  pcProxyIp?: string;
  pcTimezone?: string;
  proxyVerifySource?: 'browser_direct' | 'unverified';
  proxyVerifiedAtMs?: number;
  proxyProbeProvider?: string;
  proxyMismatchBlocked?: boolean;
  proxyMismatchReason?: string;
  minCoins: number;
  maxCoins: number;
  minFollowers: number;
  tag: string;
  excludeShopping: boolean;
  autoVerify: boolean;
  verifyBatchSize?: number;
  verifyIntervalSec: number;
  proxyUrl: string;
  proxyMode?: 'system_only';
  builtInProxyDisabled?: boolean;
  systemProxyServer?: string;
  systemProxyStatus?: string;
  systemProxyEgressIp?: string;
  backstageUsername?: string;
  backstagePassword?: string;
  clearCacheOnTaskStart?: boolean;
  disconnectCount?: number;
  loginRetryCount?: number;
  hourlyVerifyLimit: number;
  dailyVerifyLimit: number;
  ttLoggedIn: boolean;
  ttAccountHandle: string;
  backstageLoggedIn: boolean;
  backstageAgencyName: string;
  installedVersion: string;
  latestVersion: string;
}

export interface CollectorStats {
  startedAtEpochMs: number;
  baseUptimeMinutes: number;
  scrapedTotal: number;
  qualifiedTotal: number;
  updatedTotal: number;
  createdTotal: number;
  verifiedTotal: number;
  availableTotal: number;
  advancedAvailableTotal?: number;
}

export interface SpeedPoint {
  id: string;
  timestampMs: number;
  label: string;
  scraped: number;
  qualified: number;
  created: number;
}

export interface VerifyPoint {
  id: string;
  timestampMs: number;
  label: string;
  fullTime: string;
  verifiedCount: number;
  availableCount: number;
}

export interface StreamerRecord {
  id: string;
  displayId: string;
  nickname: string;
  region: string;
  country: string;
  source: string;
  coins: number;
  todayDiamonds?: number;
  todayEarnings?: number;
  todayRevenue?: number;
  twoWeekCoins: number;
  followers: number;
  following: number;
  viewers: number;
  sessions30d: number | null;
  hours30d: number | null;
  streamType: string;
  tag: string;
  createdAtMs: number;
  updatedAtMs: number;
  verifiedAtMs: number | null;
  createdAt: string;
  updatedAt: string;
  verifiedAt: string;
  verifyStatus: VerifyStatusCode;
  verifyResult: string;
  statusNote: string;
  isQualifiedLocked: boolean;
  verifyRawJson: string;
}

export interface VerifyLogEntry {
  id: string;
  timestampMs: number;
  timeText: string;
  displayId: string;
  verifyStatus: VerifyStatusCode;
  verifyLabel: string;
  statusNote: string;
  xBogus: string;
  proxyUsed: string;
  durationMs: number;
  rawResponse: string;
}

export interface ExportFileRecord {
  id: string;
  filename: string;
  scope: 'all' | 'invitable';
  scopeLabel: string;
  rowCount: number;
  sizeBytes: number;
  createdAt: string;
  downloadUrl: string;
}

export interface WorkbenchSummaryPayload {
  isCollecting?: boolean;
  config: CollectorConfig;
  stats: CollectorStats;
  hourlyVerifyUsed: number;
  dailyVerifyUsed: number;
  verifyQueueLength: number;
  pendingVerifyCount: number;
  totalStreamersCount: number;
  invitableStreamersCount: number;
  standardInvitableCount: number;
  advancedInvitableCount: number;
  dispatchPoolCount: number;
  dispatchStandardCount: number;
  dispatchAdvancedCount: number;
  automationLogs: BackstageAutomationLogEntry[];
  automationPipelineStatus: BackstageAutomationPipelineStatus;
  browserHealth: BrowserHealthStatus;
  externalBridge: ExternalBridgeStatus;
  browsers: {
    'tt-live': BrowserStatusMeta;
    backstage: BrowserStatusMeta;
  };
}

export interface BootstrapPayload {
  config: CollectorConfig;
  stats: CollectorStats;
  hourlyVerifyUsed: number;
  dailyVerifyUsed: number;
  verifyQueueLength: number;
  speedHistory: SpeedPoint[];
  verifyHistory: VerifyPoint[];
  totalStreamersCount: number;
  invitableStreamersCount: number;
  advancedInvitableCount?: number;
  automationLogs?: BackstageAutomationLogEntry[];
  automationPipelineStatus?: BackstageAutomationPipelineStatus;
  browsers: {
    'tt-live': BrowserStatusMeta;
    backstage: BrowserStatusMeta;
  };
}

export interface StreamersQueryResponse {
  items: StreamerRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  facets: {
    regions: string[];
    countries: string[];
    sources: string[];
    streamTypes: string[];
    verifyStatuses: string[];
  };
}

export type InstallerEdition = 'collector' | 'master';

export interface InstallerPackageInfo {
  edition: InstallerEdition;
  format?: 'exe' | 'zip';
  packageName: string;
  subtitle: string;
  version: string;
  defaultPort: number;
  filename: string;
  chineseFilename: string;
  downloadUrl: string;
  precompiledFrontendReady: boolean;
  supportedPlatforms: string[];
  includedModules: string[];
}

export interface InstallerCatalogResponse {
  version: string;
  precompiledFrontendReady: boolean;
  packages: {
    collector: InstallerPackageInfo;
    master: InstallerPackageInfo;
  };
}
