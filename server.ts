import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import os from 'os';
import { WebSocketServer, WebSocket } from 'ws';
import { isQualifiedVerifyStatus } from './src/types.ts';
import type {
  BrowserSlot,
  CollectorConfig,
  CollectorStats,
  SpeedPoint,
  VerifyPoint,
  StreamerRecord,
  VerifyLogEntry,
  ExportFileRecord,
  VerifyStatusCode,
  InstallerEdition,
} from './src/types.ts';
import {
  RealBrowserEngine,
  buildDynamicGeoProfile,
  classifyBackstageEligibility,
  isValidTikTokHandle,
  statusToChineseLabel,
} from './server/browserEngine.ts';
import type {
  DiscoveredStreamerRaw,
  SingleHostVerifyResult,
} from './server/browserEngine.ts';
import { buildExternalBrowserBridgeScript } from './server/externalBrowserBridge.ts';
import { ensurePwaIcons } from './server/pwaIconGenerator.ts';
import {
  getInstallerCatalog,
  getInstallerTargetPayload,
  streamAllInOneBundleZip,
  streamInstallerPackage,
  syncInstallersToDisk,
} from './server/installerBuilder.ts';
import type { DispatchDatabaseService } from './server/dispatchDb.ts';
import type { SaasDatabaseService } from './server/saasDb.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_ROOT_DIR = process.env.GL_ROOT_DIR
  ? path.resolve(process.env.GL_ROOT_DIR)
  : __dirname;
const DATA_DIR = process.env.GL_DATA_DIR
  ? path.resolve(process.env.GL_DATA_DIR)
  : path.join(APP_ROOT_DIR, 'data');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const STORE_PATH = path.join(DATA_DIR, 'collector-store-v3.json');
const MAX_VERIFY_BATCH_SIZE = 30;
const DEFAULT_LIVE_SQUARE_URL = 'https://www.tikleap.com/';
const DEFAULT_COLLECT_REGION = 'https://www.tikleap.com';

interface PersistedStoreV3 {
  version: 3;
  config: CollectorConfig;
  stats: CollectorStats;
  speedHistory: SpeedPoint[];
  verifyHistory: VerifyPoint[];
  streamers: StreamerRecord[];
  verifyLogs: VerifyLogEntry[];
  exportFiles: ExportFileRecord[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatTableTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes()
  )}:${pad2(d.getSeconds())}`;
}

function formatFullDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatAxisLabel(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes()
  )}`;
}

function formatFullTooltipTime(ms: number): string {
  const d = new Date(ms);
  const hours24 = d.getHours();
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${hours12}:${pad2(
    d.getMinutes()
  )}:${pad2(d.getSeconds())} ${period}`;
}

function buildInitialStoreV3(): PersistedStoreV3 {
  const hostTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return {
    version: 3,
    config: {
      region: DEFAULT_COLLECT_REGION,
      verifyRegion: '',
      lockPcLocation: true,
      pcLocationLabel: '待浏览器直连探测电脑代理出口',
      pcCountryCode: '',
      pcProxyIp: '',
      pcTimezone: hostTimezone,
      proxyVerifySource: 'unverified',
      proxyVerifiedAtMs: 0,
      proxyProbeProvider: '',
      proxyMismatchBlocked: false,
      proxyMismatchReason: '',
      minCoins: 0,
      maxCoins: 1000000,
      minFollowers: 0,
      tag: '',
      excludeShopping: true,
      autoVerify: true,
      verifyBatchSize: MAX_VERIFY_BATCH_SIZE,
      verifyIntervalSec: 5,
      proxyUrl: '',
      proxyMode: 'system_only',
      builtInProxyDisabled: true,
      systemProxyServer: '',
      systemProxyStatus: '以电脑浏览器直连出口为准',
      systemProxyEgressIp: '',
      backstageUsername: '',
      backstagePassword: '',
      clearCacheOnTaskStart: false,
      disconnectCount: 0,
      loginRetryCount: 0,
      hourlyVerifyLimit: 1800,
      dailyVerifyLimit: 15000,
      ttLoggedIn: false,
      ttAccountHandle: '',
      backstageLoggedIn: false,
      backstageAgencyName: '',
      installedVersion: '61011.5.0',
      latestVersion: '61011.5.0',
    },
    stats: {
      startedAtEpochMs: Date.now(),
      baseUptimeMinutes: 0,
      scrapedTotal: 0,
      qualifiedTotal: 0,
      updatedTotal: 0,
      createdTotal: 0,
      verifiedTotal: 0,
      availableTotal: 0,
      advancedAvailableTotal: 0,
    },
    speedHistory: [],
    verifyHistory: [],
    streamers: [],
    verifyLogs: [],
    exportFiles: [],
  };
}

function loadStore(): PersistedStoreV3 {
  const candidates = [STORE_PATH, `${STORE_PATH}.bak`];
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(EXPORTS_DIR)) {
      fs.mkdirSync(EXPORTS_DIR, { recursive: true });
    }
    for (const candidatePath of candidates) {
      if (!fs.existsSync(candidatePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf-8')) as PersistedStoreV3;
        if (parsed && parsed.version === 3) {
          // 严格以电脑浏览器实测代理出口位置为准，禁止内置IP代理或云端宿主机IP冒充
          parsed.config.lockPcLocation = true;
          parsed.config.proxyUrl = '';
          parsed.config.proxyMode = 'system_only';
          parsed.config.builtInProxyDisabled = true;
          // 每次登录信息与缓存会话全部保留，禁止启动任务时自动清缓存
          parsed.config.clearCacheOnTaskStart = false;
          if (!parsed.config.region || !/^https?:\/\/(www\.)?tikleap\.com/i.test(parsed.config.region)) {
            parsed.config.region = DEFAULT_COLLECT_REGION;
          }
          if (parsed.config.proxyVerifySource !== 'browser_direct') {
            parsed.config.verifyRegion = '';
            parsed.config.pcCountryCode = '';
            parsed.config.pcProxyIp = '';
            parsed.config.proxyVerifySource = 'unverified';
            parsed.config.proxyVerifiedAtMs = 0;
            parsed.config.pcLocationLabel = '待浏览器直连探测电脑代理出口';
          }
          parsed.config.proxyMismatchBlocked = false;
          parsed.config.proxyMismatchReason = '';

          // Migrate old single-item rate limits so batch-30 Invitation Check never stalls at 25
          if (!parsed.config.hourlyVerifyLimit || parsed.config.hourlyVerifyLimit <= 60) {
            parsed.config.hourlyVerifyLimit = 1800;
          }
          if (!parsed.config.dailyVerifyLimit || parsed.config.dailyVerifyLimit <= 500) {
            parsed.config.dailyVerifyLimit = 15000;
          }
          if (parsed.config.lockPcLocation === undefined) {
            parsed.config.lockPcLocation = true;
          }
          parsed.config.verifyBatchSize = MAX_VERIFY_BATCH_SIZE;
          if (!parsed.config.verifyIntervalSec) {
            parsed.config.verifyIntervalSec = 5;
          }
          parsed.config.installedVersion = '61011.5.0';
          parsed.config.latestVersion = '61011.5.0';
          const sessionsDir = path.join(DATA_DIR, 'sessions');
          parsed.config.ttLoggedIn =
            Boolean(parsed.config.ttLoggedIn) &&
            fs.existsSync(path.join(sessionsDir, 'session-tt-live.json'));
          parsed.config.backstageLoggedIn =
            Boolean(parsed.config.backstageLoggedIn) &&
            fs.existsSync(path.join(sessionsDir, 'session-backstage.json'));
          if (parsed.stats.advancedAvailableTotal === undefined) {
            parsed.stats.advancedAvailableTotal = parsed.streamers.filter(
              (s) => s.verifyStatus === 'advanced_invitable'
            ).length;
          }
          return parsed;
        }
      } catch (readErr) {
        console.warn(`Store read failed for ${candidatePath}, trying fallback:`, readErr);
      }
    }
  } catch (err) {
    console.error('Failed to read store v3, initializing fresh store:', err);
  }
  const initial = buildInitialStoreV3();
  saveStoreNow(initial);
  return initial;
}

let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null;
function writeStoreAtomic(store: PersistedStoreV3): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const payload = JSON.stringify(store, null, 2);
  const tmpPath = `${STORE_PATH}.tmp`;
  const bakPath = `${STORE_PATH}.bak`;
  fs.writeFileSync(tmpPath, payload, 'utf-8');
  if (fs.existsSync(STORE_PATH)) {
    try {
      fs.copyFileSync(STORE_PATH, bakPath);
    } catch {
      // ignore backup copy error
    }
  }
  fs.renameSync(tmpPath, STORE_PATH);
}

function saveStoreNow(store: PersistedStoreV3): void {
  if (pendingSaveTimer) {
    clearTimeout(pendingSaveTimer);
    pendingSaveTimer = null;
  }
  try {
    writeStoreAtomic(store);
  } catch (err) {
    console.error('Failed to persist store immediately:', err);
  }
}

function saveStore(store: PersistedStoreV3): void {
  if (pendingSaveTimer) clearTimeout(pendingSaveTimer);
  pendingSaveTimer = setTimeout(() => {
    pendingSaveTimer = null;
    try {
      writeStoreAtomic(store);
    } catch (err) {
      console.error('Failed to persist store:', err);
    }
  }, 300);
}

function computeQuotaUsage(verifyLogs: VerifyLogEntry[]) {
  const now = Date.now();
  const oneHourAgo = now - 3600 * 1000;
  const oneDayAgo = now - 24 * 3600 * 1000;
  let hourlyVerifyUsed = 0;
  let dailyVerifyUsed = 0;

  for (const log of verifyLogs) {
    if (log.verifyStatus === 'failed') continue;
    if (log.timestampMs >= oneHourAgo) hourlyVerifyUsed += 1;
    if (log.timestampMs >= oneDayAgo) dailyVerifyUsed += 1;
  }

  return { hourlyVerifyUsed, dailyVerifyUsed };
}

function formatVerifyStatusExportCell(status: VerifyStatusCode): string {
  switch (status) {
    case 'invitable':
      return 'invitable (可邀请)';
    case 'advanced_invitable':
      return 'advanced_invitable (进阶邀请)';
    case 'other_guild':
      return 'other_guild (其他公会)';
    case 'region_mismatch':
      return 'region_mismatch (大区不匹配)';
    case 'unqualified':
      return 'unqualified (资质不符合)';
    case 'queuing':
      return 'queuing (排队核验中)';
    case 'failed':
      return 'failed (核验失败)';
    case 'pending':
    default:
      return 'pending (待核验)';
  }
}

async function startServer() {
  const APP_EDITION: InstallerEdition =
    process.env.APP_EDITION === 'collector' ? 'collector' : 'master';

  const masterSyncBaseUrl = (
    process.env.MASTER_SYNC_URL ||
    (APP_EDITION === 'collector' ? 'http://127.0.0.1:3000' : '')
  )
    .trim()
    .replace(/\/$/, '');

  if (process.env.GL_DESKTOP_PACKAGED !== '1') {
    ensurePwaIcons(path.join(APP_ROOT_DIR, 'public'));
  }
  const store = loadStore();

  let dispatchDb: DispatchDatabaseService | null = null;
  let dispatchRoutesMod: typeof import('./server/dispatchRoutes.ts') | null = null;
  let saasDb: SaasDatabaseService | null = null;
  let saasRoutesMod: typeof import('./server/saasRoutes.ts') | null = null;

  if (APP_EDITION === 'master') {
    const dbMod = await import('./server/dispatchDb.ts');
    dispatchRoutesMod = await import('./server/dispatchRoutes.ts');
    dispatchDb = new dbMod.DispatchDatabaseService(DATA_DIR);
    dispatchDb.syncBatchFromCollectorStore(store.streamers);

    const saasDbMod = await import('./server/saasDb.ts');
    saasRoutesMod = await import('./server/saasRoutes.ts');
    saasDb = new saasDbMod.SaasDatabaseService(DATA_DIR, APP_ROOT_DIR);
    saasDb.runExpiryAndReminderSweep();
  }

  // Independent Batch-30 Invitation Check queue (up to 30 streamer usernames per batch)
  const verifyQueue: string[] = [];
  const queuedSet = new Set<string>();
  let verifyWorkerActive = false;

  // Minute accumulator for speed chart
  let currentMinuteBucket = Math.floor(Date.now() / 60000);
  let bucketScraped = 0;
  let bucketQualified = 0;
  let bucketCreated = 0;

  const flushMinuteSpeedBucket = () => {
    const now = Date.now();
    const minBucket = Math.floor(now / 60000);
    if (minBucket !== currentMinuteBucket) {
      currentMinuteBucket = minBucket;
      bucketScraped = 0;
      bucketQualified = 0;
      bucketCreated = 0;
    }
    if (bucketScraped === 0 && bucketQualified === 0 && bucketCreated === 0) return;

    const label = formatAxisLabel(now);
    const last = store.speedHistory[store.speedHistory.length - 1];
    if (last && Math.floor(last.timestampMs / 60000) === minBucket) {
      last.scraped = bucketScraped;
      last.qualified = bucketQualified;
      last.created = bucketCreated;
      last.timestampMs = now;
    } else {
      store.speedHistory.push({
        id: `sp-${now}`,
        timestampMs: now,
        label,
        scraped: bucketScraped,
        qualified: bucketQualified,
        created: bucketCreated,
      });
      if (store.speedHistory.length > 240) store.speedHistory.shift();
    }
  };

  const pushQualifiedStreamerToDispatch = (target: StreamerRecord) => {
    if (dispatchDb) {
      dispatchDb.ingestQualifiedStreamer(target);
    } else if (masterSyncBaseUrl) {
      fetch(`${masterSyncBaseUrl}/api/collector-bridge/push-qualified`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ streamer: target }),
      }).catch(() => {});
    }
  };

  const recordSingleVerifyOutcome = (outcome: SingleHostVerifyResult) => {
    const now = Date.now();
    const handleLower = outcome.displayId.toLowerCase();
    let target = store.streamers.find((s) => s.displayId.toLowerCase() === handleLower);

    if (!target) {
      target = {
        id: `st-v-${now}-${Math.random().toString(36).slice(2, 6)}`,
        displayId: outcome.displayId,
        nickname: outcome.nickname || outcome.displayId,
        region: outcome.region || store.config.verifyRegion || store.config.region || 'AUTO',
        country: (
          outcome.region ||
          store.config.pcCountryCode ||
          store.config.verifyRegion ||
          store.config.region ||
          ''
        )
          .replace(/\+$/, '')
          .trim(),
        source: '公会邀请查询',
        coins: 0,
        todayDiamonds: 0,
        todayEarnings: 0,
        todayRevenue: 0,
        twoWeekCoins: 0,
        followers: 0,
        following: 0,
        viewers: 0,
        sessions30d: outcome.sessions30d ?? null,
        hours30d: outcome.hours30d ?? null,
        streamType: '',
        tag: '',
        createdAtMs: now,
        updatedAtMs: now,
        verifiedAtMs: now,
        createdAt: formatTableTime(now),
        updatedAt: formatTableTime(now),
        verifiedAt: formatTableTime(now),
        verifyStatus: outcome.verifyStatus,
        verifyResult: `${outcome.verifyStatus} · ${outcome.verifyLabel}`,
        statusNote: outcome.statusNote,
        isQualifiedLocked: false,
        verifyRawJson: outcome.rawResponse,
      };
      store.streamers.unshift(target);
      store.stats.createdTotal += 1;
    } else {
      target.verifyStatus = outcome.verifyStatus;
      target.verifyResult = `${outcome.verifyStatus} · ${outcome.verifyLabel}`;
      target.statusNote = outcome.statusNote;
      target.verifyRawJson = outcome.rawResponse;
      if (outcome.nickname && outcome.nickname !== outcome.displayId) {
        target.nickname = outcome.nickname;
      }
      if (outcome.sessions30d !== undefined && outcome.sessions30d !== null) {
        target.sessions30d = outcome.sessions30d;
      }
      if (outcome.hours30d !== undefined && outcome.hours30d !== null) {
        target.hours30d = outcome.hours30d;
      }
      if (outcome.region && (!target.region || target.region === 'AUTO')) {
        target.region = outcome.region;
      }
      if (!target.country && (outcome.region || store.config.pcCountryCode)) {
        const derivedCountry = (outcome.region || store.config.pcCountryCode || '').replace(/\+$/, '').trim();
        if (derivedCountry && derivedCountry !== 'AUTO') {
          target.country = derivedCountry;
        }
      }
      target.verifiedAtMs = now;
      target.verifiedAt = formatTableTime(now);
      target.updatedAtMs = now;
      target.updatedAt = formatTableTime(now);
    }

    const qualified = isQualifiedVerifyStatus(outcome.verifyStatus);

    // Core Qualification Gate: Lock BOTH `可邀请` (invitable) AND `进阶邀请` (advanced_invitable)!
    if (qualified && !target.isQualifiedLocked) {
      target.isQualifiedLocked = true;
      store.stats.qualifiedTotal += 1;
      store.stats.availableTotal += 1;
      if (outcome.verifyStatus === 'advanced_invitable') {
        store.stats.advancedAvailableTotal = (store.stats.advancedAvailableTotal || 0) + 1;
      }
      bucketQualified += 1;
      flushMinuteSpeedBucket();
    } else if (!qualified && target.isQualifiedLocked) {
      target.isQualifiedLocked = false;
    }

    // Automatically push BOTH 可邀请 & 进阶邀请 streamers into the Dispatch Client public pool!
    if (qualified) {
      pushQualifiedStreamerToDispatch(target);
    }

    store.stats.verifiedTotal += 1;

    const lastPt = store.verifyHistory[store.verifyHistory.length - 1];
    if (lastPt && now - lastPt.timestampMs < 2 * 60 * 1000) {
      lastPt.verifiedCount += 1;
      if (qualified) {
        lastPt.availableCount += 1;
      }
    } else {
      store.verifyHistory.push({
        id: `vp-${now}`,
        timestampMs: now,
        label: formatAxisLabel(now),
        fullTime: formatFullTooltipTime(now),
        verifiedCount: 1,
        availableCount: qualified ? 1 : 0,
      });
      if (store.verifyHistory.length > 240) {
        store.verifyHistory.shift();
      }
    }

    const logEntry: VerifyLogEntry = {
      id: `vlog-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: now,
      timeText: formatFullDateTime(now),
      displayId: target.displayId,
      verifyStatus: outcome.verifyStatus,
      verifyLabel: outcome.verifyLabel,
      statusNote: outcome.statusNote,
      xBogus: outcome.xBogus,
      proxyUsed: outcome.proxyUsed,
      durationMs: outcome.durationMs,
      rawResponse: outcome.rawResponse,
    };
    store.verifyLogs.unshift(logEntry);
    if (store.verifyLogs.length > 600) {
      store.verifyLogs.length = 600;
    }

    saveStore(store);
  };

  let browserEngineRef: RealBrowserEngine | null = null;
  let browserWarmStarted = false;

  const enqueueStreamersForVerify = (streamerIds: string[], forceReverify = false) => {
    let added = 0;
    for (const id of streamerIds) {
      if (queuedSet.has(id)) {
        if (!forceReverify) continue;
        const existIdx = verifyQueue.indexOf(id);
        if (existIdx !== -1) verifyQueue.splice(existIdx, 1);
        queuedSet.delete(id);
      }
      const rec = store.streamers.find((s) => s.id === id);
      if (!rec) continue;
      queuedSet.add(id);
      verifyQueue.push(id);
      rec.verifyStatus = 'queuing';
      rec.verifyResult = 'queuing · 排队核验中';
      rec.statusNote = '已加入公会后台批量邀请查询队列（单批最多 30 个用户名）';
      added += 1;
    }
    if (added > 0) {
      saveStore(store);
      void pumpVerifyQueue();
    }
    return added;
  };

  // Batch-30 Backstage Invitation Check worker loop (up to 30 streamer usernames per query!)
  const pumpVerifyQueue = async () => {
    if (verifyWorkerActive) return;
    verifyWorkerActive = true;

    try {
      while (verifyQueue.length > 0) {
        if (!browserEngineRef) break;

        const batchLimit = Math.min(
          MAX_VERIFY_BATCH_SIZE,
          Math.max(1, Number(store.config.verifyBatchSize) || MAX_VERIFY_BATCH_SIZE)
        );
        const batchIds = verifyQueue.splice(0, batchLimit);
        for (const id of batchIds) queuedSet.delete(id);

        const batchRecords = batchIds
          .map((id) => store.streamers.find((s) => s.id === id))
          .filter((s): s is StreamerRecord => Boolean(s));

        if (batchRecords.length === 0) continue;

        const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
        if (
          hourlyVerifyUsed >= store.config.hourlyVerifyLimit ||
          dailyVerifyUsed >= store.config.dailyVerifyLimit
        ) {
          for (const rec of batchRecords) {
            rec.verifyStatus = 'pending';
            rec.verifyResult = 'pending · 待核验';
            rec.statusNote = '已触达小时/单日查验上限，可在配置页调高上限后继续';
          }
          while (verifyQueue.length > 0) {
            const remId = verifyQueue.shift()!;
            queuedSet.delete(remId);
            const r = store.streamers.find((x) => x.id === remId);
            if (r && r.verifyStatus === 'queuing') {
              r.verifyStatus = 'pending';
              r.verifyResult = 'pending · 待核验';
              r.statusNote = '因查验配额上限暂时移出队列';
            }
          }
          saveStore(store);
          break;
        }

        try {
          const handlesToQuery = batchRecords.map((r) => r.displayId);
          const outcomes = await browserEngineRef.verifyBatchHostsOnBackstage(handlesToQuery);
          for (const outcome of outcomes) {
            recordSingleVerifyOutcome(outcome);
          }
        } catch (err) {
          for (const rec of batchRecords) {
            recordSingleVerifyOutcome({
              displayId: rec.displayId,
              verifyStatus: 'failed',
              verifyLabel: '核验失败',
              statusNote: err instanceof Error ? err.message : '批量邀请查询调用异常',
              xBogus: '',
              proxyUsed: browserEngineRef.getSystemProxyLogLabel(),
              durationMs: 0,
              rawResponse: JSON.stringify({ error: String(err) }),
            });
          }
        }

        // Auto-replenish next batch of 30 if pipeline is running and queue is empty
        if (
          verifyQueue.length === 0 &&
          browserEngineRef &&
          browserEngineRef.getPipelineStatus().isRunning &&
          !browserEngineRef.getPipelineStatus().isPaused
        ) {
          const unverified = store.streamers.filter(
            (s) =>
              (s.verifyStatus === 'pending' || s.verifyStatus === 'failed') &&
              !s.isQualifiedLocked &&
              !queuedSet.has(s.id)
          );
          if (unverified.length > 0) {
            const nextBatch = unverified.slice(0, MAX_VERIFY_BATCH_SIZE).map((s) => s.id);
            enqueueStreamersForVerify(nextBatch);
            browserEngineRef.appendAutomationLog(
              'info',
              '载入下一批ID',
              `当前批次核验完成，已自动从队列载入下一批 ${nextBatch.length} 位待核验主播，从头循环执行...`
            );
          } else {
            // 多轮筛选模式：初筛队列完毕后，可自动对未达标主播（资质不符合/其他公会等）进行二次筛选
            const reverifiable = store.streamers.filter(
              (s) =>
                !s.isQualifiedLocked &&
                s.verifyStatus !== 'invitable' &&
                s.verifyStatus !== 'advanced_invitable' &&
                !queuedSet.has(s.id) &&
                Date.now() - (s.verifiedAtMs || 0) > 45000
            );
            if (reverifiable.length > 0) {
              const nextBatch = reverifiable.slice(0, MAX_VERIFY_BATCH_SIZE).map((s) => s.id);
              enqueueStreamersForVerify(nextBatch, true);
              browserEngineRef.appendAutomationLog(
                'info',
                '多轮循环筛选',
                `初筛队列已清空，自动开启多轮复筛机制：载入 ${nextBatch.length} 位未合格/可复测主播进行二次校验...`
              );
            } else {
              browserEngineRef.appendAutomationLog(
                'info',
                '队列就绪',
                '待核验队列中所有主播已全部处理完毕，自动化流水线保持待命，等待新抓取数据写入...'
              );
            }
          }
        }

        if (verifyQueue.length > 0) {
          const baseDelayMs = Math.max(2000, Number(store.config.verifyIntervalSec || 5) * 1000);
          const jitterMs = Math.floor(200 + Math.random() * 400);
          await new Promise((r) => setTimeout(r, baseDelayMs + jitterMs));
        }
      }
    } finally {
      verifyWorkerActive = false;
    }
  };

  const ingestRealStreamers = (
    rawItems: DiscoveredStreamerRaw[],
    opts?: { skipFilters?: boolean }
  ) => {
    if (rawItems.length === 0) return { scraped: 0, created: 0, updated: 0 };

    const now = Date.now();
    let scraped = 0;
    let created = 0;
    let updated = 0;
    const newlyInsertedIds: string[] = [];

    for (const raw of rawItems) {
      const handle = (raw.displayId || '').trim().replace(/^@/, '');
      if (!handle) continue;

      scraped += 1;
      const todayDiamonds = Math.max(0, Number(raw.todayDiamonds ?? raw.coins ?? 0) || 0);
      const todayEarnings = Math.max(0, Number(raw.todayEarnings || 0) || 0);
      const todayRevenue = Math.max(0, Number(raw.todayRevenue || 0) || 0);
      const coins = Math.max(0, Number(raw.coins || 0) || 0, todayDiamonds);
      const followers = Number(raw.followers || 0);
      const following = Number(raw.following || 0);
      const viewers = Number(raw.viewers || 0);
      const streamType = (raw.streamType || '').trim();

      if (!opts?.skipFilters) {
        if (coins < store.config.minCoins || coins > store.config.maxCoins) continue;
        if (followers > 0 && followers < store.config.minFollowers) continue;
        if (
          store.config.tag &&
          streamType &&
          !streamType.toLowerCase().includes(store.config.tag.toLowerCase())
        ) {
          continue;
        }
        if (
          store.config.excludeShopping &&
          /shop|store|mall|带货|购物|小店/i.test(streamType)
        ) {
          continue;
        }
      }

      const existing = store.streamers.find(
        (s) => s.displayId.toLowerCase() === handle.toLowerCase()
      );

      if (existing) {
        if (raw.nickname && raw.nickname !== handle) existing.nickname = raw.nickname;
        if (coins > existing.coins) existing.coins = coins;
        if (todayDiamonds > (existing.todayDiamonds || 0)) existing.todayDiamonds = todayDiamonds;
        if (todayEarnings > (existing.todayEarnings || 0)) existing.todayEarnings = todayEarnings;
        if (todayRevenue > (existing.todayRevenue || 0)) existing.todayRevenue = todayRevenue;
        if (coins > existing.twoWeekCoins) existing.twoWeekCoins = coins;
        if (followers > 0) existing.followers = Math.max(existing.followers, followers);
        if (following > 0) existing.following = following;
        existing.viewers = viewers;
        if (raw.country) existing.country = raw.country;
        if (streamType && !existing.streamType) existing.streamType = streamType;
        existing.updatedAtMs = now;
        existing.updatedAt = formatTableTime(now);
        if (dispatchDb && (existing.isQualifiedLocked || isQualifiedVerifyStatus(existing.verifyStatus))) {
          dispatchDb.updateLiveMetricsByHandle(existing.displayId, existing.coins, existing.followers, {
            todayDiamonds: existing.todayDiamonds ?? existing.coins,
            todayEarnings: existing.todayEarnings ?? 0,
            todayRevenue: existing.todayRevenue ?? 0,
          });
        }
        updated += 1;
      } else {
        const rec: StreamerRecord = {
          id: `st-${now}-${Math.random().toString(36).slice(2, 7)}`,
          displayId: handle,
          nickname: raw.nickname || handle,
          region: raw.region || store.config.region || DEFAULT_COLLECT_REGION,
          country: raw.country || (store.config.pcCountryCode || '').replace('+', ''),
          source: raw.source || 'TikLeap 采集页',
          coins,
          todayDiamonds,
          todayEarnings,
          todayRevenue,
          twoWeekCoins: Math.max(coins, raw.twoWeekCoins || coins),
          followers,
          following,
          viewers,
          sessions30d: null,
          hours30d: null,
          streamType,
          tag: store.config.tag || '',
          createdAtMs: now,
          updatedAtMs: now,
          verifiedAtMs: null,
          createdAt: formatTableTime(now),
          updatedAt: formatTableTime(now),
          verifiedAt: '',
          verifyStatus: 'pending',
          verifyResult: `pending · ${statusToChineseLabel('pending')}`,
          statusNote: '直播广场采集入库，等待凑批（每次最多30个用户名）进入公会后台邀请功能查询',
          isQualifiedLocked: false,
          verifyRawJson: '',
        };
        store.streamers.unshift(rec);
        created += 1;
        newlyInsertedIds.push(rec.id);
      }
    }

    if (store.streamers.length > 5000) {
      store.streamers.length = 5000;
    }

    store.stats.scrapedTotal += scraped;
    store.stats.createdTotal += created;
    store.stats.updatedTotal += updated;

    bucketScraped += scraped;
    bucketCreated += created;
    flushMinuteSpeedBucket();
    saveStore(store);

    // If >= 30 pending streamers have accumulated while autoVerify & Backstage login are active, dispatch a batch of 30 immediately!
    if (store.config.autoVerify && store.config.backstageLoggedIn && newlyInsertedIds.length > 0) {
      const pendingList = store.streamers.filter((s) => s.verifyStatus === 'pending');
      if (pendingList.length >= MAX_VERIFY_BATCH_SIZE) {
        enqueueStreamersForVerify(
          pendingList.slice(0, MAX_VERIFY_BATCH_SIZE).map((s) => s.id)
        );
      }
    }

    return { scraped, created, updated };
  };

  const browserEngine = new RealBrowserEngine({
    dataDir: path.join(DATA_DIR, 'sessions'),
    initialRegion: store.config.region,
    onStreamersDiscovered: (items) => {
      ingestRealStreamers(items);
    },
    onBackstagePassiveVerified: (items) => {
      for (const item of items) {
        recordSingleVerifyOutcome(item);
      }
    },
    onMetaUpdated: (meta) => {
      if (meta.slot === 'tt-live') {
        store.config.ttLoggedIn = meta.isLoggedIn;
        if (meta.accountLabel) {
          store.config.ttAccountHandle = meta.accountLabel;
        }
        if (meta.detectedRegion && meta.detectedRegion.length >= 2 && !/^https?:\/\//i.test(store.config.region)) {
          store.config.region = meta.detectedRegion;
        }
      } else if (meta.slot === 'backstage') {
        store.config.backstageLoggedIn = meta.isLoggedIn;
        if (meta.accountLabel) {
          store.config.backstageAgencyName = meta.accountLabel;
        }
        if (meta.detectedRegion && meta.detectedRegion.length >= 2) {
          store.config.verifyRegion = meta.detectedRegion;
        }
      }
    },
  });
  browserEngineRef = browserEngine;
  browserEngine.setBackstageLoginConfig({
    username: store.config.backstageUsername || '',
    password: store.config.backstagePassword || '',
    clearCacheOnTaskStart: Boolean(store.config.clearCacheOnTaskStart),
  });

  // Lean startup: read local OS proxy label only; NEVER overwrite PC location with cloud container IP
  setTimeout(async () => {
    try {
      const sysRes = await browserEngine.refreshSystemProxyStatus({ probeConnectivity: false });
      store.config.systemProxyServer = sysRes.systemProxy.displayLabel;
      store.config.systemProxyStatus = '等待浏览器直连实测电脑代理出口';
      if (store.config.proxyVerifySource === 'browser_direct' && store.config.pcCountryCode) {
        const syncedProfile = buildDynamicGeoProfile(store.config.pcCountryCode, {
          city: store.config.pcLocationLabel?.split('(')[0]?.trim() || '',
          timezoneId: store.config.pcTimezone || undefined,
        });
        browserEngine.setVerifiedClientLocation({
          ...syncedProfile,
          source: 'proxy_geo',
        });
      }
      saveStore(store);
    } catch {
      // ignore boot probe failure
    }
  }, 600);

  let isCollectingActive = false;

  const externalBridgeState = {
    lastActivityAtMs: 0,
    lastPageUrl: '',
    liveIngestedCount: 0,
    backstageVerifiedCount: 0,
    standardQualifiedCount: 0,
    advancedQualifiedCount: 0,
    bridgeProxyIp: '',
    bridgeCountryCode: '',
    bridgeLocationLabel: '',
    parityMatched: false,
    parityStatusText: '等待本地 Chrome 同步脚本接入',
    lastRejectReason: '',
    queueFrozen: false,
    freezeReason: '',
    frozenAtMs: 0,
    errorLogs: [] as Array<{
      id: string;
      timestampMs: number;
      timeText: string;
      category: string;
      message: string;
    }>,
  };

  function freezeBridgeQueue(category: string, message: string) {
    const now = Date.now();
    const cleanMsg = String(message || '检测到异常情况，已冻结采集与查验队列').trim();
    const cleanCat = String(category || 'risk_alert').trim();
    isCollectingActive = false;
    externalBridgeState.queueFrozen = true;
    externalBridgeState.freezeReason = cleanMsg;
    externalBridgeState.frozenAtMs = now;
    externalBridgeState.lastRejectReason = cleanMsg;
    externalBridgeState.errorLogs.unshift({
      id: `berr-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: now,
      timeText: formatFullDateTime(now),
      category: cleanCat,
      message: cleanMsg,
    });
    if (externalBridgeState.errorLogs.length > 50) {
      externalBridgeState.errorLogs.length = 50;
    }
    browserEngine.pauseAutomationPipeline(cleanMsg);
    browserEngine.appendAutomationLog('error', cleanCat, cleanMsg);
    console.error(`[金狮风控告警][${cleanCat}] ${cleanMsg}`);
  }

  function unfreezeBridgeQueue() {
    externalBridgeState.queueFrozen = false;
    externalBridgeState.freezeReason = '';
    externalBridgeState.frozenAtMs = 0;
    externalBridgeState.lastRejectReason = '';
  }

  function evaluateExternalBridgeParity(params?: {
    proxyCountry?: string;
    proxyIp?: string;
    proxyCity?: string;
    tiktokRegionHint?: string;
  }): {
    ok: boolean;
    parityMatched: boolean;
    statusText: string;
    reason: string;
  } {
    const incomingCountry = String(params?.proxyCountry || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    const incomingIp = String(params?.proxyIp || '').trim();
    const incomingCity = String(params?.proxyCity || '').trim();
    const regionHint = String(params?.tiktokRegionHint || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);

    if (incomingIp) externalBridgeState.bridgeProxyIp = incomingIp;
    if (incomingCountry && /^[A-Z]{2}$/.test(incomingCountry)) {
      externalBridgeState.bridgeCountryCode = incomingCountry;
      externalBridgeState.bridgeLocationLabel = incomingCity
        ? `${incomingCity} (${incomingCountry})`
        : incomingCountry;
    } else if (!externalBridgeState.bridgeCountryCode && /^[A-Z]{2}$/.test(regionHint)) {
      externalBridgeState.bridgeCountryCode = regionHint;
      externalBridgeState.bridgeLocationLabel = `${regionHint} (TikTok页面地区)`;
    }

    if (store.config.proxyVerifySource !== 'browser_direct' || !store.config.pcCountryCode) {
      const reason = '控制台尚未完成电脑浏览器代理定位校准，请先在采集台点击【校准电脑代理定位】';
      store.config.proxyMismatchBlocked = false;
      store.config.proxyMismatchReason = reason;
      externalBridgeState.parityMatched = false;
      externalBridgeState.parityStatusText = '待控制台校准电脑代理定位';
      externalBridgeState.lastRejectReason = reason;
      return { ok: false, parityMatched: false, statusText: externalBridgeState.parityStatusText, reason };
    }

    const lockedCountry = store.config.pcCountryCode.trim().toUpperCase();
    const effectiveBridgeCountry = externalBridgeState.bridgeCountryCode || regionHint;

    if (!effectiveBridgeCountry) {
      const reason = '外置 Chrome 未能读取代理出口地区，已拦截同步，请在 Chrome 悬浮条点击【校准代理】';
      store.config.proxyMismatchBlocked = true;
      store.config.proxyMismatchReason = reason;
      externalBridgeState.parityMatched = false;
      externalBridgeState.parityStatusText = '外置 Chrome 出口未知';
      externalBridgeState.lastRejectReason = reason;
      return { ok: false, parityMatched: false, statusText: externalBridgeState.parityStatusText, reason };
    }

    if (effectiveBridgeCountry !== lockedCountry) {
      const reason = `代理地区不一致：控制台锁定电脑代理为 ${lockedCountry}${
        store.config.pcProxyIp ? ` (${store.config.pcProxyIp})` : ''
      }，但外置 Chrome 实测出口为 ${effectiveBridgeCountry}${
        externalBridgeState.bridgeProxyIp ? ` (${externalBridgeState.bridgeProxyIp})` : ''
      }，已强制拦截入库`;
      store.config.proxyMismatchBlocked = true;
      store.config.proxyMismatchReason = reason;
      externalBridgeState.parityMatched = false;
      externalBridgeState.parityStatusText = `跨区冲突 (${lockedCountry} ≠ ${effectiveBridgeCountry})`;
      externalBridgeState.lastRejectReason = reason;
      return { ok: false, parityMatched: false, statusText: externalBridgeState.parityStatusText, reason };
    }

    store.config.proxyMismatchBlocked = false;
    store.config.proxyMismatchReason = '';
    externalBridgeState.parityMatched = true;
    externalBridgeState.lastRejectReason = '';
    externalBridgeState.parityStatusText = `双端代理地区一致 (${lockedCountry})`;
    return {
      ok: true,
      parityMatched: true,
      statusText: externalBridgeState.parityStatusText,
      reason: '',
    };
  }

  function applyClientBrowserProxyLocation(payload: {
    ip?: string;
    countryCode?: string;
    city?: string;
    timezone?: string;
    language?: string;
    provider?: string;
  }) {
    const cc = String(payload.countryCode || '')
      .trim()
      .toUpperCase()
      .replace(/\+$/, '')
      .slice(0, 2);
    const ip = String(payload.ip || '').trim();
    const city = String(payload.city || '').trim();
    const tz = String(payload.timezone || '').trim();
    const provider = String(payload.provider || 'browser-direct').trim();

    if (!/^[A-Z]{2}$/.test(cc) || !ip) {
      throw new Error('未能获取到有效的电脑浏览器代理出口 IP 或国家代码');
    }

    const dynProfile = buildDynamicGeoProfile(cc, {
      city,
      timezoneId: tz || undefined,
    });

    browserEngine.setVerifiedClientLocation({
      ...dynProfile,
      source: 'proxy_geo',
    });

    store.config.lockPcLocation = true;
    store.config.region = DEFAULT_COLLECT_REGION;
    store.config.verifyRegion = dynProfile.regionCode;
    store.config.pcCountryCode = cc;
    store.config.pcProxyIp = ip;
    store.config.systemProxyEgressIp = ip;
    store.config.systemProxyStatus = `浏览器直连实测 (${ip})`;
    store.config.pcTimezone = dynProfile.timezoneId;
    store.config.pcLocationLabel = dynProfile.cityLabel;
    store.config.proxyVerifySource = 'browser_direct';
    store.config.proxyVerifiedAtMs = Date.now();
    store.config.proxyProbeProvider = provider;

    if (externalBridgeState.bridgeCountryCode) {
      evaluateExternalBridgeParity();
    } else {
      store.config.proxyMismatchBlocked = false;
      store.config.proxyMismatchReason = '';
    }
    saveStore(store);

    return {
      region: DEFAULT_COLLECT_REGION,
      countryCode: cc,
      ip,
      locationLabel: store.config.pcLocationLabel,
      location: {
        ...dynProfile,
        source: 'proxy_geo' as const,
      },
    };
  }

  // Continuous Auto-Verification Scheduler (runs cleanly when browser is connected & logged in)
  setInterval(async () => {
    if (!store.config.autoVerify || !browserWarmStarted || !browserEngineRef) return;

    if (!store.config.backstageLoggedIn) {
      await browserEngineRef.refreshSlotAuthAndBroadcast('backstage').catch(() => {});
      return;
    }

    if (verifyWorkerActive || verifyQueue.length > 0) return;

    const pipeStatus = browserEngineRef.getPipelineStatus();
    if (pipeStatus.isPaused) return;

    if (!pipeStatus.isRunning && store.config.autoVerify && store.config.backstageLoggedIn) {
      browserEngineRef.resumeAutomationPipeline();
    }

    const pendingItems = store.streamers.filter(
      (s) => (s.verifyStatus === 'pending' || s.verifyStatus === 'failed') && !s.isQualifiedLocked
    );
    if (pendingItems.length === 0) return;

    const oldestCreatedMs = pendingItems[pendingItems.length - 1]?.createdAtMs || Date.now();
    const waitedLongEnough = Date.now() - oldestCreatedMs >= 4000;

    if (pendingItems.length >= MAX_VERIFY_BATCH_SIZE || waitedLongEnough) {
      const batchToRun = pendingItems
        .slice(0, MAX_VERIFY_BATCH_SIZE)
        .map((s) => s.id);
      enqueueStreamersForVerify(batchToRun);
    }
  }, 5000);

  const app = express();
  const httpServer = http.createServer(app);
  browserEngine.attachWebSocketServer(httpServer);

  app.use(express.json({ limit: '5mb' }));

  // Allow CORS specifically for External Chrome Browser Bridge (/api/external-bridge/*)
  app.use('/api/external-bridge', (_req: Request, res: Response, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Public runtime edition & installer catalog/download endpoints (accessible before login)
  app.get('/api/edition', (_req: Request, res: Response) => {
    res.json({ edition: APP_EDITION });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const indexPath = path.join(APP_ROOT_DIR, 'dist', 'index.html');
    const distReady = fs.existsSync(indexPath);
    const dbReady = APP_EDITION !== 'master' || Boolean(dispatchDb);
    res.status(distReady || process.env.NODE_ENV !== 'production' ? 200 : 500).json({
      ok: true,
      edition: APP_EDITION,
      distReady,
      dbReady,
      uptimeSec: Math.round(process.uptime()),
      serverTimeMs: Date.now(),
    });
  });

  app.get('/api/network/staff-links', (req: Request, res: Response) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .split(',')[0]
      .trim();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.get('host') || `127.0.0.1:${PORT}`)
      .split(',')[0]
      .trim();
    const hostnameOnly = hostHeader.replace(/:\d+$/, '').toLowerCase();
    const isLoopbackOrigin =
      hostnameOnly === '127.0.0.1' || hostnameOnly === 'localhost' || hostnameOnly === '0.0.0.0';
    const isDevPreviewOrigin = /^ais-dev-/i.test(hostnameOnly);
    const currentOriginUrl = `${proto}://${hostHeader}/staff`;

    const candidates: Array<{ name: string; address: string; url: string; score: number }> = [];
    const nets = os.networkInterfaces();
    for (const [ifaceName, list] of Object.entries(nets)) {
      if (!list) continue;
      for (const iface of list) {
        if (iface.family !== 'IPv4' || iface.internal) continue;
        const addr = iface.address;
        if (!addr) continue;
        // Skip APIPA link-local and Clash/Sing-box TUN fake-ip ranges
        if (addr.startsWith('169.254.') || addr.startsWith('198.18.') || addr.startsWith('198.19.')) {
          continue;
        }
        let score = 50;
        if (addr.startsWith('192.168.')) score += 40;
        else if (addr.startsWith('10.')) score += 25;
        else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score += 15;
        else if (addr.startsWith('100.')) score -= 20;

        if (/(wi-?fi|wlan|ethernet|以太网|en0|eth0|本地连接)/i.test(ifaceName)) {
          score += 30;
        }
        if (/(vethernet|wsl|docker|vmware|virtualbox|vbox|loopback|clash|meta|utun|tun|tap|zerotier|tailscale)/i.test(ifaceName)) {
          score -= 45;
        }
        candidates.push({
          name: ifaceName,
          address: addr,
          url: `http://${addr}:${PORT}/staff`,
          score,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const lanUrls = Array.from(new Set(candidates.map((c) => c.url)));
    const recommendedUrl =
      isLoopbackOrigin && lanUrls.length > 0 ? lanUrls[0] : currentOriginUrl;

    res.json({
      ok: true,
      port: PORT,
      currentOriginUrl,
      recommendedUrl,
      lanUrls,
      interfaces: candidates.map(({ name, address, url }) => ({ name, address, url })),
      isLoopbackOrigin,
      isDevPreviewOrigin,
    });
  });

  app.get('/api/installer/info', (_req: Request, res: Response) => {
    res.json(getInstallerCatalog(APP_ROOT_DIR, store.config.installedVersion));
  });

  app.get('/api/installer/download', async (req: Request, res: Response) => {
    const rawEdition = String(req.query.edition || 'master').trim();
    const targetEdition: InstallerEdition =
      rawEdition === 'collector' ? 'collector' : 'master';
    await streamInstallerPackage(APP_ROOT_DIR, store.config.installedVersion, targetEdition, req, res);
  });

  app.get('/api/installer/download-bundle', async (_req: Request, res: Response) => {
    await streamAllInOneBundleZip(APP_ROOT_DIR, store.config.installedVersion, res);
  });

  app.get('/api/installer/manifest', (req: Request, res: Response) => {
    try {
      const target = String(req.query.target || 'bundle').trim();
      const payload = getInstallerTargetPayload(APP_ROOT_DIR, store.config.installedVersion, target);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        target,
        filename: payload.filename,
        totalBytes: payload.buffer.length,
        chunkCount: payload.chunkCount,
        chunkSize: payload.chunkSize,
        mimeType: payload.mimeType,
        sha256: payload.sha256,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  app.get('/api/installer/chunk', (req: Request, res: Response) => {
    try {
      const target = String(req.query.target || 'bundle').trim();
      const index = Math.max(0, Number(req.query.index) || 0);
      const payload = getInstallerTargetPayload(APP_ROOT_DIR, store.config.installedVersion, target);
      if (index >= payload.chunkCount) {
        return res.status(400).json({ ok: false, error: 'Chunk index out of range' });
      }
      const start = index * payload.chunkSize;
      const end = Math.min(payload.buffer.length, start + payload.chunkSize);
      const slice = payload.buffer.subarray(start, end);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        index,
        totalChunks: payload.chunkCount,
        bytes: slice.length,
        base64: slice.toString('base64'),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  const DOWNLOADS_DIR = path.join(DATA_DIR, 'installers');
  app.use('/downloads', express.static(DOWNLOADS_DIR));

  // Short direct public download URLs
  app.get('/download/all-in-one.zip', async (_req: Request, res: Response) => {
    const directFile = path.join(DOWNLOADS_DIR, 'all-in-one.zip');
    if (fs.existsSync(directFile)) {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="GoldenLion_All_In_One_Dual_Bundle_v${store.config.installedVersion}.zip"; filename*=UTF-8''${encodeURIComponent(`金狮集团_优选传媒_全套安装包_双端合集_v${store.config.installedVersion}.zip`)}`
      );
      res.sendFile(directFile);
      return;
    }
    await streamAllInOneBundleZip(APP_ROOT_DIR, store.config.installedVersion, res);
  });
  app.get('/download/collector.exe', async (req: Request, res: Response) => {
    const directFile = path.join(DOWNLOADS_DIR, 'collector.exe');
    if (fs.existsSync(directFile)) {
      res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="GoldenLion_Collector_Setup_v${store.config.installedVersion}.exe"; filename*=UTF-8''${encodeURIComponent(`金狮集团_优选传媒_独立采集端安装程序_v${store.config.installedVersion}.exe`)}`
      );
      res.sendFile(directFile);
      return;
    }
    await streamInstallerPackage(APP_ROOT_DIR, store.config.installedVersion, 'collector', req, res, 'exe');
  });
  app.get('/download/master.exe', async (req: Request, res: Response) => {
    const directFile = path.join(DOWNLOADS_DIR, 'master.exe');
    if (fs.existsSync(directFile)) {
      res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="GoldenLion_MasterClient_Setup_v${store.config.installedVersion}.exe"; filename*=UTF-8''${encodeURIComponent(`金狮集团_优选传媒_总管理后台安装程序_v${store.config.installedVersion}.exe`)}`
      );
      res.sendFile(directFile);
      return;
    }
    await streamInstallerPackage(APP_ROOT_DIR, store.config.installedVersion, 'master', req, res, 'exe');
  });
  app.get('/download/collector.zip', async (req: Request, res: Response) => {
    const directFile = path.join(DOWNLOADS_DIR, 'collector.zip');
    if (fs.existsSync(directFile)) {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="GoldenLion_Collector_v${store.config.installedVersion}.zip"; filename*=UTF-8''${encodeURIComponent(`金狮集团_优选传媒_独立采集端免拦截包_v${store.config.installedVersion}.zip`)}`
      );
      res.sendFile(directFile);
      return;
    }
    await streamInstallerPackage(APP_ROOT_DIR, store.config.installedVersion, 'collector', req, res, 'zip');
  });
  app.get('/download/master.zip', async (req: Request, res: Response) => {
    const directFile = path.join(DOWNLOADS_DIR, 'master.zip');
    if (fs.existsSync(directFile)) {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="GoldenLion_MasterClient_v${store.config.installedVersion}.zip"; filename*=UTF-8''${encodeURIComponent(`金狮集团_优选传媒_总管理后台免拦截包_v${store.config.installedVersion}.zip`)}`
      );
      res.sendFile(directFile);
      return;
    }
    await streamInstallerPackage(APP_ROOT_DIR, store.config.installedVersion, 'master', req, res, 'zip');
  });

  app.get('/api/exports/download/:filename', (req: Request, res: Response) => {
    const rawParam = String(req.params.filename || '');
    const safeName = path.basename(rawParam);
    if (!safeName || safeName !== rawParam || !safeName.toLowerCase().endsWith('.csv') || safeName.includes('\0')) {
      res.status(400).send('导出文件名不合法');
      return;
    }
    const exportsRoot = path.resolve(EXPORTS_DIR);
    const fullPath = path.resolve(EXPORTS_DIR, safeName);
    if (!fullPath.startsWith(exportsRoot + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).send('导出文件不存在或已过期，请重新生成导出文件');
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
    );
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(fullPath);
  });

  // Local Collector -> Master Client automatic qualified streamer bridge (supports BOTH 可邀请 & 进阶邀请)
  if (dispatchDb) {
    app.post('/api/collector-bridge/push-qualified', (req: Request, res: Response) => {
      const s = req.body?.streamer as Partial<StreamerRecord> | undefined;
      if (!s || !s.displayId) {
        res.status(400).json({ error: '缺少主播数据' });
        return;
      }
      const inserted = dispatchDb!.ingestQualifiedStreamer({
        displayId: String(s.displayId),
        nickname: String(s.nickname || s.displayId),
        region: String(s.region || store.config.region || 'AUTO'),
        country: String(s.country || store.config.pcCountryCode || ''),
        followers: Number(s.followers || 0),
        coins: Number(s.coins || s.todayDiamonds || 0),
        todayDiamonds: Number(s.todayDiamonds ?? s.coins ?? 0),
        todayEarnings: Number(s.todayEarnings || 0),
        todayRevenue: Number(s.todayRevenue || 0),
        sessions30d: s.sessions30d ?? null,
        hours30d: s.hours30d ?? null,
        verifyStatus: String(s.verifyStatus || 'invitable'),
        statusNote: String(s.statusNote || '独立采集器邀请查询合格自动推送'),
      });
      res.json({ ok: true, inserted });
    });
  }

  if (APP_EDITION === 'master' && dispatchDb && dispatchRoutesMod) {
    app.use(
      '/api',
      dispatchRoutesMod.createDispatchRouter({
        dispatchDb,
        dataDir: DATA_DIR,
        getCollectorStreamers: () => store.streamers,
        getCollectorRegion: () => store.config.region || 'AUTO',
      })
    );
  }

  if (APP_EDITION === 'master' && saasDb && dispatchDb && saasRoutesMod) {
    app.use(
      '/api',
      saasRoutesMod.createSaasRouter({
        saasDb,
        dispatchDb,
        dataDir: DATA_DIR,
      })
    );
  }

  const buildEnrichedConfig = (): CollectorConfig => {
    const telemetry = browserEngine.getTelemetrySummary();
    return {
      ...store.config,
      proxyUrl: '',
      proxyMode: 'system_only',
      builtInProxyDisabled: true,
      systemProxyServer: telemetry.systemProxy?.displayLabel || store.config.systemProxyServer || '本机系统代理',
      systemProxyStatus: telemetry.connectivity?.statusLabel || store.config.systemProxyStatus || '待检测',
      systemProxyEgressIp: telemetry.connectivity?.egressIp || store.config.systemProxyEgressIp || '',
      disconnectCount: telemetry.disconnectCount,
      loginRetryCount: telemetry.loginRetryCount,
    };
  };

  // GET /api/workbench/summary - Lean, lag-free workbench state snapshot
  app.get('/api/workbench/summary', (_req: Request, res: Response) => {
    const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
    const standardInvitableCount = store.streamers.filter(
      (s) => s.verifyStatus === 'invitable'
    ).length;
    const advancedInvitableCount = store.streamers.filter(
      (s) => s.verifyStatus === 'advanced_invitable'
    ).length;
    const pendingVerifyCount = store.streamers.filter(
      (s) => s.verifyStatus === 'pending' || s.verifyStatus === 'failed' || s.verifyStatus === 'queuing'
    ).length;
    const dispatchSummary = dispatchDb ? dispatchDb.getOverviewSummary() : null;

    res.json({
      isCollecting: isCollectingActive,
      config: buildEnrichedConfig(),
      stats: store.stats,
      hourlyVerifyUsed,
      dailyVerifyUsed,
      verifyQueueLength: verifyQueue.length,
      pendingVerifyCount,
      totalStreamersCount: store.streamers.length,
      invitableStreamersCount: standardInvitableCount + advancedInvitableCount,
      standardInvitableCount,
      advancedInvitableCount,
      dispatchPoolCount: dispatchSummary?.publicPoolAvailableCount || 0,
      dispatchStandardCount: dispatchSummary?.standardInvitablePoolCount || 0,
      dispatchAdvancedCount: dispatchSummary?.advancedInvitablePoolCount || 0,
      automationLogs: browserEngine.getAutomationLogs().slice(0, 40),
      automationPipelineStatus: browserEngine.getPipelineStatus(),
      browserHealth: browserEngine.getBrowserHealth(),
      externalBridge: {
        ...externalBridgeState,
        connected:
          externalBridgeState.lastActivityAtMs > 0 &&
          Date.now() - externalBridgeState.lastActivityAtMs < 60000,
      },
      browsers: {
        'tt-live': browserEngine.getSlotMeta('tt-live'),
        backstage: browserEngine.getSlotMeta('backstage'),
      },
    });
  });

  // GET /api/bootstrap (kept compatible)
  app.get('/api/bootstrap', (_req: Request, res: Response) => {
    const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
    const invitableCount = store.streamers.filter(
      (s) => s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus)
    ).length;
    const advancedInvitableCount = store.streamers.filter(
      (s) => s.verifyStatus === 'advanced_invitable'
    ).length;

    res.json({
      config: buildEnrichedConfig(),
      stats: store.stats,
      hourlyVerifyUsed,
      dailyVerifyUsed,
      verifyQueueLength: verifyQueue.length,
      speedHistory: store.speedHistory,
      verifyHistory: store.verifyHistory,
      totalStreamersCount: store.streamers.length,
      invitableStreamersCount: invitableCount,
      advancedInvitableCount,
      automationLogs: browserEngine.getAutomationLogs(),
      automationPipelineStatus: browserEngine.getPipelineStatus(),
      browsers: {
        'tt-live': browserEngine.getSlotMeta('tt-live'),
        backstage: browserEngine.getSlotMeta('backstage'),
      },
    });
  });

  // GET /api/system-proxy/status - Read-only OS system proxy inspection & connectivity check
  app.get('/api/system-proxy/status', async (req: Request, res: Response) => {
    try {
      const rebind = String(req.query.rebind || '') === '1';
      const sysRes = await browserEngine.refreshSystemProxyStatus({
        probeConnectivity: true,
        rebindIfServerChanged: rebind,
      });
      store.config.systemProxyServer = sysRes.systemProxy.displayLabel;
      store.config.systemProxyStatus = sysRes.connectivity?.statusLabel || '已读取';
      store.config.systemProxyEgressIp = sysRes.connectivity?.egressIp || '';
      saveStore(store);

      res.json({
        ok: true,
        systemProxy: sysRes.systemProxy,
        connectivity: sysRes.connectivity,
        serverChanged: sysRes.serverChanged,
        telemetry: browserEngine.getTelemetrySummary(),
        status: browserEngine.getPipelineStatus(),
        automationLogs: browserEngine.getAutomationLogs(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /api/backstage/test-login-flow - Explicit clear cache/cookies -> 8s -> submit -> 12s -> detect 【主播关系】 (max 3 retries)
  app.post('/api/backstage/test-login-flow', async (_req: Request, res: Response) => {
    try {
      browserWarmStarted = true;
      await browserEngine.ensureStarted();
      browserEngine.setBackstageLoginConfig({
        username: store.config.backstageUsername || '',
        password: store.config.backstagePassword || '',
        clearCacheOnTaskStart: Boolean(store.config.clearCacheOnTaskStart),
      });
      const result = await browserEngine.performBackstageLoginRoutine({
        clearCacheFirst: false,
        triggerReason: 'explicit_test',
        forceCycleWait: true,
      });
      const meta = browserEngine.getSlotMeta('backstage');
      store.config.backstageLoggedIn = meta.isLoggedIn;
      saveStore(store);

      res.status(result.ok ? 200 : 400).json({
        ok: result.ok,
        result,
        meta,
        status: browserEngine.getPipelineStatus(),
        telemetry: browserEngine.getTelemetrySummary(),
        automationLogs: browserEngine.getAutomationLogs(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /api/location/client-sync - Strict lock region using real browser-direct PC proxy IP & geo
  app.post('/api/location/client-sync', (req: Request, res: Response) => {
    try {
      const synced = applyClientBrowserProxyLocation({
        ip: String(req.body?.ip || ''),
        countryCode: String(req.body?.countryCode || ''),
        city: String(req.body?.city || ''),
        timezone: String(req.body?.timezone || ''),
        language: String(req.body?.language || ''),
        provider: String(req.body?.provider || 'browser-direct'),
      });
      res.json({
        ok: true,
        ...synced,
        config: buildEnrichedConfig(),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '电脑浏览器代理定位同步失败',
      });
    }
  });

  // POST /api/location/detect - Accepts client-probed geo or rejects cloud IP substitution
  app.post('/api/location/detect', (req: Request, res: Response) => {
    try {
      const ip = String(req.body?.ip || '').trim();
      const countryCode = String(req.body?.countryCode || '').trim();
      if (ip && countryCode) {
        const synced = applyClientBrowserProxyLocation({
          ip,
          countryCode,
          city: String(req.body?.city || ''),
          timezone: String(req.body?.timezone || req.body?.clientTimezone || ''),
          language: String(req.body?.language || req.body?.clientLocale || ''),
          provider: String(req.body?.provider || 'browser-direct'),
        });
        res.json({
          ok: true,
          ...synced,
          config: buildEnrichedConfig(),
        });
        return;
      }

      res.status(400).json({
        ok: false,
        error: '严禁使用云端容器IP替代电脑定位，请由前端浏览器直连探测真实电脑代理出口后同步',
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '定位锁定地区失败',
      });
    }
  });

  // POST /api/collector/state - Start or pause active collection & verification ingestion
  app.post('/api/collector/state', (req: Request, res: Response) => {
    const active = Boolean(req.body?.active);
    if (active) {
      if (externalBridgeState.queueFrozen) {
        if (req.body?.unfreeze === true) {
          unfreezeBridgeQueue();
        } else {
          res.status(409).json({
            ok: false,
            queueFrozen: true,
            error:
              externalBridgeState.freezeReason ||
              '队列已因异常告警冻结，请先在采集台点击【解除冻结并恢复】后再启动',
          });
          return;
        }
      }
      if (store.config.proxyVerifySource !== 'browser_direct' || !store.config.pcCountryCode) {
        res.status(409).json({
          ok: false,
          error: '尚未探测到真实电脑代理出口地区，请先点击【校准电脑代理定位】后再启动采集',
        });
        return;
      }
      if (store.config.proxyMismatchBlocked) {
        res.status(409).json({
          ok: false,
          error:
            store.config.proxyMismatchReason ||
            '当前控制台与外置 Chrome 代理地区不一致，请校准一致后再启动',
        });
        return;
      }
      isCollectingActive = true;
      browserEngine.resumeAutomationPipeline();
    } else {
      isCollectingActive = false;
      browserEngine.pauseAutomationPipeline('用户已在控制台暂停采集查验');
    }

    res.json({
      ok: true,
      isCollecting: isCollectingActive,
      queueFrozen: externalBridgeState.queueFrozen,
      config: buildEnrichedConfig(),
    });
  });

  // POST /api/backstage/check-auth - Force re-detect Backstage login & optionally open Invitation Check box
  app.post('/api/backstage/check-auth', async (req: Request, res: Response) => {
    try {
      browserWarmStarted = true;
      await browserEngine.ensureStarted();
      const openInvite = Boolean(req.body?.openInvite);
      let detail = '';

      if (openInvite) {
        const inviteRes = await browserEngine.openBackstageInvitationModule();
        detail = inviteRes.detail;
      }

      const meta = await browserEngine.refreshSlotAuthAndBroadcast('backstage');
      store.config.backstageLoggedIn = meta.isLoggedIn;
      if (meta.accountLabel) {
        store.config.backstageAgencyName = meta.accountLabel;
      }
      saveStore(store);

      // If logged in and autoVerify is enabled, start verifying up to 30 pending streamers right away
      let autoEnqueued = 0;
      if (meta.isLoggedIn && store.config.autoVerify) {
        const pendingIds = store.streamers
          .filter((s) => s.verifyStatus === 'pending')
          .slice(0, MAX_VERIFY_BATCH_SIZE)
          .map((s) => s.id);
        if (pendingIds.length > 0) {
          autoEnqueued = enqueueStreamersForVerify(pendingIds);
        }
      }

      res.json({
        ok: true,
        meta,
        config: store.config,
        autoEnqueued,
        verifyQueueLength: verifyQueue.length,
        automationLogs: browserEngine.getAutomationLogs(),
        detail:
          detail ||
          (meta.isLoggedIn
            ? '已成功识别公会后台登录状态，批量邀请查询功能已就绪'
            : '当前尚未识别到公会后台登录状态，请在公会后台页完成账号登录'),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '检测后台登录失败',
      });
    }
  });

  // GET /api/backstage/logs - Fetch Spanish ES Guild Backstage DOM automation logs
  app.get('/api/backstage/logs', (_req: Request, res: Response) => {
    res.json({
      logs: browserEngine.getAutomationLogs(),
    });
  });

  // POST /api/backstage/logs/clear - Clear Backstage DOM automation logs
  app.post('/api/backstage/logs/clear', (_req: Request, res: Response) => {
    browserEngine.clearAutomationLogs();
    res.json({ ok: true });
  });

  // GET /api/backstage/automation-pipeline/status
  app.get('/api/backstage/automation-pipeline/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      status: browserEngine.getPipelineStatus(),
      queueLength: verifyQueue.length,
    });
  });

  // GET /api/backstage/automation-pipeline/check-page - Inspect 3-way Spain check
  app.get('/api/backstage/automation-pipeline/check-page', async (_req: Request, res: Response) => {
    try {
      await browserEngine.ensureStarted();
      const preCheck = await browserEngine.performSpainThreeWayPreCheck();
      res.json({
        ok: true,
        check: {
          isRecruitPage: preCheck.recruitPage,
          detail: preCheck.detail,
        },
        preCheck,
        status: browserEngine.getPipelineStatus(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // GET /api/backstage/screenshots/:filename - Serve interception evidence screenshot
  app.get('/api/backstage/screenshots/:filename', (req: Request, res: Response) => {
    const filename = path.basename(req.params.filename);
    const candidatePaths = [
      path.join(DATA_DIR, 'sessions', 'screenshots', filename),
      path.join(DATA_DIR, 'screenshots', filename),
    ];
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        return res.sendFile(p);
      }
    }
    res.status(404).send('Screenshot not found');
  });

  // POST /api/backstage/automation-pipeline/start - Login validation + strict pre-check + start loop
  app.post('/api/backstage/automation-pipeline/start', async (_req: Request, res: Response) => {
    try {
      browserWarmStarted = true;
      await browserEngine.ensureStarted();
      browserEngine.setBackstageLoginConfig({
        username: store.config.backstageUsername || '',
        password: store.config.backstagePassword || '',
        clearCacheOnTaskStart: Boolean(store.config.clearCacheOnTaskStart),
      });

      // 启动任务前置登录校验：保留已保存 Cookie 与本地会话，仅在未登录时执行登录（禁止自动清除登录信息）
      const loginCheck = await browserEngine.performBackstageLoginRoutine({
        clearCacheFirst: false,
        triggerReason: 'task_start',
      });
      if (!loginCheck.ok) {
        return res.status(400).json({
          ok: false,
          error: loginCheck.detail,
          loginCheck,
          status: browserEngine.getPipelineStatus(),
        });
      }

      // 程序启动三项严格校验：当前页面是招募页面、Cookie/主播关系有效、本机系统代理连通（无内置IP）
      const preCheck = await browserEngine.performSpainThreeWayPreCheck();
      if (!preCheck.pass) {
        return res.status(400).json({
          ok: false,
          error: preCheck.detail,
          preCheck,
          status: browserEngine.getPipelineStatus(),
        });
      }

      browserEngine.resumeAutomationPipeline();

      // 准备批量待核验队列（每批30个，按电脑定位地区执行 + 数据去重）
      if (verifyQueue.length === 0) {
        const pendingStreamers = store.streamers
          .filter((s) => (s.verifyStatus === 'pending' || s.verifyStatus === 'failed') && !s.isQualifiedLocked)
          .slice(0, MAX_VERIFY_BATCH_SIZE)
          .map((s) => s.id);

        if (pendingStreamers.length > 0) {
          enqueueStreamersForVerify(pendingStreamers);
        }
      }

      void pumpVerifyQueue();

      res.json({
        ok: true,
        status: browserEngine.getPipelineStatus(),
        queueLength: verifyQueue.length,
        preCheck,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // POST /api/backstage/automation-pipeline/pause - Pause automation pipeline
  app.post('/api/backstage/automation-pipeline/pause', (req: Request, res: Response) => {
    const reason = String(req.body?.reason || '用户手动暂停').trim();
    browserEngine.pauseAutomationPipeline(reason);
    res.json({
      ok: true,
      status: browserEngine.getPipelineStatus(),
    });
  });

  // POST /api/backstage/automation-pipeline/resume - Resume automation pipeline
  app.post('/api/backstage/automation-pipeline/resume', (_req: Request, res: Response) => {
    browserEngine.resumeAutomationPipeline();
    void pumpVerifyQueue();
    res.json({
      ok: true,
      status: browserEngine.getPipelineStatus(),
    });
  });

  // POST /api/backstage/automation-pipeline/stop - Stop automation pipeline
  app.post('/api/backstage/automation-pipeline/stop', (_req: Request, res: Response) => {
    browserEngine.stopAutomationPipeline();
    res.json({
      ok: true,
      status: browserEngine.getPipelineStatus(),
    });
  });

  // GET /api/browser/health - External/Local Chrome diagnostics
  app.get('/api/browser/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      health: browserEngine.getBrowserHealth(),
    });
  });

  // POST /api/browser/connect-cdp - Attach to running external Google Chrome (--remote-debugging-port=9222)
  app.post('/api/browser/connect-cdp', async (req: Request, res: Response) => {
    try {
      const cdpUrl = String(req.body?.cdpUrl || 'http://127.0.0.1:9222').trim();
      browserWarmStarted = true;
      const result = await browserEngine.connectExternalCdp(cdpUrl);
      const ttMeta = browserEngine.getSlotMeta('tt-live');
      const bsMeta = browserEngine.getSlotMeta('backstage');
      store.config.ttLoggedIn = ttMeta.isLoggedIn;
      store.config.backstageLoggedIn = bsMeta.isLoggedIn;
      saveStore(store);

      res.json({
        ok: true,
        message: result.message,
        health: result.health,
        browsers: { 'tt-live': ttMeta, backstage: bsMeta },
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '连接外置 Chrome CDP 失败',
      });
    }
  });

  // POST /api/browser/:slot/open - Open / bring to front TikTok Live or Live Backstage in external browser
  app.post('/api/browser/:slot/open', async (req: Request, res: Response) => {
    try {
      const slot: BrowserSlot = req.params.slot === 'backstage' ? 'backstage' : 'tt-live';
      browserWarmStarted = true;
      const out = await browserEngine.openSlotInExternalBrowser(slot);
      res.json({
        ...out,
        health: browserEngine.getBrowserHealth(),
        browsers: {
          'tt-live': browserEngine.getSlotMeta('tt-live'),
          backstage: browserEngine.getSlotMeta('backstage'),
        },
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '打开外置浏览器页面失败',
      });
    }
  });

  // External Browser Bridge routes (Tampermonkey / Chrome Console script syncing TikTok /live & Backstage)
  app.get('/api/external-bridge/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      isCollecting: isCollectingActive,
      bridge: {
        ...externalBridgeState,
        connected:
          externalBridgeState.lastActivityAtMs > 0 &&
          Date.now() - externalBridgeState.lastActivityAtMs < 60000,
      },
      pendingCount: store.streamers.filter((s) => s.verifyStatus === 'pending').length,
      standardInvitableCount: store.streamers.filter((s) => s.verifyStatus === 'invitable').length,
      advancedInvitableCount: store.streamers.filter((s) => s.verifyStatus === 'advanced_invitable').length,
    });
  });

  app.get('/api/external-bridge/userscript.user.js', (req: Request, res: Response) => {
    const customOrigin = String(req.query.origin || '').trim();
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const hostHeader = req.get('host') || `127.0.0.1:${PORT}`;
    const origin = customOrigin || `${proto}://${hostHeader}`;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.send(buildExternalBrowserBridgeScript(origin));
  });

  app.post('/api/external-bridge/proxy-heartbeat', (req: Request, res: Response) => {
    const pageUrl = String(req.body?.pageUrl || '');
    externalBridgeState.lastActivityAtMs = Date.now();
    if (pageUrl) externalBridgeState.lastPageUrl = pageUrl;

    const parity = evaluateExternalBridgeParity({
      proxyCountry: String(req.body?.proxyCountry || ''),
      proxyIp: String(req.body?.proxyIp || ''),
      proxyCity: String(req.body?.proxyCity || ''),
      tiktokRegionHint: String(req.body?.tiktokRegionHint || ''),
    });

    res.json({
      ok: parity.ok,
      isCollecting: isCollectingActive,
      queueFrozen: externalBridgeState.queueFrozen,
      freezeReason: externalBridgeState.freezeReason,
      minCoins: Math.max(0, Number(store.config.minCoins) || 0),
      parityMatched: parity.parityMatched,
      statusText: parity.statusText,
      reason: parity.reason,
      lockedCountry: store.config.pcCountryCode || '',
      lockedIp: store.config.pcProxyIp || '',
    });
  });

  const getPendingBatchPayload = (rawLimit?: number) => {
    const limit = Math.min(30, Math.max(1, Number(rawLimit) || 30));
    const minCoins = Math.max(0, Number(store.config.minCoins) || 0);
    const eligible = store.streamers.filter(
      (s) =>
        (s.verifyStatus === 'pending' || s.verifyStatus === 'failed') &&
        !s.isQualifiedLocked &&
        s.coins >= minCoins
    );
    const batchReady =
      isCollectingActive && !externalBridgeState.queueFrozen && eligible.length >= limit;
    externalBridgeState.lastActivityAtMs = Date.now();
    return {
      ok: true,
      isCollecting: isCollectingActive,
      queueFrozen: externalBridgeState.queueFrozen,
      freezeReason: externalBridgeState.freezeReason,
      minCoins,
      totalPendingCount: eligible.length,
      requiredBatchSize: limit,
      batchReady,
      count: batchReady ? limit : 0,
      handles: batchReady ? eligible.slice(0, limit).map((s) => s.displayId) : [],
    };
  };

  const verifyDispatchHandlesEntered = (handles: string[]) => {
    const cleaned = Array.from(
      new Set(
        (handles || [])
          .map((h) => String(h || '').trim().replace(/^@/, ''))
          .filter(Boolean)
      )
    );
    if (dispatchDb) {
      return dispatchDb.verifyHandlesEnteredPool(cleaned);
    }
    const verifiedHandles: string[] = [];
    const missingHandles: string[] = [];
    for (const h of cleaned) {
      const match = store.streamers.find(
        (s) =>
          s.displayId.toLowerCase() === h.toLowerCase() &&
          (s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus))
      );
      if (match) verifiedHandles.push(match.displayId);
      else missingHandles.push(h);
    }
    return {
      verifiedHandles,
      missingHandles,
      allEntered: missingHandles.length === 0,
      checkedCount: cleaned.length,
    };
  };

  const processBackstageIngestPayload = (body: Record<string, unknown>) => {
    const pageUrl = String(body?.pageUrl || '');
    externalBridgeState.lastActivityAtMs = Date.now();
    if (pageUrl) externalBridgeState.lastPageUrl = pageUrl;

    const parity = evaluateExternalBridgeParity({
      proxyCountry: String(body?.proxyCountry || ''),
      proxyIp: String(body?.proxyIp || ''),
      proxyCity: String(body?.proxyCity || ''),
      tiktokRegionHint: String(body?.tiktokRegionHint || ''),
    });

    if (!parity.ok) {
      return {
        httpStatus: 409,
        payload: {
          ok: false,
          parityMatched: false,
          blockedReason: parity.reason,
          error: parity.reason,
        },
      };
    }

    if (externalBridgeState.queueFrozen) {
      const frozenMsg =
        externalBridgeState.freezeReason || '队列已因风控/异常告警冻结，请人工处理后解除冻结';
      return {
        httpStatus: 409,
        payload: {
          ok: false,
          parityMatched: true,
          paused: true,
          queueFrozen: true,
          freezeReason: frozenMsg,
          blockedReason: frozenMsg,
          error: frozenMsg,
        },
      };
    }

    if (!isCollectingActive) {
      const pausedMsg = '采集查验未启动，请在控制台点击【启动采集查验】后再回传结果';
      return {
        httpStatus: 409,
        payload: {
          ok: false,
          parityMatched: true,
          paused: true,
          blockedReason: pausedMsg,
          error: pausedMsg,
        },
      };
    }

    const rawItemsInput = Array.isArray(body?.items) ? (body.items as Array<Record<string, unknown>>) : [];
    // 第一层：单批次内存按规范化小写用户名去重（避免同批重复提交）
    const rawDedupMap = new Map<string, Record<string, unknown>>();
    for (const entry of rawItemsInput) {
      const rawHandle = String(entry?.displayId || entry?.username || entry?.handle || '')
        .trim()
        .replace(/^@/, '')
        .toLowerCase();
      if (!rawHandle) continue;
      if (!rawDedupMap.has(rawHandle)) {
        rawDedupMap.set(rawHandle, entry);
      } else {
        const prev = rawDedupMap.get(rawHandle)!;
        rawDedupMap.set(rawHandle, {
          ...prev,
          ...entry,
          coins: Math.max(Number(prev.coins || 0), Number(entry.coins || 0)),
          todayDiamonds: Math.max(Number(prev.todayDiamonds || 0), Number(entry.todayDiamonds || 0)),
          todayEarnings: Math.max(Number(prev.todayEarnings || 0), Number(entry.todayEarnings || 0)),
          todayRevenue: Math.max(Number(prev.todayRevenue || 0), Number(entry.todayRevenue || 0)),
        });
      }
    }
    const rawItems = Array.from(rawDedupMap.values());
    const discardHandlesInput = Array.isArray(body?.discardHandles)
      ? (body.discardHandles as unknown[]).map((h) => String(h || '').trim().replace(/^@/, '').toLowerCase()).filter(Boolean)
      : [];
    const proxyLabel = `${store.config.pcCountryCode} (${store.config.pcProxyIp || '外置Chrome'})`;

    let processedCount = 0;
    let standardCount = 0;
    let advancedCount = 0;
    let discardedCount = 0;
    const handlesToPurge = new Set<string>(discardHandlesInput);
    const qualifiedOutcomes: SingleHostVerifyResult[] = [];
    const qualifiedHandleSet = new Set<string>();

    for (const entry of rawItems) {
      const displayId = String(entry.displayId || entry.uniqueId || entry.unique_id || '')
        .trim()
        .replace(/^@/, '');
      if (!isValidTikTokHandle(displayId)) continue;

      const bucketHintRaw = String(entry.bucketHint || '');
      const bucketHint: 'valid' | 'advanced' | 'invalid' | '' =
        bucketHintRaw === 'advanced'
          ? 'advanced'
          : bucketHintRaw === 'valid'
          ? 'valid'
          : bucketHintRaw === 'invalid'
          ? 'invalid'
          : '';

      const explicitStatus = String(entry.verifyStatus || '').trim() as VerifyStatusCode;
      let outcome: SingleHostVerifyResult;

      if (
        explicitStatus === 'invitable' ||
        explicitStatus === 'advanced_invitable' ||
        explicitStatus === 'other_guild' ||
        explicitStatus === 'region_mismatch' ||
        explicitStatus === 'unqualified'
      ) {
        outcome = {
          displayId,
          nickname: String(entry.nickname || displayId),
          verifyStatus: explicitStatus,
          verifyLabel: statusToChineseLabel(explicitStatus),
          statusNote: String(
            entry.statusNote ||
              (explicitStatus === 'advanced_invitable'
                ? '外置 Live-Backstage 查验通过：进阶邀请，已自动进入分配控制台'
                : explicitStatus === 'invitable'
                ? '外置 Live-Backstage 查验通过：常规邀请，已自动进入分配控制台'
                : '非目标邀请类型已过滤丢弃')
          ),
          sessions30d: entry.sessions30d !== undefined ? Number(entry.sessions30d) : null,
          hours30d: entry.hours30d !== undefined ? Number(entry.hours30d) : null,
          region: String(entry.region || entry.country || store.config.region || store.config.pcCountryCode || ''),
          xBogus: 'external-chrome-bridge',
          proxyUsed: proxyLabel,
          durationMs: 0,
          rawResponse: JSON.stringify(entry),
        };
      } else {
        const rawObj =
          entry.raw && typeof entry.raw === 'object'
            ? (entry.raw as Record<string, unknown>)
            : entry;
        const rowText = String(entry.rowText || '');
        const classified = classifyBackstageEligibility(rawObj, rowText, bucketHint);
        outcome = {
          displayId,
          nickname: String(entry.nickname || displayId),
          verifyStatus: classified.verifyStatus,
          verifyLabel: classified.verifyLabel,
          statusNote: classified.statusNote,
          sessions30d: classified.sessions30d,
          hours30d: classified.hours30d,
          region: String(entry.region || entry.country || store.config.region || store.config.pcCountryCode || ''),
          xBogus: 'external-chrome-bridge',
          proxyUsed: proxyLabel,
          durationMs: 0,
          rawResponse: JSON.stringify(rawObj),
        };
      }

      processedCount += 1;
      // 严格只保留常规邀请 (invitable) 与进阶邀请 (advanced_invitable)，其余所有类型直接丢弃删除
      if (outcome.verifyStatus === 'invitable' || outcome.verifyStatus === 'advanced_invitable') {
        qualifiedOutcomes.push(outcome);
        qualifiedHandleSet.add(displayId.toLowerCase());
        handlesToPurge.delete(displayId.toLowerCase());
        if (outcome.verifyStatus === 'invitable') standardCount += 1;
        if (outcome.verifyStatus === 'advanced_invitable') advancedCount += 1;
      } else {
        handlesToPurge.add(displayId.toLowerCase());
      }
    }

    for (const outcome of qualifiedOutcomes) {
      recordSingleVerifyOutcome(outcome);
    }

    // 提交后强制校验合格主播是否真实写入分配控制台，若失败则立即冻结且不消耗队列
    if (qualifiedHandleSet.size > 0) {
      const checkRes = verifyDispatchHandlesEntered(Array.from(qualifiedHandleSet));
      if (!checkRes.allEntered) {
        const errMsg = `提交校验失败：以下合格主播未进入分配控制台 [${checkRes.missingHandles.join(', ')}]，已暂停采集并保留待查验队列`;
        freezeBridgeQueue('submission_verify_failed', errMsg);
        return {
          httpStatus: 409,
          payload: {
            ok: false,
            parityMatched: true,
            paused: true,
            queueFrozen: true,
            freezeReason: errMsg,
            missingHandles: checkRes.missingHandles,
            blockedReason: errMsg,
            error: errMsg,
          },
        };
      }
    }

    if (handlesToPurge.size > 0) {
      const removedIds = new Set<string>();
      store.streamers = store.streamers.filter((s) => {
        const lower = s.displayId.toLowerCase();
        if (handlesToPurge.has(lower) && !qualifiedHandleSet.has(lower) && !s.isQualifiedLocked) {
          removedIds.add(s.id);
          discardedCount += 1;
          return false;
        }
        return true;
      });
      if (removedIds.size > 0) {
        for (const id of removedIds) {
          queuedSet.delete(id);
          const idx = verifyQueue.indexOf(id);
          if (idx !== -1) verifyQueue.splice(idx, 1);
        }
        saveStore(store);
      }
    }

    externalBridgeState.backstageVerifiedCount += processedCount;
    externalBridgeState.standardQualifiedCount += standardCount;
    externalBridgeState.advancedQualifiedCount += advancedCount;

    return {
      httpStatus: 200,
      payload: {
        ok: true,
        parityMatched: true,
        dispatchVerified: true,
        qualifiedHandles: qualifiedOutcomes.map((o) => o.displayId),
        processedCount,
        standardCount,
        advancedCount,
        discardedCount,
        qualifiedCount: standardCount + advancedCount,
      },
    };
  };

  app.get('/api/external-bridge/pending-batch', (req: Request, res: Response) => {
    res.json(getPendingBatchPayload(Number(req.query.limit) || 30));
  });

  app.get('/api/external-bridge/verify-dispatch-entry', (req: Request, res: Response) => {
    const rawHandles = String(req.query.handles || '')
      .split(/[\r\n,;]+/)
      .map((h) => h.trim().replace(/^@/, ''))
      .filter(Boolean);
    const result = verifyDispatchHandlesEntered(rawHandles);
    res.json({
      ok: true,
      ...result,
    });
  });

  app.post('/api/external-bridge/verify-dispatch-entry', (req: Request, res: Response) => {
    const rawHandles = Array.isArray(req.body?.handles)
      ? (req.body.handles as unknown[]).map((h) => String(h || '').trim().replace(/^@/, '')).filter(Boolean)
      : [];
    const result = verifyDispatchHandlesEntered(rawHandles);
    res.json({
      ok: true,
      ...result,
    });
  });

  app.post('/api/external-bridge/freeze-alert', (req: Request, res: Response) => {
    const category = String(req.body?.category || 'risk_alert').trim();
    const message = String(req.body?.message || '检测到页面异常或校验失败，已冻结队列').trim();
    freezeBridgeQueue(category, message);
    res.json({
      ok: true,
      isCollecting: isCollectingActive,
      queueFrozen: externalBridgeState.queueFrozen,
      freezeReason: externalBridgeState.freezeReason,
      errorLogs: externalBridgeState.errorLogs,
    });
  });

  app.post('/api/external-bridge/unfreeze', (req: Request, res: Response) => {
    unfreezeBridgeQueue();
    if (req.body?.resume === true && store.config.proxyVerifySource === 'browser_direct' && !store.config.proxyMismatchBlocked) {
      isCollectingActive = true;
      browserEngine.resumeAutomationPipeline();
    }
    res.json({
      ok: true,
      isCollecting: isCollectingActive,
      queueFrozen: false,
      freezeReason: '',
    });
  });

  app.post('/api/external-bridge/ingest-live', (req: Request, res: Response) => {
    const pageUrl = String(req.body?.pageUrl || '');
    externalBridgeState.lastActivityAtMs = Date.now();
    if (pageUrl) externalBridgeState.lastPageUrl = pageUrl;

    const parity = evaluateExternalBridgeParity({
      proxyCountry: String(req.body?.proxyCountry || ''),
      proxyIp: String(req.body?.proxyIp || ''),
      proxyCity: String(req.body?.proxyCity || ''),
      tiktokRegionHint: String(req.body?.tiktokRegionHint || ''),
    });

    if (!parity.ok) {
      res.status(409).json({
        ok: false,
        parityMatched: false,
        blockedReason: parity.reason,
        error: parity.reason,
      });
      return;
    }

    if (externalBridgeState.queueFrozen) {
      const frozenMsg =
        externalBridgeState.freezeReason || '队列已因风控/异常告警冻结，已停止直播采集';
      res.status(409).json({
        ok: false,
        parityMatched: true,
        paused: true,
        queueFrozen: true,
        freezeReason: frozenMsg,
        blockedReason: frozenMsg,
        error: frozenMsg,
      });
      return;
    }

    if (!isCollectingActive) {
      const pausedMsg = '采集开关未启动，请在控制台点击【启动采集查验】后再同步直播主播';
      res.status(409).json({
        ok: false,
        parityMatched: true,
        paused: true,
        blockedReason: pausedMsg,
        error: pausedMsg,
      });
      return;
    }

    const rawItems = Array.isArray(req.body?.items) ? (req.body.items as DiscoveredStreamerRaw[]) : [];
    const minCoins = Math.max(0, Number(store.config.minCoins) || 0);
    // 第一层：单批次内存按规范化小写用户名去重，保留最高指标
    const liveDedupMap = new Map<string, ReturnType<typeof Object.assign>>();
    for (const item of rawItems) {
      const normalized = {
        displayId: String(item.displayId || '').trim().replace(/^@/, ''),
        nickname: String(item.nickname || item.displayId || '').trim(),
        followers: Number(item.followers || 0),
        following: Number(item.following || 0),
        viewers: Number(item.viewers || 0),
        coins: Math.max(Number(item.coins || 0), Number(item.todayDiamonds || 0)),
        todayDiamonds: Math.max(0, Number(item.todayDiamonds ?? item.coins ?? 0)),
        todayEarnings: Math.max(0, Number(item.todayEarnings || 0)),
        todayRevenue: Math.max(0, Number(item.todayRevenue || 0)),
        country: String(store.config.pcCountryCode || item.country || '').toUpperCase().slice(0, 4),
        region: store.config.region || DEFAULT_COLLECT_REGION,
        source: String(item.source || 'TikLeap 采集页'),
        streamType: String(item.streamType || ''),
      };
      if (!isValidTikTokHandle(normalized.displayId)) continue;
      const key = normalized.displayId.toLowerCase();
      const prev = liveDedupMap.get(key) as typeof normalized | undefined;
      if (!prev) {
        liveDedupMap.set(key, normalized);
      } else {
        liveDedupMap.set(key, {
          ...prev,
          nickname: normalized.nickname || prev.nickname,
          followers: Math.max(prev.followers, normalized.followers),
          following: Math.max(prev.following, normalized.following),
          viewers: Math.max(prev.viewers, normalized.viewers),
          coins: Math.max(prev.coins, normalized.coins),
          todayDiamonds: Math.max(prev.todayDiamonds, normalized.todayDiamonds),
          todayEarnings: Math.max(prev.todayEarnings, normalized.todayEarnings),
          todayRevenue: Math.max(prev.todayRevenue, normalized.todayRevenue),
          source: normalized.source || prev.source,
        });
      }
    }
    const validHandles = Array.from(liveDedupMap.values()) as Array<{
      displayId: string;
      nickname: string;
      followers: number;
      following: number;
      viewers: number;
      coins: number;
      todayDiamonds: number;
      todayEarnings: number;
      todayRevenue: number;
      country: string;
      region: string;
      source: string;
      streamType: string;
    }>;

    const cleaned = validHandles.filter((x) => x.coins >= minCoins);
    const filteredOutByCoins = validHandles.length - cleaned.length;

    const result = ingestRealStreamers(cleaned, { skipFilters: true });
    externalBridgeState.liveIngestedCount += result.created;

    res.json({
      ok: true,
      parityMatched: true,
      queueFrozen: false,
      minCoins,
      receivedCount: validHandles.length,
      filteredOutByCoins,
      ...result,
      totalStreamersCount: store.streamers.length,
    });
  });

  app.post('/api/external-bridge/ingest-backstage', (req: Request, res: Response) => {
    const out = processBackstageIngestPayload((req.body || {}) as Record<string, unknown>);
    res.status(out.httpStatus).json(out.payload);
  });

  // POST /api/browser/:slot/relaunch - Self-healing browser slot or full kernel relaunch
  app.post('/api/browser/:slot/relaunch', async (req: Request, res: Response) => {
    try {
      const rawSlot = String(req.params.slot || '').trim();
      const target: BrowserSlot | 'all' =
        rawSlot === 'all' ? 'all' : rawSlot === 'backstage' ? 'backstage' : 'tt-live';
      browserWarmStarted = true;
      const result = await browserEngine.relaunchSlot(target);
      res.json({
        ok: result.ok,
        slot: target,
        health: result.health,
        browsers: {
          'tt-live': browserEngine.getSlotMeta('tt-live'),
          backstage: browserEngine.getSlotMeta('backstage'),
        },
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '重启外置浏览器连接失败',
      });
    }
  });

  // POST /api/collector/reset - Full system wipe & clean re-initialization (streamers, queue, stats, exports, assignments, logs, staff accounts)
  app.post('/api/collector/reset', (req: Request, res: Response) => {
    try {
      const authHeader = String(req.headers.authorization || '');
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

      if (APP_EDITION !== 'collector' && dispatchDb) {
        if (!bearerToken) {
          res.status(401).json({ error: '请先登录总管理后台后再执行全量重置' });
          return;
        }
        const user = dispatchDb.validateToken(bearerToken);
        if (!user || user.role !== 'admin') {
          res.status(403).json({ error: '仅总管理员可执行全量清空与重置操作' });
          return;
        }
      }

      if (pendingSaveTimer) {
        clearTimeout(pendingSaveTimer);
        pendingSaveTimer = null;
      }
      isCollectingActive = false;
      verifyQueue.length = 0;
      queuedSet.clear();
      bucketScraped = 0;
      bucketQualified = 0;
      bucketCreated = 0;

      store.streamers = [];
      store.speedHistory = [];
      store.verifyHistory = [];
      store.verifyLogs = [];
      store.exportFiles = [];
      store.config.minCoins = 0;
      store.config.maxCoins = 1000000;
      store.config.minFollowers = 0;
      store.config.tag = '';
      store.config.excludeShopping = true;
      store.config.autoVerify = true;
      store.config.verifyBatchSize = MAX_VERIFY_BATCH_SIZE;
      store.config.verifyIntervalSec = 5;
      store.config.ttLoggedIn = false;
      store.config.ttAccountHandle = '';
      store.config.backstageLoggedIn = false;
      store.config.backstageAgencyName = '';
      store.config.proxyMismatchBlocked = false;
      store.config.proxyMismatchReason = '';
      store.stats = {
        startedAtEpochMs: Date.now(),
        baseUptimeMinutes: 0,
        scrapedTotal: 0,
        qualifiedTotal: 0,
        updatedTotal: 0,
        createdTotal: 0,
        verifiedTotal: 0,
        availableTotal: 0,
        advancedAvailableTotal: 0,
      };

      externalBridgeState.lastActivityAtMs = 0;
      externalBridgeState.lastPageUrl = '';
      externalBridgeState.liveIngestedCount = 0;
      externalBridgeState.backstageVerifiedCount = 0;
      externalBridgeState.standardQualifiedCount = 0;
      externalBridgeState.advancedQualifiedCount = 0;
      externalBridgeState.bridgeProxyIp = '';
      externalBridgeState.bridgeCountryCode = '';
      externalBridgeState.bridgeLocationLabel = '';
      externalBridgeState.parityMatched = false;
      externalBridgeState.parityStatusText = '等待本地 Chrome 同步脚本接入';
      externalBridgeState.lastRejectReason = '';
      externalBridgeState.queueFrozen = false;
      externalBridgeState.freezeReason = '';
      externalBridgeState.frozenAtMs = 0;
      externalBridgeState.errorLogs = [];

      browserEngine.clearAutomationLogs();
      browserEngine.stopAutomationPipeline('系统已执行全量清零并重新初始化');

      // Wipe exports and cached browser sessions on disk
      if (fs.existsSync(EXPORTS_DIR)) {
        for (const f of fs.readdirSync(EXPORTS_DIR)) {
          try {
            fs.unlinkSync(path.join(EXPORTS_DIR, f));
          } catch {}
        }
      }
      const sessionsDir = path.join(DATA_DIR, 'sessions');
      if (fs.existsSync(sessionsDir)) {
        for (const f of fs.readdirSync(sessionsDir)) {
          try {
            fs.rmSync(path.join(sessionsDir, f), { recursive: true, force: true });
          } catch {}
        }
      }

      if (dispatchDb) {
        dispatchDb.fullResetAndReinitialize({
          keepSessionToken: bearerToken || undefined,
        });
      }

      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      saveStoreNow(store);

      res.json({
        ok: true,
        isCollecting: false,
        message: '已全量清空所有主播、分配池、分派流水及员工账号，系统已重新初始化',
        stats: store.stats,
        totalStreamersCount: 0,
        verifyQueueLength: 0,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '全量重置数据失败',
      });
    }
  });

  // PATCH /api/config
  app.patch('/api/config', async (req: Request, res: Response) => {
    const updates = req.body as Partial<CollectorConfig>;
    // 禁止通过配置覆盖内置代理禁用标志或手动篡改电脑定位地区
    const {
      proxyUrl: _ignoredProxy,
      proxyMode: _ignoredMode,
      builtInProxyDisabled: _ignoredDis,
      region: _ignoredRegion,
      verifyRegion: _ignoredVerifyRegion,
      pcCountryCode: _ignoredCountry,
      pcTimezone: _ignoredTz,
      lockPcLocation: _ignoredLock,
      ...safeUpdates
    } = updates;

    if (safeUpdates.minCoins !== undefined) {
      safeUpdates.minCoins = Math.max(0, Math.floor(Number(safeUpdates.minCoins) || 0));
    }

    store.config = {
      ...store.config,
      ...safeUpdates,
      proxyUrl: '',
      proxyMode: 'system_only',
      builtInProxyDisabled: true,
      lockPcLocation: true,
    };

    // Enforce minimum coins immediately across pending/non-qualified verification queue
    let purgedByCoinsCount = 0;
    if (store.config.minCoins > 0) {
      const removedIds = new Set<string>();
      store.streamers = store.streamers.filter((s) => {
        if (s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus)) {
          return true;
        }
        if (s.coins < store.config.minCoins) {
          removedIds.add(s.id);
          purgedByCoinsCount += 1;
          return false;
        }
        return true;
      });
      if (removedIds.size > 0) {
        for (const id of removedIds) {
          queuedSet.delete(id);
          const idx = verifyQueue.indexOf(id);
          if (idx !== -1) verifyQueue.splice(idx, 1);
        }
      }
    }

    saveStoreNow(store);

    browserEngine.setBackstageLoginConfig({
      username: store.config.backstageUsername || '',
      password: store.config.backstagePassword || '',
      clearCacheOnTaskStart: Boolean(store.config.clearCacheOnTaskStart),
    });

    // If autoVerify toggled ON, re-probe Backstage login and enqueue up to 30 pending streamers
    if (updates.autoVerify === true) {
      await browserEngine.refreshSlotAuthAndBroadcast('backstage').catch(() => {});
      if (store.config.backstageLoggedIn) {
        const pendingIds = store.streamers
          .filter(
            (s) =>
              (s.verifyStatus === 'pending' || s.verifyStatus === 'failed') &&
              s.coins >= (store.config.minCoins || 0)
          )
          .slice(0, MAX_VERIFY_BATCH_SIZE)
          .map((s) => s.id);
        enqueueStreamersForVerify(pendingIds);
      }
    }

    const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
    const telemetry = browserEngine.getTelemetrySummary();
    res.json({
      config: {
        ...store.config,
        systemProxyServer: telemetry.systemProxy?.displayLabel || store.config.systemProxyServer || '本机系统代理',
        systemProxyStatus: telemetry.connectivity?.statusLabel || store.config.systemProxyStatus || '待检测',
        systemProxyEgressIp: telemetry.connectivity?.egressIp || store.config.systemProxyEgressIp || '',
        disconnectCount: telemetry.disconnectCount,
        loginRetryCount: telemetry.loginRetryCount,
      },
      purgedByCoinsCount,
      totalStreamersCount: store.streamers.length,
      pendingVerifyCount: store.streamers.filter(
        (s) => s.verifyStatus === 'pending' || s.verifyStatus === 'failed' || s.verifyStatus === 'queuing'
      ).length,
      hourlyVerifyUsed,
      dailyVerifyUsed,
      verifyQueueLength: verifyQueue.length,
    });
  });

  app.post('/api/browser/:slot/clear-cache', async (req: Request, res: Response) => {
    const slot: BrowserSlot = req.params.slot === 'backstage' ? 'backstage' : 'tt-live';
    browserWarmStarted = true;
    const meta = await browserEngine.clearCache(slot);
    res.json({ meta, config: store.config });
  });

  app.post('/api/browser/:slot/save-session', async (req: Request, res: Response) => {
    const slot: BrowserSlot = req.params.slot === 'backstage' ? 'backstage' : 'tt-live';
    browserWarmStarted = true;
    const meta = await browserEngine.saveSessionNow(slot);
    res.json({ meta, config: store.config });
  });

  app.get('/api/browser/:slot/export-cookies', async (req: Request, res: Response) => {
    try {
      const slot: BrowserSlot = req.params.slot === 'backstage' ? 'backstage' : 'tt-live';
      browserWarmStarted = true;
      const cookies = await browserEngine.exportCookies(slot);
      res.json({ ok: true, slot, count: (cookies as unknown[]).length, cookies });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/browser/:slot/import-cookies', async (req: Request, res: Response) => {
    try {
      const slot: BrowserSlot = req.params.slot === 'backstage' ? 'backstage' : 'tt-live';
      browserWarmStarted = true;
      const payload = req.body?.cookies !== undefined ? req.body.cookies : (req.body?.rawCookies !== undefined ? req.body.rawCookies : req.body);
      const meta = await browserEngine.importCookies(slot, payload);
      res.json({ meta, config: store.config });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '导入 Cookie 失败' });
    }
  });

  // POST /api/collect/tick - Enters TikTok Live Square (/live) with PC-locked region & harvests streamers
  app.post('/api/collect/tick', async (req: Request, res: Response) => {
    try {
      browserWarmStarted = true;
      const autoScroll = req.body?.autoScroll !== false;
      const ensureLiveSquare = req.body?.ensureLiveSquare !== false;
      const knownHandles = new Set(store.streamers.map((s) => s.displayId.toLowerCase()));
      const discovered = await browserEngine.runRealTikTokScrapeStep({
        autoScroll,
        knownHandles,
        ensureLiveSquare,
      });

      const pipe = browserEngine.getPipelineStatus();
      const bsMeta = browserEngine.getSlotMeta('backstage');
      const kickedOffline = !bsMeta.isLoggedIn && (pipe.isPaused || (pipe.disconnectCount || 0) > 0);
      const updatedQuota = computeQuotaUsage(store.verifyLogs);
      res.json({
        discoveredCount: discovered.length,
        kickedOffline,
        pausedForRelogin: pipe.isPaused,
        pauseReason: pipe.pauseReason,
        stats: store.stats,
        speedHistory: store.speedHistory,
        verifyHistory: store.verifyHistory,
        hourlyVerifyUsed: updatedQuota.hourlyVerifyUsed,
        dailyVerifyUsed: updatedQuota.dailyVerifyUsed,
        verifyQueueLength: verifyQueue.length,
        totalStreamersCount: store.streamers.length,
        invitableStreamersCount: store.streamers.filter(
          (s) => s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus)
        ).length,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '采集执行异常',
      });
    }
  });

  // POST /api/verify - Batch-30 Guild Backstage Invitation Check trigger
  app.post('/api/verify', async (req: Request, res: Response) => {
    browserWarmStarted = true;
    browserEngine.resumeAutomationPipeline();
    const ids = (req.body?.ids as string[]) || [];
    await browserEngine.ensureStarted();
    const meta = await browserEngine.refreshSlotAuthAndBroadcast('backstage');
    store.config.backstageLoggedIn = meta.isLoggedIn;

    if (!meta.isLoggedIn) {
      res.status(400).json({
        error: '尚未识别到公会后台登录状态，请先在【公会后台页】登录公会账号后再执行批量邀请查询',
      });
      return;
    }

    const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
    if (hourlyVerifyUsed >= store.config.hourlyVerifyLimit) {
      res.status(429).json({
        error: `已达到最近1小时查验上限 (${store.config.hourlyVerifyLimit}人)，可在配置页调高上限`,
      });
      return;
    }
    if (dailyVerifyUsed >= store.config.dailyVerifyLimit) {
      res.status(429).json({
        error: `已达到最近1天查验上限 (${store.config.dailyVerifyLimit}人)，可在配置页调高上限`,
      });
      return;
    }

    const isForceReverify = Boolean(req.body?.reverify || req.body?.force);
    const scope = String(req.body?.scope || '').trim();

    let targetIds: string[] = [];
    if (ids.length > 0) {
      targetIds = ids;
    } else if (scope === 'all' || scope === 'reverify_all') {
      targetIds = store.streamers.map((s) => s.id);
    } else if (scope === 'unqualified') {
      targetIds = store.streamers
        .filter((s) => s.verifyStatus !== 'invitable' && s.verifyStatus !== 'advanced_invitable')
        .map((s) => s.id);
    } else {
      targetIds = store.streamers
        .filter((s) => s.verifyStatus === 'pending' || s.verifyStatus === 'failed')
        .slice(0, MAX_VERIFY_BATCH_SIZE)
        .map((s) => s.id);
      if (targetIds.length === 0 && isForceReverify) {
        // Fallback to non-qualified streamers for multi-round re-screening
        targetIds = store.streamers
          .filter((s) => !s.isQualifiedLocked && s.verifyStatus !== 'invitable' && s.verifyStatus !== 'advanced_invitable')
          .slice(0, MAX_VERIFY_BATCH_SIZE)
          .map((s) => s.id);
      }
    }

    if (targetIds.length === 0) {
      res.status(400).json({ error: '当前没有待查验或可重筛的主播记录，请先在列表中勾选或新增主播' });
      return;
    }

    const enqueued = enqueueStreamersForVerify(targetIds, ids.length > 0 || isForceReverify);
    res.json({
      ok: true,
      enqueuedCount: enqueued,
      verifyQueueLength: verifyQueue.length,
      message: `已将 ${enqueued} 个主播送入公会后台【邀请功能】批量查询队列（每次最多 30 个，合格主播自动写入分配中心）`,
    });
  });

  // POST /api/verify/reverify - 显式多次筛选 / 重新筛选接口
  app.post('/api/verify/reverify', async (req: Request, res: Response) => {
    browserWarmStarted = true;
    const ids = (req.body?.ids as string[]) || [];
    const scope = String(req.body?.scope || (ids.length > 0 ? 'selected' : 'unqualified')).trim();
    await browserEngine.ensureStarted();
    const meta = await browserEngine.refreshSlotAuthAndBroadcast('backstage');
    store.config.backstageLoggedIn = meta.isLoggedIn;

    let targetIds: string[] = [];
    if (ids.length > 0) {
      targetIds = ids;
    } else if (scope === 'all') {
      targetIds = store.streamers.map((s) => s.id);
    } else if (scope === 'unqualified') {
      targetIds = store.streamers
        .filter((s) => s.verifyStatus !== 'invitable' && s.verifyStatus !== 'advanced_invitable')
        .map((s) => s.id);
    } else {
      targetIds = store.streamers
        .filter((s) => s.verifyStatus === 'pending' || s.verifyStatus === 'failed')
        .map((s) => s.id);
    }

    if (targetIds.length === 0) {
      res.status(400).json({ error: '没有找到符合多轮重筛条件的主播记录' });
      return;
    }

    const enqueued = enqueueStreamersForVerify(targetIds, true);
    browserEngine.appendAutomationLog(
      'info',
      '多次筛选启动',
      `用户手动触发【多次筛选】，已将 ${enqueued} 位主播状态重置为排队中并加入后台批量查验队列`
    );
    res.json({
      ok: true,
      enqueuedCount: enqueued,
      verifyQueueLength: verifyQueue.length,
      message: `已成功将 ${enqueued} 位主播加入多次筛选队列，系统正自动批量查验！`,
    });
  });

  // POST /api/dispatch/bulk-push - 一键推送到分配中心公共池
  app.post('/api/dispatch/bulk-push', (req: Request, res: Response) => {
    if (!dispatchDb) {
      res.status(400).json({ error: '当前运行模式不是总控客户端模式(master)，无内置分配数据库' });
      return;
    }
    const ids = (req.body?.ids as string[]) || [];
    const scope = String(req.body?.scope || (ids.length > 0 ? 'selected' : 'qualified')).trim();
    const manualQualification = req.body?.qualification as ('invitable' | 'advanced_invitable' | undefined);

    let candidates: StreamerRecord[] = [];
    if (ids.length > 0) {
      const idSet = new Set(ids);
      candidates = store.streamers.filter((s) => idSet.has(s.id));
    } else if (scope === 'qualified') {
      candidates = store.streamers.filter(
        (s) => isQualifiedVerifyStatus(s.verifyStatus) || s.isQualifiedLocked
      );
    } else {
      candidates = store.streamers;
    }

    if (candidates.length === 0) {
      res.status(400).json({ error: '未找到符合推送到分配中心的主播数据（请先核验出可邀请主播或勾选主播）' });
      return;
    }

    let newlyAdded = 0;
    for (const c of candidates) {
      const q =
        manualQualification ||
        (c.verifyStatus === 'advanced_invitable' ? 'advanced_invitable' : 'invitable');

      // 锁定主播状态并写入分配数据库
      c.isQualifiedLocked = true;
      if (!isQualifiedVerifyStatus(c.verifyStatus)) {
        c.verifyStatus = q;
        c.verifyResult = `${q} · 可邀请`;
      }

      const ins = dispatchDb.ingestQualifiedStreamer({
        displayId: c.displayId,
        nickname: c.nickname || c.displayId,
        region: c.region,
        country: c.country,
        followers: c.followers,
        coins: Math.max(Number(c.coins || 0), Number(c.todayDiamonds || 0)),
        todayDiamonds: Number(c.todayDiamonds ?? c.coins ?? 0),
        todayEarnings: Number(c.todayEarnings || 0),
        todayRevenue: Number(c.todayRevenue || 0),
        sessions30d: c.sessions30d,
        hours30d: c.hours30d,
        verifyStatus: q,
        statusNote: c.statusNote || '手动/批量推送到分配中心公共池',
        inviteQualification: q,
      });
      if (ins) newlyAdded += 1;
    }

    store.stats.qualifiedTotal = store.streamers.filter((s) => s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus)).length;
    saveStoreNow(store);
    dispatchDb.checkpointWal();

    const overview = dispatchDb.getOverviewSummary();
    browserEngine.appendAutomationLog(
      'success',
      '同步分配中心',
      `已批量同步推送 ${candidates.length} 位主播至分配中心公海池（新增入库 ${newlyAdded} 位，公海待分配总数: ${overview.publicPoolAvailableCount}）`
    );

    res.json({
      ok: true,
      totalPushed: candidates.length,
      newlyAdded,
      overview,
      message: `已成功将 ${candidates.length} 位主播加入分配中心公海池（新增入库 ${newlyAdded} 位，当前公共池共有 ${overview.publicPoolAvailableCount} 位待分配主播）`,
    });
  });

  app.get('/api/verify/logs', (req: Request, res: Response) => {
    const limit = Math.min(300, Math.max(10, Number(req.query.limit) || 100));
    const statusFilter = String(req.query.status || '').trim();
    const list = statusFilter
      ? store.verifyLogs.filter((l) => l.verifyStatus === statusFilter)
      : store.verifyLogs;
    res.json({
      items: list.slice(0, limit),
      total: list.length,
      queueLength: verifyQueue.length,
    });
  });

  app.post('/api/verify/logs/clear', (_req: Request, res: Response) => {
    store.verifyLogs = [];
    saveStore(store);
    res.json({ ok: true });
  });

  app.get('/api/exports', (_req: Request, res: Response) => {
    res.json({ files: store.exportFiles });
  });

  app.post('/api/exports/generate', (req: Request, res: Response) => {
    const scope: 'all' | 'invitable' =
      req.body?.scope === 'invitable' ? 'invitable' : 'all';

    const rowsSource =
      scope === 'invitable'
        ? store.streamers.filter(
            (s) => s.isQualifiedLocked || isQualifiedVerifyStatus(s.verifyStatus)
          )
        : store.streamers;

    if (rowsSource.length === 0) {
      res.status(400).json({
        error:
          scope === 'invitable'
            ? '当前暂无核验合格（可邀请 / 进阶邀请）的主播可供导出'
            : '当前暂无已采集的主播数据可供导出',
      });
      return;
    }

    const headers = [
      '主播ID',
      '昵称',
      '粉丝数',
      '金币',
      '采集时间',
      '核验状态',
      '状态备注',
    ];

    const csvLines = rowsSource.map((s) => [
      s.displayId,
      s.nickname || s.displayId,
      s.followers,
      s.coins,
      formatFullDateTime(s.createdAtMs),
      formatVerifyStatusExportCell(s.verifyStatus),
      s.statusNote || '',
    ]);

    const csvContent =
      '\uFEFF' +
      [headers, ...csvLines]
        .map((row) =>
          row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')
        )
        .join('\r\n');

    if (!fs.existsSync(EXPORTS_DIR)) {
      fs.mkdirSync(EXPORTS_DIR, { recursive: true });
    }

    const now = Date.now();
    const d = new Date(now);
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(
      d.getHours()
    )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    const prefix = scope === 'invitable' ? 'qualified_invitable' : 'all_streamers';
    const filename = `${prefix}_${stamp}_${rowsSource.length}.csv`;
    const fullPath = path.join(EXPORTS_DIR, filename);

    fs.writeFileSync(fullPath, csvContent, 'utf-8');
    const sizeBytes = Buffer.byteLength(csvContent, 'utf-8');

    const record: ExportFileRecord = {
      id: `exp-${now}`,
      filename,
      scope,
      scopeLabel: scope === 'invitable' ? '可邀请 + 进阶邀请合格主播' : '全量采集主播',
      rowCount: rowsSource.length,
      sizeBytes,
      createdAt: formatFullDateTime(now),
      downloadUrl: `/api/exports/download/${encodeURIComponent(filename)}`,
    };

    store.exportFiles.unshift(record);
    if (store.exportFiles.length > 30) {
      const removed = store.exportFiles.pop();
      if (removed) {
        const oldPath = path.join(EXPORTS_DIR, removed.filename);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      }
    }
    saveStore(store);

    res.json({ file: record, files: store.exportFiles });
  });

  app.get('/api/streamers', (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50));
    const search = String(req.query.search || '').trim().toLowerCase();
    const region = String(req.query.region || '');
    const country = String(req.query.country || '');
    const source = String(req.query.source || '');
    const streamType = String(req.query.streamType || '');
    const verifyStatus = String(req.query.verifyStatus || '');
    const onlyQualified = String(req.query.onlyQualified || '') === 'true';
    const sortBy = String(req.query.sortBy || 'updatedAtMs');
    const sortOrder = String(req.query.sortOrder || 'desc') === 'asc' ? 1 : -1;
    const onlySelectedIdsRaw = String(req.query.onlySelectedIds || '').trim();
    const selectedSet = onlySelectedIdsRaw
      ? new Set(onlySelectedIdsRaw.split(',').filter(Boolean))
      : null;

    const regionsSet = new Set<string>();
    const countriesSet = new Set<string>();
    const sourcesSet = new Set<string>();
    const streamTypesSet = new Set<string>();
    const verifyStatusesSet = new Set<string>();

    for (const s of store.streamers) {
      if (s.region) regionsSet.add(s.region);
      if (s.country) countriesSet.add(s.country);
      if (s.source) sourcesSet.add(s.source);
      streamTypesSet.add(s.streamType || '(未分类)');
      verifyStatusesSet.add(s.verifyStatus || 'pending');
    }

    const filtered = store.streamers.filter((item) => {
      if (
        onlyQualified &&
        !item.isQualifiedLocked &&
        !isQualifiedVerifyStatus(item.verifyStatus)
      ) {
        return false;
      }
      if (selectedSet && !selectedSet.has(item.id)) return false;
      if (
        search &&
        !item.displayId.toLowerCase().includes(search) &&
        !item.nickname.toLowerCase().includes(search) &&
        !(item.statusNote || '').toLowerCase().includes(search)
      ) {
        return false;
      }
      if (region && item.region !== region) return false;
      if (country && item.country !== country) return false;
      if (source && item.source !== source) return false;
      if (streamType) {
        if (streamType === '(未分类)' && item.streamType !== '') return false;
        if (streamType !== '(未分类)' && item.streamType !== streamType) return false;
      }
      if (verifyStatus && item.verifyStatus !== verifyStatus) return false;
      return true;
    });

    filtered.sort((a, b) => {
      const key = sortBy as keyof StreamerRecord;
      const va = a[key] ?? -1;
      const vb = b[key] ?? -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * sortOrder;
      }
      return String(va).localeCompare(String(vb)) * sortOrder;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    res.json({
      items,
      total,
      page: safePage,
      pageSize,
      totalPages,
      facets: {
        regions: Array.from(regionsSet).sort(),
        countries: Array.from(countriesSet).sort(),
        sources: Array.from(sourcesSet).sort(),
        streamTypes: Array.from(streamTypesSet).sort(),
        verifyStatuses: Array.from(verifyStatusesSet).sort(),
      },
    });
  });

  app.post('/api/streamers/import', (req: Request, res: Response) => {
    const rawHandles = (req.body?.handles as string[]) || [];
    const cleaned = Array.from(
      new Set(
        rawHandles
          .map((h) =>
            h
              .trim()
              .replace(/^https?:\/\/(www\.)?tiktok\.com\/@?/i, '')
              .replace(/\/.*$/, '')
              .replace(/^@/, '')
          )
          .filter(Boolean)
      )
    ).slice(0, 120);

    if (cleaned.length === 0) {
      res.status(400).json({ error: '请输入至少一个有效的 TikTok 主播用户名' });
      return;
    }

    const items: DiscoveredStreamerRaw[] = cleaned.map((displayId) => ({
      displayId,
      source: '手动导入',
    }));
    const ingestResult = ingestRealStreamers(items, { skipFilters: true });

    res.json({
      importedCount: ingestResult.created + ingestResult.updated,
      stats: store.stats,
      verifyQueueLength: verifyQueue.length,
      totalStreamersCount: store.streamers.length,
    });
  });

  app.post('/api/streamers/delete', (req: Request, res: Response) => {
    const ids = new Set((req.body?.ids as string[]) || []);
    const before = store.streamers.length;
    store.streamers = store.streamers.filter((s) => !ids.has(s.id));
    const removed = before - store.streamers.length;
    saveStoreNow(store);
    res.json({
      removed,
      totalStreamersCount: store.streamers.length,
    });
  });

  app.post('/api/software/update', (_req: Request, res: Response) => {
    store.config.installedVersion = store.config.latestVersion;
    saveStore(store);
    res.json({
      installedVersion: store.config.installedVersion,
      latestVersion: store.config.latestVersion,
    });
  });

  app.post('/api/history/manage', (req: Request, res: Response) => {
    const target = String(req.body?.target || '');
    const action = String(req.body?.action || '');
    const cutoff = Date.now() - 24 * 3600 * 1000;

    if (target === 'speed') {
      if (action === 'prune-1d') {
        store.speedHistory = store.speedHistory.filter((p) => p.timestampMs >= cutoff);
      } else if (action === 'clear-all') {
        store.speedHistory = [];
      }
    } else if (target === 'verify') {
      if (action === 'prune-1d') {
        store.verifyHistory = store.verifyHistory.filter((p) => p.timestampMs >= cutoff);
      } else if (action === 'clear-all') {
        store.verifyHistory = [];
      }
    }

    saveStore(store);
    const { hourlyVerifyUsed, dailyVerifyUsed } = computeQuotaUsage(store.verifyLogs);
    res.json({
      speedHistory: store.speedHistory,
      verifyHistory: store.verifyHistory,
      hourlyVerifyUsed,
      dailyVerifyUsed,
    });
  });

  const distPath = path.join(APP_ROOT_DIR, 'dist');
  let viteAttached = false;
  if (process.env.NODE_ENV !== 'production') {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
      viteAttached = true;
    } catch {
      if (!fs.existsSync(path.join(distPath, 'index.html'))) {
        throw new Error('Vite dev server unavailable and prebuilt dist/index.html missing');
      }
    }
  }
  if (!viteAttached) {
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!fs.existsSync(indexHtmlPath)) {
        res
          .status(500)
          .type('html')
          .send(
            `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>前端资源缺失</title></head><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;"><h2>金狮TikTok采集系统 · 页面资源缺失</h2><p>未在安装目录找到 dist/index.html：<code>${indexHtmlPath}</code></p><p>请重新安装最新版安装包或导出诊断日志排查。</p></body></html>`
          );
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  const PORT = Number(process.env.PORT) || (APP_EDITION === 'collector' ? 3010 : 3000);
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `\n[端口占用提醒] 端口 ${PORT} 已被占用！可能原因：\n` +
          `  1. 您已经开启了一个金狮客户端窗口，请直接打开浏览器访问 http://127.0.0.1:${PORT}\n` +
          `  2. 其他软件占用了 ${PORT} 端口，请关闭冲突程序后重新启动。\n`
      );
      process.exit(1);
    }
    console.error('[服务启动异常]', err);
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[${APP_EDITION === 'collector' ? '金狮采集器独立版' : '金狮总控台管理后台'}] 已启动: http://127.0.0.1:${PORT}`
    );
    if (APP_EDITION === 'master') {
      const nets = os.networkInterfaces();
      for (const list of Object.values(nets)) {
        if (!list) continue;
        for (const iface of list) {
          if (iface.family === 'IPv4' && !iface.internal) {
            console.log(`  -> 员工手机网页端局域网入口: http://${iface.address}:${PORT}/staff`);
          }
        }
      }
    }

    if (process.env.GL_DESKTOP_PACKAGED !== '1') {
      setTimeout(() => {
        syncInstallersToDisk(APP_ROOT_DIR, store.config.installedVersion);
      }, 100);
    }
  });

  // 定时将 SQLite WAL 刷盘并执行订阅到期与提醒扫描
  setInterval(() => {
    dispatchDb?.checkpointWal();
    saasDb?.checkpointWal();
  }, 30000);

  setInterval(() => {
    try {
      saasDb?.runExpiryAndReminderSweep();
    } catch {
      // ignore sweep errors
    }
  }, 60000);

  let flushingShutdown = false;
  const flushAllDataBeforeExit = async (signal?: string) => {
    if (flushingShutdown) return;
    flushingShutdown = true;
    try {
      saveStoreNow(store);
      dispatchDb?.checkpointWal();
      saasDb?.checkpointWal();
      await browserEngine.saveAllSessionsNow();
    } catch {
      // ignore flush errors during exit
    }
    if (signal) {
      process.exit(0);
    }
  };
  const redactServerLog = (text: string): string =>
    text
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
      .replace(/("(?:password|token|accessToken|agentToken|secret|cookie)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');

  process.on('SIGINT', () => void flushAllDataBeforeExit('SIGINT'));
  process.on('SIGTERM', () => void flushAllDataBeforeExit('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
    console.error('[server:unhandledRejection]', redactServerLog(msg).slice(0, 2000));
  });
  process.on('uncaughtException', (err) => {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    console.error('[server:uncaughtException]', redactServerLog(msg).slice(0, 2000));
  });
  process.on('beforeExit', () => {
    saveStoreNow(store);
    dispatchDb?.checkpointWal();
    saasDb?.checkpointWal();
  });

  // 启动金狮采集桥接 WebSocket 服务 ws://127.0.0.1:19999（若本地已有独立桥接占用则静默降级）
  const BRIDGE_WS_PORT = Number(process.env.GOLDENLION_BRIDGE_WS_PORT || 19999);
  try {
    const bridgeWss = new WebSocketServer({ host: '127.0.0.1', port: BRIDGE_WS_PORT });
    bridgeWss.on('error', (err) => {
      console.warn(`[金狮采集桥接 WS] 端口 ${BRIDGE_WS_PORT} 未绑定 (${err.message})，将使用控制台 HTTP/中继通道`);
    });
    bridgeWss.on('listening', () => {
      console.log(`[金狮采集桥接 WS] 已监听 ws://127.0.0.1:${BRIDGE_WS_PORT}`);
    });
    bridgeWss.on('connection', (ws: WebSocket) => {
      externalBridgeState.lastActivityAtMs = Date.now();
      const sendJson = (obj: unknown) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(obj));
        }
      };
      sendJson({
        type: 'welcome',
        ...getPendingBatchPayload(30),
      });

      ws.on('message', (rawBuf) => {
        try {
          const msg = JSON.parse(rawBuf.toString('utf8')) as Record<string, unknown>;
          const reqId = msg.reqId;
          const msgType = String(msg.type || '').trim();
          externalBridgeState.lastActivityAtMs = Date.now();

          if (msgType === 'hello' || msgType === 'ping' || msgType === 'heartbeat') {
            const parity = evaluateExternalBridgeParity({
              proxyCountry: String(msg.proxyCountry || ''),
              proxyIp: String(msg.proxyIp || ''),
              proxyCity: String(msg.proxyCity || ''),
              tiktokRegionHint: String(msg.tiktokRegionHint || ''),
            });
            sendJson({
              type: 'pong',
              reqId,
              ok: parity.ok,
              parityMatched: parity.parityMatched,
              reason: parity.reason,
              isCollecting: isCollectingActive,
              queueFrozen: externalBridgeState.queueFrozen,
              freezeReason: externalBridgeState.freezeReason,
              minCoins: Math.max(0, Number(store.config.minCoins) || 0),
            });
            return;
          }

          if (msgType === 'pull_batch' || msgType === 'get_pending_batch') {
            const batch = getPendingBatchPayload(Number(msg.limit) || 30);
            sendJson({
              type: 'batch_queue',
              reqId,
              ...batch,
            });
            return;
          }

          if (msgType === 'backstage_result' || msgType === 'ingest_backstage') {
            const out = processBackstageIngestPayload(msg);
            sendJson({
              type: 'backstage_ack',
              reqId,
              ...out.payload,
            });
            return;
          }

          if (msgType === 'verify_dispatch_entry') {
            const rawHandles = Array.isArray(msg.handles)
              ? (msg.handles as unknown[]).map((h) => String(h || '').trim().replace(/^@/, '')).filter(Boolean)
              : [];
            const verifyRes = verifyDispatchHandlesEntered(rawHandles);
            sendJson({
              type: 'verify_dispatch_ack',
              reqId,
              ok: true,
              ...verifyRes,
            });
            return;
          }

          if (msgType === 'freeze_alert') {
            const category = String(msg.category || 'risk_alert').trim();
            const message = String(msg.message || '脚本检测到异常，已冻结队列并暂停采集').trim();
            freezeBridgeQueue(category, message);
            sendJson({
              type: 'freeze_ack',
              reqId,
              ok: true,
              queueFrozen: true,
              freezeReason: externalBridgeState.freezeReason,
            });
            return;
          }
        } catch {}
      });
    });
  } catch {}
}

startServer();
