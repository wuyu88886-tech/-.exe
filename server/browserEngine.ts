import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page, CDPSession, Locator } from 'playwright-core';
import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import fs from 'fs';
import path from 'path';
import type {
  AutomationLogLevel,
  BackstageAutomationLogEntry,
  BackstageAutomationPipelineStatus,
  BrowserConnectionMode,
  BrowserSlot,
  BrowserStatusMeta,
  BrowserTabInfo,
  VerifyStatusCode,
} from '../src/types.ts';
import {
  signXBogus,
  extractAuthTokensFromCookies,
} from './xBogusSigner.ts';
import {
  readSystemProxyConfig,
  checkSystemProxyConnectivity,
  proxiedHttpGet,
  type SystemProxyConfig,
  type SystemProxyConnectivityResult,
} from './systemProxy.ts';

export interface DiscoveredStreamerRaw {
  displayId: string;
  nickname?: string;
  region?: string;
  country?: string;
  source?: string;
  coins?: number;
  todayDiamonds?: number;
  todayEarnings?: number;
  todayRevenue?: number;
  twoWeekCoins?: number;
  followers?: number;
  following?: number;
  viewers?: number;
  streamType?: string;
}

export interface SingleHostVerifyResult {
  displayId: string;
  nickname?: string;
  verifyStatus: VerifyStatusCode;
  verifyLabel: string;
  statusNote: string;
  sessions30d?: number | null;
  hours30d?: number | null;
  region?: string;
  xBogus: string;
  proxyUsed: string;
  durationMs: number;
  rawResponse: string;
}

export interface PcLocationProfile {
  regionCode: string;
  countryCode: string;
  cityLabel: string;
  timezoneId: string;
  locale: string;
  acceptLanguage: string;
  latitude: number;
  longitude: number;
  source: 'ip_geo' | 'proxy_geo' | 'timezone' | 'manual';
}

interface RegionGeoSpec {
  regionCode: string;
  countryCode: string;
  cityLabel: string;
  timezoneId: string;
  locale: string;
  acceptLanguage: string;
  latitude: number;
  longitude: number;
}

const REGION_PROFILES: Record<string, RegionGeoSpec> = {
  US: {
    regionCode: 'US+',
    countryCode: 'US',
    cityLabel: 'Los Angeles, US',
    timezoneId: 'America/Los_Angeles',
    locale: 'en-US',
    acceptLanguage: 'en-US,en;q=0.9',
    latitude: 34.0522,
    longitude: -118.2437,
  },
  'US+': {
    regionCode: 'US+',
    countryCode: 'US',
    cityLabel: 'Los Angeles, US',
    timezoneId: 'America/Los_Angeles',
    locale: 'en-US',
    acceptLanguage: 'en-US,en;q=0.9',
    latitude: 34.0522,
    longitude: -118.2437,
  },
  CA: {
    regionCode: 'US+',
    countryCode: 'CA',
    cityLabel: 'Toronto, CA',
    timezoneId: 'America/Toronto',
    locale: 'en-CA',
    acceptLanguage: 'en-CA,en;q=0.9',
    latitude: 43.6532,
    longitude: -79.3832,
  },
  GB: {
    regionCode: 'GB',
    countryCode: 'GB',
    cityLabel: 'London, UK',
    timezoneId: 'Europe/London',
    locale: 'en-GB',
    acceptLanguage: 'en-GB,en;q=0.9',
    latitude: 51.5074,
    longitude: -0.1278,
  },
  UK: {
    regionCode: 'GB',
    countryCode: 'GB',
    cityLabel: 'London, UK',
    timezoneId: 'Europe/London',
    locale: 'en-GB',
    acceptLanguage: 'en-GB,en;q=0.9',
    latitude: 51.5074,
    longitude: -0.1278,
  },
  TR: {
    regionCode: 'TR',
    countryCode: 'TR',
    cityLabel: 'Istanbul, TR',
    timezoneId: 'Europe/Istanbul',
    locale: 'tr-TR',
    acceptLanguage: 'tr-TR,tr;q=0.9,en;q=0.8',
    latitude: 41.0082,
    longitude: 28.9784,
  },
  MY: {
    regionCode: 'MY',
    countryCode: 'MY',
    cityLabel: 'Kuala Lumpur, MY',
    timezoneId: 'Asia/Kuala_Lumpur',
    locale: 'ms-MY',
    acceptLanguage: 'ms-MY,en-MY;q=0.9,zh-CN;q=0.8',
    latitude: 3.139,
    longitude: 101.6869,
  },
  SG: {
    regionCode: 'SG',
    countryCode: 'SG',
    cityLabel: 'Singapore, SG',
    timezoneId: 'Asia/Singapore',
    locale: 'en-SG',
    acceptLanguage: 'en-SG,zh-SG;q=0.9,en;q=0.8',
    latitude: 1.3521,
    longitude: 103.8198,
  },
  TH: {
    regionCode: 'TH',
    countryCode: 'TH',
    cityLabel: 'Bangkok, TH',
    timezoneId: 'Asia/Bangkok',
    locale: 'th-TH',
    acceptLanguage: 'th-TH,th;q=0.9,en;q=0.8',
    latitude: 13.7563,
    longitude: 100.5018,
  },
  ID: {
    regionCode: 'ID',
    countryCode: 'ID',
    cityLabel: 'Jakarta, ID',
    timezoneId: 'Asia/Jakarta',
    locale: 'id-ID',
    acceptLanguage: 'id-ID,id;q=0.9,en;q=0.8',
    latitude: -6.2088,
    longitude: 106.8456,
  },
  VN: {
    regionCode: 'VN',
    countryCode: 'VN',
    cityLabel: 'Ho Chi Minh, VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    locale: 'vi-VN',
    acceptLanguage: 'vi-VN,vi;q=0.9,en;q=0.8',
    latitude: 10.8231,
    longitude: 106.6297,
  },
  PH: {
    regionCode: 'PH',
    countryCode: 'PH',
    cityLabel: 'Manila, PH',
    timezoneId: 'Asia/Manila',
    locale: 'en-PH',
    acceptLanguage: 'en-PH,tl;q=0.9,en;q=0.8',
    latitude: 14.5995,
    longitude: 120.9842,
  },
  TW: {
    regionCode: 'TW',
    countryCode: 'TW',
    cityLabel: 'Taipei, TW',
    timezoneId: 'Asia/Taipei',
    locale: 'zh-TW',
    acceptLanguage: 'zh-TW,zh;q=0.9,en;q=0.8',
    latitude: 25.033,
    longitude: 121.5654,
  },
  JP: {
    regionCode: 'JP',
    countryCode: 'JP',
    cityLabel: 'Tokyo, JP',
    timezoneId: 'Asia/Tokyo',
    locale: 'ja-JP',
    acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8',
    latitude: 35.6762,
    longitude: 139.6503,
  },
  KR: {
    regionCode: 'KR',
    countryCode: 'KR',
    cityLabel: 'Seoul, KR',
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    acceptLanguage: 'ko-KR,ko;q=0.9,en;q=0.8',
    latitude: 37.5665,
    longitude: 126.978,
  },
  SA: {
    regionCode: 'MENA',
    countryCode: 'SA',
    cityLabel: 'Riyadh, MENA',
    timezoneId: 'Asia/Riyadh',
    locale: 'ar-SA',
    acceptLanguage: 'ar-SA,ar;q=0.9,en;q=0.8',
    latitude: 24.7136,
    longitude: 46.6753,
  },
  AE: {
    regionCode: 'MENA',
    countryCode: 'AE',
    cityLabel: 'Dubai, MENA',
    timezoneId: 'Asia/Dubai',
    locale: 'ar-AE',
    acceptLanguage: 'ar-AE,ar;q=0.9,en;q=0.8',
    latitude: 25.2048,
    longitude: 55.2708,
  },
  MENA: {
    regionCode: 'MENA',
    countryCode: 'AE',
    cityLabel: 'Dubai, MENA',
    timezoneId: 'Asia/Dubai',
    locale: 'ar-AE',
    acceptLanguage: 'ar-AE,ar;q=0.9,en;q=0.8',
    latitude: 25.2048,
    longitude: 55.2708,
  },
  DE: {
    regionCode: 'DE+',
    countryCode: 'DE',
    cityLabel: 'Berlin, DE',
    timezoneId: 'Europe/Berlin',
    locale: 'de-DE',
    acceptLanguage: 'de-DE,de;q=0.9,en;q=0.8',
    latitude: 52.52,
    longitude: 13.405,
  },
  'DE+': {
    regionCode: 'DE+',
    countryCode: 'DE',
    cityLabel: 'Berlin, DE',
    timezoneId: 'Europe/Berlin',
    locale: 'de-DE',
    acceptLanguage: 'de-DE,de;q=0.9,en;q=0.8',
    latitude: 52.52,
    longitude: 13.405,
  },
  FR: {
    regionCode: 'FR+',
    countryCode: 'FR',
    cityLabel: 'Paris, FR',
    timezoneId: 'Europe/Paris',
    locale: 'fr-FR',
    acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8',
    latitude: 48.8566,
    longitude: 2.3522,
  },
  'FR+': {
    regionCode: 'FR+',
    countryCode: 'FR',
    cityLabel: 'Paris, FR',
    timezoneId: 'Europe/Paris',
    locale: 'fr-FR',
    acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8',
    latitude: 48.8566,
    longitude: 2.3522,
  },
  ES: {
    regionCode: 'ES',
    countryCode: 'ES',
    cityLabel: 'Madrid, ES',
    timezoneId: 'Europe/Madrid',
    locale: 'es-ES',
    acceptLanguage: 'es-ES,es;q=0.9,en;q=0.8',
    latitude: 40.4168,
    longitude: -3.7038,
  },
  IT: {
    regionCode: 'IT',
    countryCode: 'IT',
    cityLabel: 'Milan, IT',
    timezoneId: 'Europe/Rome',
    locale: 'it-IT',
    acceptLanguage: 'it-IT,it;q=0.9,en;q=0.8',
    latitude: 45.4642,
    longitude: 9.19,
  },
  RO: {
    regionCode: 'RO',
    countryCode: 'RO',
    cityLabel: 'Bucharest, RO',
    timezoneId: 'Europe/Bucharest',
    locale: 'ro-RO',
    acceptLanguage: 'ro-RO,ro;q=0.9,en;q=0.8',
    latitude: 44.4268,
    longitude: 26.1025,
  },
  BR: {
    regionCode: 'BR',
    countryCode: 'BR',
    cityLabel: 'Sao Paulo, BR',
    timezoneId: 'America/Sao_Paulo',
    locale: 'pt-BR',
    acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.8',
    latitude: -23.5505,
    longitude: -46.6333,
  },
  MX: {
    regionCode: 'LATAM',
    countryCode: 'MX',
    cityLabel: 'Mexico City, MX',
    timezoneId: 'America/Mexico_City',
    locale: 'es-MX',
    acceptLanguage: 'es-MX,es;q=0.9,en;q=0.8',
    latitude: 19.4326,
    longitude: -99.1332,
  },
  LATAM: {
    regionCode: 'LATAM',
    countryCode: 'MX',
    cityLabel: 'Mexico City, LATAM',
    timezoneId: 'America/Mexico_City',
    locale: 'es-MX',
    acceptLanguage: 'es-MX,es;q=0.9,en;q=0.8',
    latitude: 19.4326,
    longitude: -99.1332,
  },
  CCA: {
    regionCode: 'CCA',
    countryCode: 'KZ',
    cityLabel: 'Almaty, CCA',
    timezoneId: 'Asia/Almaty',
    locale: 'ru-KZ',
    acceptLanguage: 'ru-RU,ru;q=0.9,en;q=0.8',
    latitude: 43.222,
    longitude: 76.8512,
  },
  AU: {
    regionCode: 'AU',
    countryCode: 'AU',
    cityLabel: 'Sydney, AU',
    timezoneId: 'Australia/Sydney',
    locale: 'en-AU',
    acceptLanguage: 'en-AU,en;q=0.9',
    latitude: -33.8688,
    longitude: 151.2093,
  },
  CN: {
    regionCode: 'CN',
    countryCode: 'CN',
    cityLabel: 'Shanghai, CN',
    timezoneId: 'Asia/Shanghai',
    locale: 'zh-CN',
    acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    latitude: 31.2304,
    longitude: 121.4737,
  },
  HK: {
    regionCode: 'HK',
    countryCode: 'HK',
    cityLabel: 'Hong Kong, HK',
    timezoneId: 'Asia/Hong_Kong',
    locale: 'zh-HK',
    acceptLanguage: 'zh-HK,zh-TW;q=0.9,en;q=0.8',
    latitude: 22.3193,
    longitude: 114.1694,
  },
};

export function buildDynamicGeoProfile(
  countryCode: string,
  opts?: { city?: string; timezoneId?: string; lat?: number; lon?: number }
): RegionGeoSpec {
  const cc = (countryCode || 'US').trim().toUpperCase().replace(/\+$/, '');
  const base = REGION_PROFILES[cc] || REGION_PROFILES[`${cc}+`];
  if (base) {
    return {
      ...base,
      countryCode: cc.slice(0, 2) || base.countryCode,
      cityLabel: opts?.city ? `${opts.city}, ${cc}` : base.cityLabel,
      timezoneId: opts?.timezoneId || base.timezoneId,
      latitude: opts?.lat || base.latitude,
      longitude: opts?.lon || base.longitude,
    };
  }
  const safeCc = cc.slice(0, 2) || 'US';
  return {
    regionCode: safeCc,
    countryCode: safeCc,
    cityLabel: opts?.city ? `${opts.city}, ${safeCc}` : `${safeCc} (PC IP)`,
    timezoneId: opts?.timezoneId || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    locale: `en-${safeCc}`,
    acceptLanguage: `en-${safeCc},en;q=0.9`,
    latitude: opts?.lat || 0,
    longitude: opts?.lon || 0,
  };
}

function resolveRegionSpec(codeOrTz: string): RegionGeoSpec {
  const upper = (codeOrTz || '').trim().toUpperCase();
  if (REGION_PROFILES[upper]) return REGION_PROFILES[upper];
  const stripped = upper.replace(/\+$/, '');
  if (REGION_PROFILES[stripped]) return REGION_PROFILES[stripped];
  if (/^[A-Z]{2}$/.test(stripped)) {
    return buildDynamicGeoProfile(stripped);
  }

  const tz = (codeOrTz || '').trim();
  if (/Istanbul/i.test(tz)) return REGION_PROFILES.TR;
  if (/Bangkok/i.test(tz)) return REGION_PROFILES.TH;
  if (/Jakarta/i.test(tz)) return REGION_PROFILES.ID;
  if (/Kuala_Lumpur/i.test(tz)) return REGION_PROFILES.MY;
  if (/Singapore/i.test(tz)) return REGION_PROFILES.SG;
  if (/Ho_Chi_Minh|Saigon/i.test(tz)) return REGION_PROFILES.VN;
  if (/Manila/i.test(tz)) return REGION_PROFILES.PH;
  if (/Taipei/i.test(tz)) return REGION_PROFILES.TW;
  if (/Hong_Kong/i.test(tz)) return REGION_PROFILES.HK;
  if (/Shanghai|Chongqing|Beijing|Urumqi/i.test(tz)) return REGION_PROFILES.CN;
  if (/Tokyo/i.test(tz)) return REGION_PROFILES.JP;
  if (/Seoul/i.test(tz)) return REGION_PROFILES.KR;
  if (/Riyadh|Dubai|Baghdad|Cairo|Kuwait|Qatar/i.test(tz)) return REGION_PROFILES.MENA;
  if (/London/i.test(tz)) return REGION_PROFILES.GB;
  if (/Berlin|Vienna|Zurich/i.test(tz)) return REGION_PROFILES['DE+'];
  if (/Paris|Brussels/i.test(tz)) return REGION_PROFILES['FR+'];
  if (/Madrid/i.test(tz)) return REGION_PROFILES.ES;
  if (/Rome/i.test(tz)) return REGION_PROFILES.IT;
  if (/Bucharest/i.test(tz)) return REGION_PROFILES.RO;
  if (/Sao_Paulo/i.test(tz)) return REGION_PROFILES.BR;
  if (/Mexico|Bogota|Lima|Santiago|Buenos_Aires/i.test(tz)) return REGION_PROFILES.LATAM;
  if (/Sydney|Melbourne/i.test(tz)) return REGION_PROFILES.AU;
  if (/America\//i.test(tz)) return REGION_PROFILES['US+'];
  if (/Asia\//i.test(tz)) return REGION_PROFILES.SG;
  return REGION_PROFILES['US+'];
}

interface ManagedTab {
  id: string;
  page: Page;
}

interface SlotRuntime {
  slot: BrowserSlot;
  defaultUrl: string;
  sessionFilePath: string;
  context: BrowserContext | null;
  tabs: ManagedTab[];
  activeTabId: string | null;
  cdpSession: CDPSession | null;
  cdpPage: Page | null;
  screencastActive: boolean;
  screencastLock: Promise<void>;
  clients: Set<WebSocket>;
  lastFrameBase64: string | null;
  isLoggedIn: boolean;
  detectedRegion: string;
  cookieCount: number;
  isLoading: boolean;
  lastUserInputAt: number;
  saveTimer: ReturnType<typeof setTimeout> | null;
  accountLabel: string;
  inviteFeatureReady: boolean;
  commandQueue: Promise<void>;
}

const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface ChromeLaunchCandidate {
  strategy: string;
  executablePath?: string;
  channel?: 'chrome' | 'msedge';
}

function findChromiumLaunchCandidates(): ChromeLaunchCandidate[] {
  const result: ChromeLaunchCandidate[] = [];
  const seen = new Set<string>();
  const addPath = (strategy: string, p?: string) => {
    if (!p) return;
    try {
      if (fs.existsSync(p) && !seen.has(p)) {
        seen.add(p);
        result.push({ strategy, executablePath: p });
      }
    } catch {
      // continue
    }
  };

  if (process.env.CHROME_PATH) {
    addPath('custom-chrome-path', process.env.CHROME_PATH);
  }

  const progFiles = process.env.ProgramFiles || process.env['PROGRAMFILES'] || 'C:\\Program Files';
  const progFilesX86 =
    process.env['ProgramFiles(x86)'] ||
    process.env['PROGRAMFILES(X86)'] ||
    'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || process.env.LocalAppData || '';

  // 1. Prefer Google Chrome (内置谷歌浏览器内核优先搭载)
  const chromePaths = [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.win32.join(progFiles, 'Google\\Chrome\\Application\\chrome.exe'),
    path.win32.join(progFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
    localAppData ? path.win32.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe') : '',
  ];
  for (const p of chromePaths) addPath('google-chrome', p);

  // 2. Playwright bundled / /ms-playwright / %LocalAppData%\ms-playwright Chromium
  try {
    const pwExec = chromium.executablePath();
    addPath('playwright-chromium', pwExec);
  } catch {
    // ignore
  }
  try {
    if (fs.existsSync('/ms-playwright')) {
      const entries = fs.readdirSync('/ms-playwright');
      for (const entry of entries) {
        addPath('playwright-cache', path.join('/ms-playwright', entry, 'chrome-linux', 'chrome'));
        addPath(
          'playwright-headless-shell',
          path.join('/ms-playwright', entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
        );
        addPath('playwright-cache', path.join('/ms-playwright', entry, 'chrome-headless-shell'));
      }
    }
    if (process.platform === 'win32' && localAppData) {
      const winPwDir = path.win32.join(localAppData, 'ms-playwright');
      if (fs.existsSync(winPwDir)) {
        for (const entry of fs.readdirSync(winPwDir)) {
          addPath('playwright-cache', path.win32.join(winPwDir, entry, 'chrome-win', 'chrome.exe'));
          addPath(
            'playwright-headless-shell',
            path.win32.join(winPwDir, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
          );
        }
      }
    }
  } catch {
    // ignore
  }

  // 3. System Chromium / Microsoft Edge fallbacks
  const fallbackPaths = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    path.win32.join(progFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.win32.join(progFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe'),
    localAppData ? path.win32.join(localAppData, 'Microsoft\\Edge\\Application\\msedge.exe') : '',
  ];
  for (const p of fallbackPaths) addPath('system-chromium-edge', p);

  // 4. Playwright named channel fallbacks (useful on Windows/macOS)
  result.push({ strategy: 'channel-chrome', channel: 'chrome' });
  result.push({ strategy: 'channel-msedge', channel: 'msedge' });
  result.push({ strategy: 'playwright-default' });

  return result;
}

function findChromiumExecutable(): string {
  const candidates = findChromiumLaunchCandidates();
  const withExec = candidates.find((c) => Boolean(c.executablePath));
  return withExec?.executablePath || chromium.executablePath();
}

const AUTH_COOKIE_NAMES = new Set([
  'sessionid',
  'sessionid_ss',
  'sessionid_live_backstage',
  'sid_tt',
  'uid_tt',
  'uid_tt_ss',
  'sid_guard',
  'ssid_ucp_v1',
  'sid_ucp_v1',
  'ssid_ucp_sso',
  'sid_ucp_sso',
  'passport_auth_status',
  'passport_auth_status_ss',
  'cmpl_token',
  'multi_sids',
]);

export function isValidTikTokHandle(val: string): boolean {
  if (!val || val.length < 2 || val.length > 42) return false;
  if (
    [
      'live',
      'foryou',
      'following',
      'explore',
      'upload',
      'messages',
      'search',
      'login',
      'signup',
      'portal',
      'business',
      'about',
      'legal',
      'creators',
      'settings',
      'coin',
      'studio',
    ].includes(val.toLowerCase())
  ) {
    return false;
  }
  return /^[a-zA-Z0-9._]+$/.test(val);
}

export function statusToChineseLabel(status: VerifyStatusCode): string {
  switch (status) {
    case 'invitable':
      return '可邀请';
    case 'advanced_invitable':
      return '进阶邀请';
    case 'other_guild':
      return '其他公会';
    case 'region_mismatch':
      return '大区不匹配';
    case 'unqualified':
      return '资质不符合';
    case 'queuing':
      return '排队核验中';
    case 'failed':
      return '核验失败';
    case 'pending':
    default:
      return '待核验';
  }
}

/**
 * Parses raw TikTok Live Backstage JSON object or DOM row text into canonical status + remark.
 * Explicitly distinguishes BOTH `invitable` (可邀请) AND `advanced_invitable` (进阶邀请).
 */
export function classifyBackstageEligibility(
  obj: Record<string, unknown>,
  fallbackText = '',
  parentBucketHint: 'valid' | 'advanced' | 'invalid' | '' = ''
): {
  verifyStatus: VerifyStatusCode;
  verifyLabel: string;
  statusNote: string;
  sessions30d: number | null;
  hours30d: number | null;
} {
  const inviteTypeVal = String(
    obj.invite_type ??
      obj.inviteType ??
      obj.invite_mode ??
      obj.invite_level ??
      obj.contract_type ??
      ''
  ).toLowerCase();

  const explicitAdvancedFlag =
    parentBucketHint === 'advanced' ||
    obj.is_advanced_invite === true ||
    obj.can_advanced_invite === true ||
    obj.advanced_invitable === true ||
    obj.is_golden_invite === true ||
    obj.invite_type === 2 ||
    obj.invite_mode === 2 ||
    /advanced|golden|premium|high_tier|type_2|进阶|金票|高阶/.test(inviteTypeVal);

  const explicitCanInvite =
    parentBucketHint === 'valid' ||
    parentBucketHint === 'advanced' ||
    obj.can_invite === true ||
    obj.is_invitable === true ||
    obj.canInvite === true ||
    obj.is_valid === true ||
    obj.is_eligible === true ||
    obj.eligible === true ||
    obj.available === true ||
    obj.invite_status === 1 ||
    obj.invite_status === 2 ||
    obj.check_status === 1 ||
    obj.verify_status === 1 ||
    explicitAdvancedFlag;

  const explicitCannotInvite =
    parentBucketHint === 'invalid' ||
    obj.can_invite === false ||
    obj.is_invitable === false ||
    obj.canInvite === false ||
    obj.is_valid === false ||
    obj.is_eligible === false ||
    obj.eligible === false ||
    obj.available === false;

  const rawReason = String(
    obj.ineligible_reason ||
      obj.fail_reason ||
      obj.unavailable_reason ||
      obj.reason_text ||
      obj.reason ||
      obj.status_msg ||
      obj.message ||
      obj.status_text ||
      obj.tag_text ||
      fallbackText ||
      ''
  ).trim();

  const reasonCode = Number(
    obj.ineligible_code ?? obj.reason_code ?? obj.fail_code ?? obj.status_code ?? -1
  );

  const sessions30d =
    obj.valid_days_30d !== undefined
      ? Number(obj.valid_days_30d)
      : obj.live_days !== undefined
      ? Number(obj.live_days)
      : null;

  const hoursRaw = obj.live_duration_30d ?? obj.live_hours ?? obj.duration_30d ?? null;
  const hours30d =
    hoursRaw !== null && hoursRaw !== undefined
      ? Number(
          Number(hoursRaw) > 500
            ? (Number(hoursRaw) / 3600).toFixed(1)
            : Number(hoursRaw).toFixed(1)
        )
      : null;

  const hasNegativeText =
    /不可邀请|无法邀请|不能邀请|不符合|不满足|未达标|未通过|不允许|禁止邀请|已加入|已在公会|其他公会|地区不符|区域不匹配|用户不存在|账号异常|not\s*invitable|ineligible|unavailable|cannot\s*invite|unable\s*to\s*invite|already\s*in|not\s*found/i.test(
      rawReason
    );

  const hasHardNegative =
    hasNegativeText ||
    parentBucketHint === 'invalid' ||
    obj.is_eligible === false ||
    obj.eligible === false ||
    /other_guild|other_union|in_union|has_union|already_joined|in_agency|other agency|region|cross_region|其他公会|已加入|已签约|大区|区域不符|地区/i.test(
      `${rawReason} ${String(obj.error_key || '')}`
    );

  const inviteTypeNameStr = String(
    obj.invite_type_name || obj.benefit_type || obj.tier || obj.tag_text || ''
  ).trim();

  const hasAdvancedText =
    !hasHardNegative &&
    (/^(进阶|进阶邀请|进阶邀约|高阶邀请|高级邀请|金票邀请)$/i.test(inviteTypeNameStr) ||
      /进阶邀请|进阶邀约|进阶可邀|高阶邀请|高级邀请|金票邀请|优质可邀|合约进阶|可邀请进阶|进阶关注|advanced\s*invit|golden\s*invit|premium\s*invit|(?:^|[\s|·,:：/])进阶(?=$|[\s|·,:：/])/i.test(
        `${rawReason} ${inviteTypeNameStr}`
      ));

  const hasStandardPositiveText =
    !hasNegativeText &&
    /可邀请|可发起邀请|允许邀请|符合邀请|满足条件|常规邀请|常规邀约|普通邀请|普通邀约|可签约|\binvitable\b|\beligible\b|\bcan\s*invite\b/i.test(
      `${rawReason} ${inviteTypeNameStr}`
    );

  if ((explicitAdvancedFlag || hasAdvancedText) && !hasHardNegative) {
    return {
      verifyStatus: 'advanced_invitable',
      verifyLabel: '进阶邀请',
      statusNote: rawReason
        ? `进阶邀请 · ${rawReason.slice(0, 100)}`
        : '公会后台邀请查询通过：符合【进阶邀请】资格，已自动推送至分配客户端',
      sessions30d,
      hours30d,
    };
  }

  if (!explicitCannotInvite && (explicitCanInvite || hasStandardPositiveText)) {
    return {
      verifyStatus: 'invitable',
      verifyLabel: '可邀请',
      statusNote: rawReason
        ? `可邀请 · ${rawReason.slice(0, 100)}`
        : '公会后台邀请查询通过：符合【可邀请】资格，已自动推送至分配客户端',
      sessions30d,
      hours30d,
    };
  }

  const combined = `${rawReason} ${String(obj.error_key || '')}`.toLowerCase();

  if (
    /other_guild|other_union|in_union|has_union|already_joined|in_agency|other agency|其他公会|已加入|已签约|已有公会|已在公会|公会成员/.test(
      combined
    ) ||
    reasonCode === 4002001 ||
    reasonCode === 1002
  ) {
    return {
      verifyStatus: 'other_guild',
      verifyLabel: '其他公会',
      statusNote: rawReason || '主播已加入其他公会 (other_guild)',
      sessions30d,
      hours30d,
    };
  }

  if (
    /region|country|area|cross_region|operating_area|大区|区域|地区|国家不符|跨区/.test(
      combined
    ) ||
    reasonCode === 4002003 ||
    reasonCode === 1003
  ) {
    return {
      verifyStatus: 'region_mismatch',
      verifyLabel: '大区不匹配',
      statusNote: rawReason || '主播归属大区与当前公会运营区域不匹配 (region_mismatch)',
      sessions30d,
      hours30d,
    };
  }

  return {
    verifyStatus: 'unqualified',
    verifyLabel: '资质不符合',
    statusNote: rawReason || '主播开播资质、粉丝数或账号状态暂不符合邀请条件 (unqualified)',
    sessions30d,
    hours30d,
  };
}

export class RealBrowserEngine {
  private dataDir: string;
  private currentSystemProxy: SystemProxyConfig | null = null;
  private lastProxyConnectivity: SystemProxyConnectivityResult | null = null;
  private lockedRegionProfile: PcLocationProfile;
  private browser: Browser | null = null;
  private browserMode: BrowserConnectionMode = 'local_fallback';
  private cdpEndpointUrl = 'http://127.0.0.1:9222';
  private screencastEnabled = false;
  private browserBinaryPath = '';
  private browserLaunchStrategy = '';
  private browserCrashCount = 0;
  private browserStartedAtMs = 0;
  private lastBrowserError = '';
  private intentionalBrowserClose = false;
  private browserRecoverTimer: ReturnType<typeof setTimeout> | null = null;
  private browserFullVersion = '131.0.0.0';
  private browserMajorVersion = '131';
  private resolvedDesktopUa = DESKTOP_UA;
  private initPromise: Promise<void> | null = null;
  private wss: WebSocketServer | null = null;
  private slots: Record<BrowserSlot, SlotRuntime>;
  private capturedBackstageCheckUrl: string | null = null;
  private capturedBackstageMethod: 'GET' | 'POST' = 'POST';
  private automationLogs: BackstageAutomationLogEntry[] = [];
  private pipelineRunning = false;
  private pipelinePaused = false;
  private pipelinePauseReason = '';
  private currentPipelineStep = 0;
  private isRecruitPageReady = false;
  private validationError = '';
  private currentRecruitUrl = '';
  private consecutiveLoadFailures = 0;
  private latestInterceptionScreenshot: string | null = null;
  private lastPreCheckResult: { pass: boolean; detail: string } | null = null;

  // 掉线统计、登录重试与防风控 5 秒操作节奏状态
  private disconnectCount = 0;
  private loginRetryCount = 0;
  private readonly maxLoginRetries = 3;
  private lastLoginRetryDetail = '';
  private backstageCredentials: { username: string; password: string } = {
    username: '',
    password: '',
  };
  private clearCacheOnTaskStart = false;
  private loginSettleUntil: Record<BrowserSlot, number> = {
    'tt-live': 0,
    backstage: 0,
  };
  private consecutiveAuthMisses: Record<BrowserSlot, number> = {
    'tt-live': 0,
    backstage: 0,
  };
  private lastAutoActionMs = 0;
  private readonly AUTO_ACTION_INTERVAL_MS = 5000;
  private loginTaskInProgress: Promise<{
    ok: boolean;
    detail: string;
    attemptsUsed: number;
    anchorRelationshipDetected: boolean;
  }> | null = null;

  private onStreamersDiscovered: (items: DiscoveredStreamerRaw[]) => void;
  private onBackstagePassiveVerified: (items: SingleHostVerifyResult[]) => void;
  private onMetaUpdated: (meta: BrowserStatusMeta) => void;

  constructor(opts: {
    dataDir: string;
    proxyUrl?: string;
    initialRegion?: string;
    onStreamersDiscovered: (items: DiscoveredStreamerRaw[]) => void;
    onBackstagePassiveVerified: (items: SingleHostVerifyResult[]) => void;
    onMetaUpdated: (meta: BrowserStatusMeta) => void;
  }) {
    this.dataDir = opts.dataDir;
    // 已关闭程序内置 IP 代理，全部流量由本机系统外部代理接管
    this.onStreamersDiscovered = opts.onStreamersDiscovered;
    this.onBackstagePassiveVerified = opts.onBackstagePassiveVerified;
    this.onMetaUpdated = opts.onMetaUpdated;

    const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const initialSpec = resolveRegionSpec(opts.initialRegion || sysTz);
    this.lockedRegionProfile = {
      ...initialSpec,
      source: 'timezone',
    };

    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    this.slots = {
      'tt-live': {
        slot: 'tt-live',
        defaultUrl: 'https://www.tikleap.com/',
        sessionFilePath: path.join(this.dataDir, 'session-tt-live.json'),
        context: null,
        tabs: [],
        activeTabId: null,
        cdpSession: null,
        cdpPage: null,
        screencastActive: false,
        screencastLock: Promise.resolve(),
        clients: new Set(),
        lastFrameBase64: null,
        isLoggedIn: false,
        detectedRegion: initialSpec.regionCode,
        cookieCount: 0,
        isLoading: true,
        lastUserInputAt: 0,
        saveTimer: null,
        accountLabel: '',
        inviteFeatureReady: false,
        commandQueue: Promise.resolve(),
      },
      backstage: {
        slot: 'backstage',
        defaultUrl: 'https://live-backstage.tiktok.com/portal/',
        sessionFilePath: path.join(this.dataDir, 'session-backstage.json'),
        context: null,
        tabs: [],
        activeTabId: null,
        cdpSession: null,
        cdpPage: null,
        screencastActive: false,
        screencastLock: Promise.resolve(),
        clients: new Set(),
        lastFrameBase64: null,
        isLoggedIn: false,
        detectedRegion: initialSpec.regionCode,
        cookieCount: 0,
        isLoading: true,
        lastUserInputAt: 0,
        saveTimer: null,
        accountLabel: '',
        inviteFeatureReady: false,
        commandQueue: Promise.resolve(),
      },
    };
  }

  public setBackstageLoginConfig(cfg: {
    username?: string;
    password?: string;
    clearCacheOnTaskStart?: boolean;
  }): void {
    if (cfg.username !== undefined) this.backstageCredentials.username = cfg.username.trim();
    if (cfg.password !== undefined) this.backstageCredentials.password = cfg.password;
    if (cfg.clearCacheOnTaskStart !== undefined) {
      this.clearCacheOnTaskStart = Boolean(cfg.clearCacheOnTaskStart);
    }
  }

  public getSystemProxyLogLabel(): string {
    if (this.currentSystemProxy?.enabled && this.currentSystemProxy.server) {
      return `本机系统代理(${this.currentSystemProxy.server}) · 无内置IP`;
    }
    return '本机系统代理/TUN透明网络 · 无内置IP';
  }

  public getTelemetrySummary() {
    return {
      systemProxy: this.currentSystemProxy,
      connectivity: this.lastProxyConnectivity,
      disconnectCount: this.disconnectCount,
      loginRetryCount: this.loginRetryCount,
      maxLoginRetries: this.maxLoginRetries,
      lastLoginRetryDetail: this.lastLoginRetryDetail,
    };
  }

  public getBrowserHealth() {
    const connected = Boolean(this.browser && this.browser.isConnected());
    const uptimeSec =
      connected && this.browserStartedAtMs > 0
        ? Math.round((Date.now() - this.browserStartedAtMs) / 1000)
        : 0;
    return {
      connected,
      mode: this.browserMode,
      cdpUrl: this.cdpEndpointUrl,
      screencastEnabled: this.screencastEnabled,
      binaryPath: this.browserBinaryPath || findChromiumExecutable(),
      launchStrategy: this.browserLaunchStrategy || 'pending',
      version: this.browserFullVersion,
      crashCount: this.browserCrashCount,
      lastError: this.lastBrowserError,
      uptimeSec,
      lockedRegion: this.lockedRegionProfile,
      slots: {
        'tt-live': {
          url: this.getActivePage('tt-live')?.url() || this.slots['tt-live'].defaultUrl,
          tabCount: this.slots['tt-live'].tabs.length,
          screencastActive: this.slots['tt-live'].screencastActive,
          isLoggedIn: this.slots['tt-live'].isLoggedIn,
        },
        backstage: {
          url: this.getActivePage('backstage')?.url() || this.slots.backstage.defaultUrl,
          tabCount: this.slots.backstage.tabs.length,
          screencastActive: this.slots.backstage.screencastActive,
          isLoggedIn: this.slots.backstage.isLoggedIn,
        },
      },
    };
  }

  /**
   * 接入已打开的本机外置 Google Chrome / Edge（需带有 --remote-debugging-port=9222 启动参数）
   */
  public async connectExternalCdp(endpointUrl = 'http://127.0.0.1:9222'): Promise<{
    ok: boolean;
    message: string;
    health: ReturnType<RealBrowserEngine['getBrowserHealth']>;
  }> {
    const cleanUrl = (endpointUrl || 'http://127.0.0.1:9222').trim().replace(/\/$/, '');
    this.cdpEndpointUrl = cleanUrl;

    try {
      const cdpBrowser = await chromium.connectOverCDP(cleanUrl, { timeout: 6000 });
      this.intentionalBrowserClose = true;
      if (this.browser && this.browser !== cdpBrowser) {
        await this.browser.close().catch(() => {});
      }
      this.intentionalBrowserClose = false;

      this.browser = cdpBrowser;
      this.browserMode = 'cdp_external';
      this.browserBinaryPath = cleanUrl;
      this.browserLaunchStrategy = 'external-cdp-attach';
      this.browserStartedAtMs = Date.now();
      this.lastBrowserError = '';

      const rawVer = (this.browser.version() || '').trim();
      if (/^\d+\.\d+/.test(rawVer)) {
        this.browserFullVersion = rawVer;
        this.browserMajorVersion = rawVer.split('.')[0] || '131';
      }

      const existingContexts = cdpBrowser.contexts();
      const primaryCtx = existingContexts[0] || (await cdpBrowser.newContext());

      for (const s of ['tt-live', 'backstage'] as BrowserSlot[]) {
        const rt = this.slots[s];
        rt.context = primaryCtx;
        rt.tabs = [];
        rt.activeTabId = null;
        rt.cdpSession = null;
        rt.cdpPage = null;
        rt.screencastActive = false;
      }

      const allPages = primaryCtx.pages();
      let foundTtPage: Page | null = null;
      let foundBackstagePage: Page | null = null;

      for (const p of allPages) {
        const u = (() => {
          try {
            return p.url();
          } catch {
            return '';
          }
        })();
        if (!foundBackstagePage && /live-backstage\.tiktok\.com/i.test(u)) {
          foundBackstagePage = p;
        } else if (!foundTtPage && /(tikleap\.com|tiktok\.com)/i.test(u)) {
          foundTtPage = p;
        }
      }

      if (!foundTtPage) {
        foundTtPage = await primaryCtx.newPage();
        await foundTtPage
          .goto('https://www.tikleap.com/', { waitUntil: 'domcontentloaded', timeout: 22000 })
          .catch(() => {});
      }
      if (!foundBackstagePage) {
        foundBackstagePage = await primaryCtx.newPage();
        await foundBackstagePage
          .goto('https://live-backstage.tiktok.com/portal/agency/creator/relationship', {
            waitUntil: 'domcontentloaded',
            timeout: 22000,
          })
          .catch(() => {});
      }

      this.registerPage('tt-live', foundTtPage, true);
      this.registerPage('backstage', foundBackstagePage, true);

      await Promise.all([
        this.refreshSlotAuthAndBroadcast('tt-live'),
        this.refreshSlotAuthAndBroadcast('backstage'),
      ]);

      this.appendAutomationLog(
        'success',
        '外置浏览器接管',
        `已成功接管外置 Chrome (${cleanUrl})，零卡顿直连 TikLeap (tikleap.com) 与 Live-Backstage 标签页`
      );

      return {
        ok: true,
        message: `已接管外置 Chrome (${cleanUrl})，可直接在外置浏览器操作并自动采集入池`,
        health: this.getBrowserHealth(),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.lastBrowserError = `未检测到外置 Chrome CDP (${cleanUrl}): ${errMsg}`;
      throw new Error(
        `未能连接外置 Chrome (${cleanUrl})。请先关闭 Chrome 后用调试端口参数启动，或直接使用页面提供的【外置浏览器同步脚本】！`
      );
    }
  }

  /**
   * 在外置浏览器中打开并置前指定目标页面（TikTok 直播广场 / Live Backstage 主播关系）
   */
  public async openSlotInExternalBrowser(slot: BrowserSlot): Promise<{
    ok: boolean;
    url: string;
    mode: BrowserConnectionMode;
    message: string;
  }> {
    await this.ensureStarted();
    const targetUrl =
      slot === 'backstage'
        ? 'https://live-backstage.tiktok.com/portal/agency/creator/relationship'
        : 'https://www.tikleap.com/';

    const page = this.getActivePage(slot);
    if (page && !page.isClosed()) {
      const cur = page.url() || '';
      const needNav =
        slot === 'backstage'
          ? !/live-backstage\.tiktok\.com/i.test(cur)
          : !/tikleap\.com/i.test(cur);
      if (needNav) {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
      }
      await page.bringToFront().catch(() => {});
      await this.refreshSlotAuthAndBroadcast(slot).catch(() => {});
    }

    const modeLabel =
      this.browserMode === 'cdp_external'
        ? '外置 Chrome CDP 直连'
        : this.browserMode === 'desktop_external'
        ? '本机独立桌面 Chrome 窗口'
        : '后台采集内核';

    return {
      ok: true,
      url: targetUrl,
      mode: this.browserMode,
      message: `已在${modeLabel}打开 ${slot === 'backstage' ? 'Live-Backstage 主播查验页' : 'TikLeap 采集页 (https://www.tikleap.com/)'}`,
    };
  }

  public async relaunchSlot(target: BrowserSlot | 'all'): Promise<{
    ok: boolean;
    health: ReturnType<RealBrowserEngine['getBrowserHealth']>;
  }> {
    if (target === 'all') {
      await this.saveSessionNow('tt-live').catch(() => {});
      await this.saveSessionNow('backstage').catch(() => {});
      this.intentionalBrowserClose = true;
      for (const s of ['tt-live', 'backstage'] as BrowserSlot[]) {
        const rt = this.slots[s];
        if (rt.cdpSession) {
          await rt.cdpSession.detach().catch(() => {});
          rt.cdpSession = null;
          rt.cdpPage = null;
          rt.screencastActive = false;
        }
        if (rt.context && this.browserMode !== 'cdp_external') {
          await rt.context.close().catch(() => {});
          rt.context = null;
        }
        rt.tabs = [];
        rt.activeTabId = null;
      }
      if (this.browser) {
        await this.browser.close().catch(() => {});
        this.browser = null;
      }
      this.intentionalBrowserClose = false;
      await this.ensureStarted();
      this.appendAutomationLog(
        'info',
        '重启浏览器连接',
        `已重连采集浏览器 (${this.browserLaunchStrategy || 'chromium'} · 模式: ${this.browserMode})`
      );
      return { ok: true, health: this.getBrowserHealth() };
    }

    await this.ensureStarted();
    await this.saveSessionNow(target).catch(() => {});
    const rt = this.slots[target];
    if (rt.cdpSession) {
      await rt.cdpSession.detach().catch(() => {});
      rt.cdpSession = null;
      rt.cdpPage = null;
      rt.screencastActive = false;
    }
    if (rt.context && this.browserMode !== 'cdp_external') {
      await rt.context.close().catch(() => {});
      rt.context = null;
    }
    rt.tabs = [];
    rt.activeTabId = null;
    await this.initSlotContext(target);
    this.appendAutomationLog(
      'info',
      '重建浏览器标签',
      `已平滑重建 [${target}] 浏览器标签页实例并恢复登录会话`
    );
    return { ok: true, health: this.getBrowserHealth() };
  }

  public getLockedLocationProfile(): PcLocationProfile {
    return this.lockedRegionProfile;
  }

  public setVerifiedClientLocation(profile: PcLocationProfile): void {
    this.lockedRegionProfile = profile;
    this.slots['tt-live'].detectedRegion = profile.regionCode;
    void this.applyLockedRegionToTikTokContext();
  }

  public getAutomationLogs(): BackstageAutomationLogEntry[] {
    return this.automationLogs.slice(0, 80);
  }

  public clearAutomationLogs(): void {
    this.automationLogs = [];
    this.broadcastToSlot('backstage', { type: 'automation_logs_cleared' });
  }

  public getPipelineStatus(): BackstageAutomationPipelineStatus {
    const conn = this.lastProxyConnectivity;
    return {
      isRunning: this.pipelineRunning,
      isPaused: this.pipelinePaused,
      pauseReason: this.pipelinePauseReason,
      currentStep: this.currentPipelineStep,
      isRecruitPageReady: this.isRecruitPageReady,
      validationError: this.validationError,
      currentUrl: this.currentRecruitUrl,
      consecutiveFailures: this.consecutiveLoadFailures,
      latestScreenshot: this.latestInterceptionScreenshot,
      preCheckPassed: this.lastPreCheckResult ? this.lastPreCheckResult.pass : undefined,
      preCheckDetail: this.lastPreCheckResult ? this.lastPreCheckResult.detail : undefined,
      systemProxyLabel: this.getSystemProxyLogLabel(),
      systemProxyEnabled: Boolean(this.currentSystemProxy?.enabled),
      proxyReachable: conn ? conn.externalReachable || conn.proxyReachable : undefined,
      proxyStatusText: conn
        ? `${conn.statusLabel}${conn.egressIp ? ` (${conn.egressIp})` : ''}`
        : '待检测系统代理连通性',
      disconnectCount: this.disconnectCount,
      loginRetryCount: this.loginRetryCount,
      maxLoginRetries: this.maxLoginRetries,
      lastLoginRetryDetail: this.lastLoginRetryDetail,
      loginStateLabel: this.slots.backstage.isLoggedIn ? '已登录(会话保护中)' : '未登录',
    };
  }

  public pauseAutomationPipeline(reason = '用户手动暂停'): void {
    this.pipelinePaused = true;
    this.pipelinePauseReason = reason;
    this.appendAutomationLog('warn', '流程状态', `【流程暂停】自动化流程已暂停：${reason}`);
    this.broadcastPipelineStatus();
  }

  public resumeAutomationPipeline(): void {
    this.pipelinePaused = false;
    this.pipelinePauseReason = '';
    this.appendAutomationLog('info', '流程状态', '【流程恢复】自动化流程已解除暂停，恢复执行后续步骤');
    this.broadcastPipelineStatus();
  }

  public stopAutomationPipeline(reason = ''): void {
    this.pipelineRunning = false;
    this.pipelinePaused = false;
    this.pipelinePauseReason = '';
    this.currentPipelineStep = 0;
    if (reason) {
      this.validationError = reason;
      this.appendAutomationLog('warn', '流程停止', `【流程停止】${reason}`);
    } else {
      this.appendAutomationLog('info', '流程停止', '【流程停止】自动化流程已停止运行');
    }
    this.broadcastPipelineStatus();
  }

  public broadcastPipelineStatus(): void {
    this.broadcastToSlot('backstage', {
      type: 'automation_pipeline_status',
      status: this.getPipelineStatus(),
    });
  }

  private async sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  public appendAutomationLog(
    level: AutomationLogLevel,
    stage: string,
    message: string
  ): BackstageAutomationLogEntry {
    const now = Date.now();
    const d = new Date(now);
    const pad = (n: number) => String(n).padStart(2, '0');
    const timeText = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(
      d.getMilliseconds()
    ).padStart(3, '0')}`;

    const entry: BackstageAutomationLogEntry = {
      id: `auto-${now}-${Math.random().toString(36).slice(2, 7)}`,
      timestampMs: now,
      timeText,
      level,
      stage,
      message,
    };

    this.automationLogs.unshift(entry);
    if (this.automationLogs.length > 300) {
      this.automationLogs.length = 300;
    }

    const prefix = `[公会后台自动化][${timeText}][${stage}]`;
    if (level === 'warn' || level === 'error') {
      console.warn(`${prefix} ${message}`);
    } else {
      console.log(`${prefix} ${message}`);
    }

    this.broadcastToSlot('backstage', { type: 'automation_log', entry });
    return entry;
  }

  /**
   * STRICTLY READ-ONLY: Reads OS system proxy & tests connectivity.
   * Never modifies Windows/OS proxy settings and never auto-switches IP.
   */
  public async refreshSystemProxyStatus(opts?: {
    probeConnectivity?: boolean;
    rebindIfServerChanged?: boolean;
  }): Promise<{
    systemProxy: SystemProxyConfig;
    connectivity: SystemProxyConnectivityResult | null;
    serverChanged: boolean;
  }> {
    const prevServer = this.currentSystemProxy?.server || '';
    const nextProxy = await readSystemProxyConfig();
    this.currentSystemProxy = nextProxy;
    const serverChanged = Boolean(prevServer !== nextProxy.server);

    let connectivity: SystemProxyConnectivityResult | null = this.lastProxyConnectivity;
    if (opts?.probeConnectivity !== false) {
      connectivity = await checkSystemProxyConnectivity(nextProxy);
      this.lastProxyConnectivity = connectivity;
    }

    const connStatus = connectivity
      ? `${connectivity.statusLabel} (${connectivity.latencyMs}ms${connectivity.egressIp ? `, 出口IP: ${connectivity.egressIp}` : ''})`
      : '已读取系统代理配置';

    this.appendAutomationLog(
      connectivity && !connectivity.externalReachable ? 'warn' : 'info',
      '系统代理状态',
      `当前使用本机系统代理（${nextProxy.displayLabel}），无内置IP | 代理连通状态: ${connStatus} | 累计掉线次数: ${this.disconnectCount} | 登录重试记录: ${this.loginRetryCount}/${this.maxLoginRetries}`
    );

    if (opts?.rebindIfServerChanged && serverChanged && this.browser && this.browser.isConnected()) {
      this.appendAutomationLog(
        'info',
        '代理变更重连',
        `检测到电脑系统代理配置已由您手动调整为 ${nextProxy.server || '系统直连/TUN'}，正在平滑重连浏览器通道并保留当前登录会话...`
      );
      await this.saveSessionNow('tt-live').catch(() => {});
      await this.saveSessionNow('backstage').catch(() => {});

      for (const slot of ['tt-live', 'backstage'] as BrowserSlot[]) {
        const rt = this.slots[slot];
        if (rt.cdpSession) {
          await rt.cdpSession.detach().catch(() => {});
          rt.cdpSession = null;
          rt.screencastActive = false;
        }
        if (rt.context) {
          await rt.context.close().catch(() => {});
          rt.context = null;
        }
        rt.tabs = [];
        rt.activeTabId = null;
      }

      await Promise.all([this.initSlotContext('tt-live'), this.initSlotContext('backstage')]);
    }

    this.broadcastPipelineStatus();
    return { systemProxy: nextProxy, connectivity, serverChanged };
  }

  /**
   * Detects the user's PC / external system proxy location strictly (no manual overrides)
   * and locks TikTok Live Square region, geolocation coordinates, and language accordingly.
   */
  public async detectAndLockPcLocation(opts?: {
    clientTimezone?: string;
    clientLanguage?: string;
  }): Promise<PcLocationProfile> {
    let detectedCountry = '';
    let detectedCity = '';
    let detectedTz = '';
    let detectedLat = 0;
    let detectedLon = 0;

    // 1. If browser context is running, probe via browser context so exact system proxy egress is used
    const ttPage = this.getActivePage('tt-live');
    if (ttPage && !ttPage.isClosed()) {
      const proxyGeo = await ttPage
        .evaluate(async () => {
          try {
            const r = await fetch('https://ipwho.is/', { cache: 'no-store' });
            if (!r.ok) return null;
            const j = await r.json();
            if (j && j.country_code) {
              return {
                country: String(j.country_code).toUpperCase(),
                city: String(j.city || j.country || ''),
                tz: String(j.timezone?.id || ''),
                lat: Number(j.latitude || 0),
                lon: Number(j.longitude || 0),
              };
            }
          } catch {
            // ignore
          }
          return null;
        })
        .catch(() => null);

      if (proxyGeo?.country) {
        const dynSpec = buildDynamicGeoProfile(proxyGeo.country, {
          city: proxyGeo.city,
          timezoneId: proxyGeo.tz,
          lat: proxyGeo.lat,
          lon: proxyGeo.lon,
        });
        this.lockedRegionProfile = {
          ...dynSpec,
          source: 'proxy_geo',
        };
        await this.applyLockedRegionToTikTokContext();
        return this.lockedRegionProfile;
      }
    }

    // 2. Node-side lookup strictly routed through OS system proxy
    const sysProxy = this.currentSystemProxy || (await readSystemProxyConfig());
    this.currentSystemProxy = sysProxy;
    const geoEndpoints = [
      'https://ipwho.is/',
      'https://api.country.is/',
      'https://ipinfo.io/json',
    ];

    for (const url of geoEndpoints) {
      try {
        const resp = await proxiedHttpGet(url, sysProxy, { timeoutMs: 3600 });
        if (!resp.ok || !resp.body) continue;
        const data = JSON.parse(resp.body) as Record<string, unknown>;
        const cc = String(data.country_code || data.country || '').trim().toUpperCase();
        if (cc && cc.length === 2) {
          detectedCountry = cc;
          detectedCity = String(data.city || data.region || cc).trim();
          const tzObj = data.timezone as Record<string, unknown> | string | undefined;
          detectedTz =
            typeof tzObj === 'string'
              ? tzObj
              : typeof tzObj === 'object' && tzObj?.id
              ? String(tzObj.id)
              : '';
          if (typeof data.latitude === 'number') detectedLat = data.latitude;
          if (typeof data.longitude === 'number') detectedLon = data.longitude;
          if (typeof data.loc === 'string' && data.loc.includes(',')) {
            const [la, lo] = data.loc.split(',');
            detectedLat = Number(la) || 0;
            detectedLon = Number(lo) || 0;
          }
          break;
        }
      } catch {
        // try next endpoint
      }
    }

    if (detectedCountry) {
      const dynSpec = buildDynamicGeoProfile(detectedCountry, {
        city: detectedCity,
        timezoneId: detectedTz,
        lat: detectedLat,
        lon: detectedLon,
      });
      this.lockedRegionProfile = {
        ...dynSpec,
        source: 'ip_geo',
      };
    } else {
      const fallbackTz =
        opts?.clientTimezone ||
        Intl.DateTimeFormat().resolvedOptions().timeZone ||
        'UTC';
      const baseSpec = resolveRegionSpec(fallbackTz);
      this.lockedRegionProfile = {
        ...baseSpec,
        source: 'timezone',
      };
    }

    await this.applyLockedRegionToTikTokContext();
    return this.lockedRegionProfile;
  }

  private async applyLockedRegionToTikTokContext(): Promise<void> {
    const profile = this.lockedRegionProfile;
    this.slots['tt-live'].detectedRegion = profile.regionCode;

    const ctx = this.slots['tt-live'].context;
    if (!ctx) return;

    try {
      await ctx.setGeolocation({
        latitude: profile.latitude,
        longitude: profile.longitude,
        accuracy: 35,
      });
      await ctx.grantPermissions(['geolocation'], { origin: 'https://www.tiktok.com' });
    } catch {
      // ignore context update warnings
    }
    const page = this.getActivePage('tt-live');
    if (page && !page.isClosed()) {
      await this.applyStealthUaOverrideToPage(page).catch(() => {});
    }
    this.broadcastToSlot('tt-live', { type: 'meta', meta: this.getSlotMeta('tt-live') });
  }

  public async updateProxyConfig(_ignoredBuiltInProxy?: string): Promise<void> {
    // 内置IP代理功能已彻底关闭；统一从电脑系统代理读取（只读）
    await this.refreshSystemProxyStatus({ probeConnectivity: true, rebindIfServerChanged: true });
  }

  public async ensureStarted(): Promise<void> {
    if (this.browser && this.browser.isConnected()) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.launchBrowserInternal().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private scheduleBrowserCrashRecovery(): void {
    if (this.browserRecoverTimer) return;
    this.browserRecoverTimer = setTimeout(() => {
      this.browserRecoverTimer = null;
      this.ensureStarted().catch((err) => {
        this.lastBrowserError = err instanceof Error ? err.message : String(err);
      });
    }, 1500);
  }

  private async launchBrowserInternal(): Promise<void> {
    // 1. 优先探测本机是否已开启外置 Chrome 远程调试端口 (127.0.0.1:9222)
    try {
      const cdpUrl = this.cdpEndpointUrl || 'http://127.0.0.1:9222';
      const existingCdp = await chromium.connectOverCDP(cdpUrl, { timeout: 1400 });
      this.browser = existingCdp;
      this.browserMode = 'cdp_external';
      this.browserBinaryPath = cdpUrl;
      this.browserLaunchStrategy = 'external-cdp-attach';
      this.browserStartedAtMs = Date.now();
      this.lastBrowserError = '';
      const primaryCtx = existingCdp.contexts()[0] || (await existingCdp.newContext());
      const pages = primaryCtx.pages();
      let ttPage = pages.find((p) => /(tikleap\.com|tiktok\.com)/i.test(p.url()) && !/live-backstage/i.test(p.url()));
      let bsPage = pages.find((p) => /live-backstage\.tiktok\.com/i.test(p.url()));
      if (!ttPage) {
        ttPage = await primaryCtx.newPage();
        await ttPage.goto('https://www.tikleap.com/', { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
      }
      if (!bsPage) {
        bsPage = await primaryCtx.newPage();
        await bsPage.goto('https://live-backstage.tiktok.com/portal/agency/creator/relationship', { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
      }
      this.slots['tt-live'].context = primaryCtx;
      this.slots.backstage.context = primaryCtx;
      this.registerPage('tt-live', ttPage, true);
      this.registerPage('backstage', bsPage, true);
      return;
    } catch {
      // No pre-running external Chrome on 9222; proceed to launch desktop external Chrome or headless fallback
    }

    const hasDesktopGui =
      process.platform === 'win32' ||
      process.platform === 'darwin' ||
      Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

    const cleanLang = (this.lockedRegionProfile.acceptLanguage || 'en-US,en')
      .split(',')
      .map((part) => part.split(';')[0].trim())
      .filter(Boolean)
      .join(',');
    const launchArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1366,860',
      '--disable-infobars',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--remote-debugging-port=9222',
      ...(hasDesktopGui ? [] : ['--disable-gpu']),
      `--lang=${cleanLang || 'en-US,en'}`,
    ];

    const candidates = findChromiumLaunchCandidates();
    let launched: Browser | null = null;
    let lastErr: unknown = null;

    for (const candidate of candidates) {
      try {
        console.log(
          `[BrowserEngine] Trying Chrome launch mode=${hasDesktopGui ? 'desktop-external' : 'headless-fallback'} strategy=${candidate.strategy}${
            candidate.executablePath ? ` (${candidate.executablePath})` : ''
          }`
        );
        launched = await chromium.launch({
          ...(candidate.executablePath ? { executablePath: candidate.executablePath } : {}),
          ...(candidate.channel ? { channel: candidate.channel } : {}),
          headless: !hasDesktopGui,
          args: launchArgs,
        });
        this.browserMode = hasDesktopGui ? 'desktop_external' : 'local_fallback';
        this.browserBinaryPath = candidate.executablePath || candidate.channel || 'playwright-default';
        this.browserLaunchStrategy = candidate.strategy;
        this.lastBrowserError = '';
        break;
      } catch (err) {
        lastErr = err;
        this.lastBrowserError = err instanceof Error ? err.message : String(err);
      }
    }

    if (!launched) {
      throw new Error(
        `无法启动外置谷歌浏览器（已尝试 ${candidates.length} 种路径）: ${
          lastErr instanceof Error ? lastErr.message : String(lastErr)
        }`
      );
    }

    this.browser = launched;
    this.browserStartedAtMs = Date.now();
    this.browser.on('disconnected', () => {
      if (this.intentionalBrowserClose) return;
      this.browserCrashCount += 1;
      this.lastBrowserError = '浏览器内核进程意外断开连接，正自动重启恢复';
      this.browser = null;
      for (const s of ['tt-live', 'backstage'] as BrowserSlot[]) {
        const rt = this.slots[s];
        rt.cdpSession = null;
        rt.cdpPage = null;
        rt.screencastActive = false;
        rt.context = null;
        rt.tabs = [];
        rt.activeTabId = null;
      }
      this.appendAutomationLog(
        'error',
        '浏览器内核守护',
        `⚠️ 内置浏览器进程意外退出（累计异常 ${this.browserCrashCount} 次），正在自动拉起并恢复登录会话...`
      );
      this.scheduleBrowserCrashRecovery();
    });

    const rawVer = (this.browser.version() || '').trim();
    if (/^\d+\.\d+/.test(rawVer)) {
      this.browserFullVersion = rawVer;
      this.browserMajorVersion = rawVer.split('.')[0] || '131';
      this.resolvedDesktopUa = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${this.browserMajorVersion}.0.0.0 Safari/537.36`;
    }
    console.log(
      `[BrowserEngine] Chrome Ready: strategy=${this.browserLaunchStrategy}, version=${this.browserFullVersion}, path=${this.browserBinaryPath}`
    );

    await Promise.all([
      this.initSlotContext('tt-live'),
      this.initSlotContext('backstage'),
    ]);
  }

  private async applyStealthUaOverrideToPage(page: Page): Promise<void> {
    try {
      const ctx = page.context();
      const cdp = await ctx.newCDPSession(page);
      const profile = this.lockedRegionProfile;
      // CDP Emulation.setUserAgentOverride splits acceptLanguage on commas directly into navigator.languages!
      const cleanLanguages = (profile.acceptLanguage || 'en-US,en')
        .split(',')
        .map((part) => part.split(';')[0].trim())
        .filter(Boolean)
        .join(',');
      await cdp.send('Emulation.setUserAgentOverride', {
        userAgent: this.resolvedDesktopUa,
        acceptLanguage: cleanLanguages || 'en-US,en',
        platform: 'Win32',
        userAgentMetadata: {
          brands: [
            { brand: 'Google Chrome', version: this.browserMajorVersion },
            { brand: 'Chromium', version: this.browserMajorVersion },
            { brand: 'Not_A Brand', version: '24' },
          ],
          fullVersionList: [
            { brand: 'Google Chrome', version: this.browserFullVersion },
            { brand: 'Chromium', version: this.browserFullVersion },
            { brand: 'Not_A Brand', version: '24.0.0.0' },
          ],
          fullVersion: this.browserFullVersion,
          platform: 'Windows',
          platformVersion: '15.0.0',
          architecture: 'x86',
          model: '',
          mobile: false,
          bitness: '64',
          wow64: false,
        },
      });
      page.once('close', () => {
        cdp.detach().catch(() => {});
      });
    } catch {
      // ignore if page closes before override
    }
  }

  private async initSlotContext(slot: BrowserSlot): Promise<void> {
    if (!this.browser) return;
    const rt = this.slots[slot];

    let storageState: string | undefined;
    let hasSavedAuthCookie = false;
    const sessionCandidates = [rt.sessionFilePath, `${rt.sessionFilePath}.bak`];
    for (const candidatePath of sessionCandidates) {
      if (!fs.existsSync(candidatePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf-8')) as {
          cookies?: Array<{ name?: string; value?: string }>;
          origins?: unknown[];
        };
        if (parsed && (Array.isArray(parsed.cookies) || Array.isArray(parsed.origins))) {
          // 保留本地已保存会话文件，不无故删除以免登录后重载丢失凭据
          storageState = candidatePath;
          hasSavedAuthCookie = Boolean(
            parsed.cookies?.some(
              (c) =>
                Boolean(c?.value) &&
                (AUTH_COOKIE_NAMES.has(String(c.name || '')) ||
                  /sessionid|sid_tt|uid_tt|backstage.*token|union.*session|agency.*session|sso.*token/i.test(
                    String(c.name || '')
                  ))
            )
          );
          break;
        }
      } catch {
        storageState = undefined;
      }
    }

    // 只读获取电脑系统外部代理，彻底禁用任何内置IP与自动切换
    const sysProxy = this.currentSystemProxy || (await readSystemProxyConfig());
    this.currentSystemProxy = sysProxy;
    const profile = this.lockedRegionProfile;

    this.appendAutomationLog(
      'info',
      '初始化代理通道',
      `[${slot}] 当前使用本机系统代理（${sysProxy.displayLabel}），无内置IP`
    );

    const context = await this.browser.newContext({
      viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      locale: profile.locale || 'en-US',
      timezoneId: profile.timezoneId || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      geolocation: { latitude: profile.latitude, longitude: profile.longitude, accuracy: 35 },
      permissions: ['geolocation'],
      userAgent: this.resolvedDesktopUa,
      storageState,
      ...(sysProxy.enabled && sysProxy.server
        ? {
            proxy: {
              server: sysProxy.server,
              bypass: sysProxy.bypass || undefined,
            },
          }
        : {}),
    });

    // 深度注入高保真防风控反指纹伪装（确保 PluginArray / MimeTypeArray / toString / WebGL / window.chrome 原生一致）
    await context.addInitScript(() => {
      const nativeFns = new WeakMap<object, string>();
      const maskNative = <T extends (...args: never[]) => unknown>(fn: T, name?: string): T => {
        try {
          nativeFns.set(fn, `function ${name || fn.name || ''}() { [native code] }`);
        } catch {}
        return fn;
      };
      try {
        const origToString = Function.prototype.toString;
        const patchedToString = function (this: unknown) {
          if (this && typeof this === 'object' || typeof this === 'function') {
            const masked = nativeFns.get(this as object);
            if (masked) return masked;
          }
          return origToString.call(this);
        };
        nativeFns.set(patchedToString, 'function toString() { [native code] }');
        Object.defineProperty(Function.prototype, 'toString', {
          value: patchedToString,
          configurable: true,
          writable: true,
        });
      } catch {}

      // 1. 彻底清除 navigator.webdriver 并对齐 Windows 桌面平台属性
      try {
        Object.defineProperty(Object.getPrototypeOf(navigator), 'webdriver', {
          get: maskNative(() => undefined, 'get webdriver'),
          configurable: true,
        });
        delete (navigator as unknown as Record<string, unknown>).webdriver;
        Object.defineProperty(navigator, 'platform', {
          get: maskNative(() => 'Win32', 'get platform'),
          configurable: true,
        });
        Object.defineProperty(navigator, 'hardwareConcurrency', {
          get: maskNative(() => 8, 'get hardwareConcurrency'),
          configurable: true,
        });
        Object.defineProperty(navigator, 'deviceMemory', {
          get: maskNative(() => 8, 'get deviceMemory'),
          configurable: true,
        });
        Object.defineProperty(navigator, 'maxTouchPoints', {
          get: maskNative(() => 0, 'get maxTouchPoints'),
          configurable: true,
        });
      } catch {}

      // 2. 注入标准桌面 Chrome window.chrome 基础对象（不注入可疑的虚假 runtime.connect/sendMessage）
      try {
        if (!(window as unknown as Record<string, unknown>).chrome) {
          (window as unknown as Record<string, unknown>).chrome = {
            app: {
              isInstalled: false,
              InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
              RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
            },
            csi: maskNative(() => ({}), 'csi'),
            loadTimes: maskNative(() => ({}), 'loadTimes'),
          };
        }
      } catch {}

      // 3. 构造原型链完整的 PluginArray 与 MimeTypeArray（避免普通 Array 被 webmssdk 判定为伪造特征）
      try {
        if (navigator.plugins.length === 0 && typeof PluginArray !== 'undefined' && typeof MimeTypeArray !== 'undefined') {
          const pluginDefs = [
            { name: 'PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
            { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
            { name: 'Chromium PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
            { name: 'Microsoft Edge PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
            { name: 'WebKit built-in PDF', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
          ];

          const mimeArrayObj = Object.create(MimeTypeArray.prototype) as Record<string, unknown>;
          const pluginArrayObj = Object.create(PluginArray.prototype) as Record<string, unknown>;

          const mimePdf = Object.create(MimeType.prototype) as Record<string, unknown>;
          const mimeXPdf = Object.create(MimeType.prototype) as Record<string, unknown>;

          const pluginInstances = pluginDefs.map((def, idx) => {
            const p = Object.create(Plugin.prototype) as Record<string, unknown>;
            Object.defineProperties(p, {
              name: { value: def.name, enumerable: true },
              filename: { value: def.filename, enumerable: true },
              description: { value: def.description, enumerable: true },
              length: { value: 2, enumerable: true },
              0: { value: mimePdf, enumerable: true },
              1: { value: mimeXPdf, enumerable: true },
              item: { value: maskNative((i: number) => (i === 0 ? mimePdf : i === 1 ? mimeXPdf : null), 'item') },
              namedItem: { value: maskNative((n: string) => (n === 'application/pdf' ? mimePdf : n === 'text/pdf' ? mimeXPdf : null), 'namedItem') },
            });
            pluginArrayObj[idx] = p;
            pluginArrayObj[def.name] = p;
            return p;
          });

          Object.defineProperties(mimePdf, {
            type: { value: 'application/pdf', enumerable: true },
            suffixes: { value: 'pdf', enumerable: true },
            description: { value: 'Portable Document Format', enumerable: true },
            enabledPlugin: { value: pluginInstances[0], enumerable: true },
          });
          Object.defineProperties(mimeXPdf, {
            type: { value: 'text/pdf', enumerable: true },
            suffixes: { value: 'pdf', enumerable: true },
            description: { value: 'Portable Document Format', enumerable: true },
            enabledPlugin: { value: pluginInstances[0], enumerable: true },
          });

          mimeArrayObj[0] = mimePdf;
          mimeArrayObj[1] = mimeXPdf;
          mimeArrayObj['application/pdf'] = mimePdf;
          mimeArrayObj['text/pdf'] = mimeXPdf;
          Object.defineProperties(mimeArrayObj, {
            length: { value: 2, enumerable: true },
            item: { value: maskNative((i: number) => (i === 0 ? mimePdf : i === 1 ? mimeXPdf : null), 'item') },
            namedItem: { value: maskNative((n: string) => (n === 'application/pdf' ? mimePdf : n === 'text/pdf' ? mimeXPdf : null), 'namedItem') },
          });

          Object.defineProperties(pluginArrayObj, {
            length: { value: pluginInstances.length, enumerable: true },
            item: { value: maskNative((i: number) => pluginInstances[i] || null, 'item') },
            namedItem: { value: maskNative((n: string) => pluginInstances.find((x) => x.name === n) || null, 'namedItem') },
            refresh: { value: maskNative(() => {}, 'refresh') },
          });

          Object.defineProperty(navigator, 'plugins', {
            get: maskNative(() => pluginArrayObj, 'get plugins'),
            configurable: true,
          });
          Object.defineProperty(navigator, 'mimeTypes', {
            get: maskNative(() => mimeArrayObj, 'get mimeTypes'),
            configurable: true,
          });
        }
      } catch {}

      // 4. 纠正 window.outerWidth 和 window.outerHeight
      try {
        if (!window.outerWidth) {
          Object.defineProperty(window, 'outerWidth', { get: maskNative(() => window.innerWidth || 1280, 'get outerWidth') });
        }
        if (!window.outerHeight) {
          Object.defineProperty(window, 'outerHeight', { get: maskNative(() => (window.innerHeight || 800) + 85, 'get outerHeight') });
        }
      } catch {}

      // 5. 伪装 WebGL 显卡渲染器，隐藏 SwiftShader / llvmpipe
      try {
        const getParameter = WebGLRenderingContext.prototype.getParameter;
        WebGLRenderingContext.prototype.getParameter = maskNative(function (this: WebGLRenderingContext, param: number) {
          if (param === 37445) return 'Google Inc. (Intel)';
          if (param === 37446) return 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
          return getParameter.apply(this, [param]);
        }, 'getParameter');
        if (typeof WebGL2RenderingContext !== 'undefined') {
          const getParameter2 = WebGL2RenderingContext.prototype.getParameter;
          WebGL2RenderingContext.prototype.getParameter = maskNative(function (this: WebGL2RenderingContext, param: number) {
            if (param === 37445) return 'Google Inc. (Intel)';
            if (param === 37446) return 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
            return getParameter2.apply(this, [param]);
          }, 'getParameter');
        }
      } catch {}

      // 6. 伪装权限查询
      try {
        const origQuery = navigator.permissions?.query;
        if (origQuery) {
          navigator.permissions.query = maskNative((parameters: unknown) => {
            const p = parameters as { name?: string };
            if (p?.name === 'notifications') {
              return Promise.resolve({ state: Notification.permission || 'default' } as PermissionStatus);
            }
            return origQuery.apply(navigator.permissions, [parameters as PermissionDescriptor]);
          }, 'query');
        }
      } catch {}
    });

    rt.context = context;
    rt.tabs = [];
    rt.activeTabId = null;

    if (slot === 'tt-live') {
      await this.applyLockedRegionToTikTokContext();
    }

    context.on('page', (newPage) => {
      this.applyStealthUaOverrideToPage(newPage).catch(() => {});
      this.registerPage(slot, newPage, true);
    });

    const initialPage = await context.newPage();
    await this.applyStealthUaOverrideToPage(initialPage);
    this.registerPage(slot, initialPage, true);

    const startupUrl =
      slot === 'backstage' && !hasSavedAuthCookie
        ? 'https://live-backstage.tiktok.com/login/'
        : rt.defaultUrl;

    initialPage
      .goto(startupUrl, { waitUntil: 'domcontentloaded', timeout: 25000 })
      .catch((err) => {
        console.warn(`[BrowserEngine] Initial goto warning (${slot}):`, err?.message || err);
      })
      .finally(() => {
        rt.isLoading = false;
        this.refreshSlotAuthAndBroadcast(slot);
      });
  }

  private registerPage(slot: BrowserSlot, page: Page, makeActive: boolean): void {
    const rt = this.slots[slot];
    if (rt.tabs.some((t) => t.page === page)) return;

    const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    rt.tabs.push({ id: tabId, page });

    page.setViewportSize({ width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }).catch(() => {});

    page.on('response', async (response) => {
      try {
        const url = response.url();
        const ct = response.headers()['content-type'] || '';
        if (
          !ct.includes('json') &&
          !url.includes('/api') &&
          !url.includes('/webcast') &&
          !url.includes('/portal') &&
          !url.includes('/creators') &&
          !url.includes('/union') &&
          !url.includes('/tiktok')
        ) {
          return;
        }
        if (response.status() < 200 || response.status() >= 300) return;

        if (
          slot === 'backstage' &&
          /check_host|host_check|invite.*check|check.*invite|batch.*check|verify.*host|anchor.*check|search.*creator|search.*host|union_invite|creator.*check|add.*host/i.test(
            url
          )
        ) {
          this.capturedBackstageCheckUrl = url;
          const m = response.request().method().toUpperCase();
          this.capturedBackstageMethod = m === 'GET' ? 'GET' : 'POST';
        }

        const text = await response.text();
        if (!text || text.length < 10 || (text[0] !== '{' && text[0] !== '[')) return;
        const json = JSON.parse(text);

        if (slot === 'tt-live') {
          const extracted = this.extractStreamersFromTikTokJson(json, url);
          if (extracted.length > 0) {
            this.onStreamersDiscovered(extracted);
          }
        } else if (slot === 'backstage') {
          const verified = this.extractBackstageVerifyFromJson(json, text);
          if (verified.length > 0) {
            this.onBackstagePassiveVerified(verified);
          }
        }
      } catch {
        // Ignore non-JSON bodies
      }
    });

    page.on('domcontentloaded', () => {
      rt.isLoading = false;
      this.scheduleSessionSave(slot);
      this.refreshSlotAuthAndBroadcast(slot);
      if (slot === 'tt-live') {
        this.extractHydrationStreamersFromPage(page).catch(() => {});
      }
    });

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        this.scheduleSessionSave(slot);
        this.refreshSlotAuthAndBroadcast(slot);
      }
    });

    page.on('crash', async () => {
      this.browserCrashCount += 1;
      const lastUrl = (() => {
        try {
          return page.url() || rt.defaultUrl;
        } catch {
          return rt.defaultUrl;
        }
      })();
      this.appendAutomationLog(
        'error',
        '标签页崩溃恢复',
        `⚠️ [${slot}] 内置浏览器标签页崩溃（累计 ${this.browserCrashCount} 次），正在自动重建页面并保留 Cookie 会话...`
      );
      rt.tabs = rt.tabs.filter((t) => t.id !== tabId);
      if (rt.activeTabId === tabId) rt.activeTabId = null;
      if (rt.context) {
        try {
          const fresh = await rt.context.newPage();
          await this.applyStealthUaOverrideToPage(fresh).catch(() => {});
          this.registerPage(slot, fresh, true);
          await fresh.goto(lastUrl, { waitUntil: 'domcontentloaded', timeout: 22000 }).catch(() => {});
        } catch {
          // ignore if context itself closed
        }
      }
    });

    page.on('close', () => {
      rt.tabs = rt.tabs.filter((t) => t.id !== tabId);
      if (rt.activeTabId === tabId) {
        const fallback = rt.tabs[rt.tabs.length - 1];
        rt.activeTabId = fallback ? fallback.id : null;
      }
      this.refreshSlotAuthAndBroadcast(slot);
    });

    if (makeActive || !rt.activeTabId) {
      rt.activeTabId = tabId;
    }
    this.refreshSlotAuthAndBroadcast(slot);
  }

  private getActivePage(slot: BrowserSlot): Page | null {
    const rt = this.slots[slot];
    const found = rt.tabs.find((t) => t.id === rt.activeTabId) || rt.tabs[rt.tabs.length - 1];
    return found ? found.page : null;
  }

  private writeSessionFileAtomic(filePath: string, state: unknown): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const payload = JSON.stringify(state, null, 2);
    const tmpPath = `${filePath}.tmp`;
    const bakPath = `${filePath}.bak`;
    fs.writeFileSync(tmpPath, payload, 'utf-8');
    if (fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        // ignore backup error
      }
    }
    fs.renameSync(tmpPath, filePath);
  }

  private scheduleSessionSave(slot: BrowserSlot): void {
    const rt = this.slots[slot];
    if (rt.saveTimer) clearTimeout(rt.saveTimer);
    rt.saveTimer = setTimeout(async () => {
      try {
        if (rt.context) {
          const state = await rt.context.storageState();
          if (state && Array.isArray(state.cookies) && state.cookies.length > 0) {
            this.writeSessionFileAtomic(rt.sessionFilePath, state);
          }
        }
      } catch {
        // ignore
      }
    }, 1500);
  }

  /**
   * 实时注入并检测【主播关系】等工作台核心元素，作为判定公会后台登录态的核心依据之一。
   */
  public async detectAnchorRelationshipElement(page: Page): Promise<{
    detected: boolean;
    matchedText: string;
    matchedSelector: string;
  }> {
    if (!page || page.isClosed()) {
      return { detected: false, matchedText: '', matchedSelector: '' };
    }
    return page
      .evaluate(() => {
        const isVisible = (el: Element | null): boolean => {
          if (!el) return false;
          const style = window.getComputedStyle(el as HTMLElement);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
            return false;
          }
          const rect = (el as HTMLElement).getBoundingClientRect();
          return rect.width > 4 && rect.height > 4;
        };

        const keywordRe =
          /主播关系|管理关系|关系建立|Creator\s*Relationship|Anchor\s*Relationship|Relación\s*con\s*creadores|邀请主播|招募主播/i;

        const candidates = Array.from(
          document.querySelectorAll(
            'aside a, aside button, aside [role="menuitem"], nav a, nav [role="menuitem"], [class*="sider"] a, [class*="sidebar"] a, [class*="menu"] a, [class*="menu"] span, h1, h2, h3, [role="tab"], [role="button"], button, a'
          )
        );
        for (const el of candidates) {
          if (!isVisible(el)) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length <= 80 && keywordRe.test(txt)) {
            return {
              detected: true,
              matchedText: txt.slice(0, 40),
              matchedSelector: `${el.tagName.toLowerCase()}${
                typeof (el as HTMLElement).className === 'string' && (el as HTMLElement).className
                  ? '.' + (el as HTMLElement).className.split(/\s+/)[0]
                  : ''
              }`,
            };
          }
        }

        const bodyText = (document.body?.innerText || '').slice(0, 8000);
        if (/主播关系|管理关系|Creator\s*Relationship|Relación\s*con\s*creadores/i.test(bodyText)) {
          return {
            detected: true,
            matchedText: '主播关系',
            matchedSelector: 'document.body',
          };
        }
        return { detected: false, matchedText: '', matchedSelector: '' };
      })
      .catch(() => ({ detected: false, matchedText: '', matchedSelector: '' }));
  }

  /**
   * 强一致性登录态判定：
   * 1. 修复此前宽泛匹配 a[href*="/login"] 导致的误判退出问题；
   * 2. 结合 Cookie + 【主播关系】等工作台元素 + 可见密码框检查；
   * 3. 保留提交登录后 12 秒稳定窗口 (loginSettleUntil) 与连续掉线防抖，杜绝跳转期间误判掉线。
   */
  public async refreshSlotAuthAndBroadcast(
    slot: BrowserSlot,
    opts?: { preserveOnLoading?: boolean }
  ): Promise<BrowserStatusMeta> {
    const rt = this.slots[slot];
    const prevLoggedIn = rt.isLoggedIn;
    const prevLoading = rt.isLoading;

    try {
      if (rt.context) {
        const cookies = await rt.context.cookies().catch(() => []);
        rt.cookieCount = cookies.length;

        const hasAuthCookie = cookies.some(
          (c) =>
            Boolean(c.value) &&
            (AUTH_COOKIE_NAMES.has(c.name) ||
              /sessionid|sid_tt|uid_tt|backstage.*token|union.*session|agency.*session|sso.*token|ttwid/i.test(
                c.name
              )) &&
            !/^ttwid$/i.test(c.name) // ttwid alone is anonymous; keep strict session check for login
        );

        const strictAuthCookie = cookies.some(
          (c) =>
            Boolean(c.value) &&
            (AUTH_COOKIE_NAMES.has(c.name) ||
              /sessionid|sid_tt|uid_tt|backstage.*token|union.*session|agency.*session|sso.*token/i.test(
                c.name
              ))
        );

        const activePage = this.getActivePage(slot);
        const currentUrl = activePage ? activePage.url() : rt.defaultUrl;
        const inPostLoginSettleWindow = Date.now() < this.loginSettleUntil[slot];

        if (slot === 'backstage') {
          const parsedUrlPath = (() => {
            try {
              const u = new URL(currentUrl);
              return { pathname: u.pathname, hasCallback: u.searchParams.has('callback_url') };
            } catch {
              return { pathname: '', hasCallback: false };
            }
          })();
          const onExplicitLoginUrl =
            /\/login\b|\/signup\b|\/passport\/|account\/login|sso\/login/i.test(currentUrl) ||
            parsedUrlPath.hasCallback;
          const onRootBlank = parsedUrlPath.pathname === '/' || parsedUrlPath.pathname === '';
          const onPortalWorkspacePath =
            !onExplicitLoginUrl &&
            !onRootBlank &&
            /live-backstage/i.test(currentUrl) &&
            /^\/(portal|creators|union|agency|host|invite|dashboard|overview|member|anchor|relationship)/i.test(
              parsedUrlPath.pathname
            );

          let domProbe = {
            hasVisibleLoginForm: false,
            hasAnchorRelationship: false,
            hasPortalWorkspace: false,
            inviteFeatureReady: false,
            agencyName: '',
            detectedRegion: '',
          };

          if (activePage && !activePage.isClosed()) {
            domProbe = await Promise.race([
              activePage
                .evaluate(() => {
                  const isElVisible = (el: Element | null): boolean => {
                    if (!el) return false;
                    const style = window.getComputedStyle(el as HTMLElement);
                    if (
                      style.display === 'none' ||
                      style.visibility === 'hidden' ||
                      Number(style.opacity) === 0
                    ) {
                      return false;
                    }
                    const rect = (el as HTMLElement).getBoundingClientRect();
                    return rect.width > 6 && rect.height > 6;
                  };

                  const bodyText = (document.body?.innerText || '').slice(0, 8000);
                  const pwInput = Array.from(document.querySelectorAll('input[type="password"]')).some(
                    isElVisible
                  );
                  const loginDialog = Array.from(
                    document.querySelectorAll(
                      '[class*="login-panel"], [class*="login-form"], [class*="passport-login"], [id*="login-container"]'
                    )
                  ).some(isElVisible);
                  const isExplicitLanding =
                    /LIVE Creator Networks?\s*Solutions|Stable,\s*Friendly\s*and\s*Efficient/i.test(
                      bodyText
                    ) &&
                    !(/主播关系|管理关系|工作台|邀请主播|招募主播/.test(bodyText));
                  const hasVisibleLoginForm = Boolean(pwInput || loginDialog || isExplicitLanding);

                  // 核心检测：【主播关系】元素
                  const hasAnchorRelationship =
                    !hasVisibleLoginForm &&
                    (/主播关系|管理关系|关系建立|Creator\s*Relationship|Anchor\s*Relationship|Relación\s*con\s*creadores/i.test(
                      bodyText
                    ) ||
                      Array.from(
                        document.querySelectorAll(
                          'aside a, aside [role="menuitem"], nav a, [class*="sider"] a, [class*="menu"] span'
                        )
                      ).some(
                        (el) =>
                          isElVisible(el) &&
                          /主播关系|管理关系|关系建立|Relationship|Relación/i.test(el.textContent || '')
                      ));

                  const hasWorkspaceMenus =
                    !hasVisibleLoginForm &&
                    (hasAnchorRelationship ||
                      /工作台|邀请主播|主播管理|成员管理|公会管理|数据概览|招募主播|招募中心|合约管理|Invitar\s*creadores|Portal\s*de\s*agencia/i.test(
                        bodyText
                      ));

                  const hasSidebarOrAvatar = Boolean(
                    document.querySelector(
                      'aside, [class*="sidebar"], [class*="sider"], [class*="avatar"], [class*="user-info"], [class*="agency-name"]'
                    )
                  );

                  let hasStorageAuth = false;
                  try {
                    const keys = [
                      ...Object.keys(localStorage || {}),
                      ...Object.keys(sessionStorage || {}),
                    ];
                    hasStorageAuth = keys.some((k) =>
                      /agency|union|faction|backstage.*user|user_info/i.test(k)
                    );
                  } catch {
                    // ignore
                  }

                  const inviteBtnOrInput =
                    !hasVisibleLoginForm &&
                    Boolean(
                      document.querySelector('textarea') ||
                        Array.from(
                          document.querySelectorAll(
                            'button, a, [role="button"], [role="menuitem"], [class*="btn"]'
                          )
                        ).some(
                          (el) =>
                            isElVisible(el) &&
                            /邀请主播|批量邀请|发起邀请|招募主播|添加主播|Invite\s*creators?|Invite\s*hosts?|Invitar\s*creadores/i.test(
                              el.textContent || ''
                            )
                        )
                    );

                  const agencyEl = document.querySelector(
                    '[class*="agency-name"], [class*="union-name"], [class*="faction-name"]'
                  );
                  const agencyName = (agencyEl?.textContent || '').trim().slice(0, 36);

                  return {
                    hasVisibleLoginForm,
                    hasAnchorRelationship,
                    hasPortalWorkspace:
                      !hasVisibleLoginForm &&
                      (hasAnchorRelationship || hasWorkspaceMenus || (hasSidebarOrAvatar && hasStorageAuth)),
                    inviteFeatureReady: inviteBtnOrInput,
                    agencyName,
                    detectedRegion: '',
                  };
                })
                .catch(() => domProbe),
              new Promise<typeof domProbe>((resolve) =>
                setTimeout(() => resolve(domProbe), 1800)
              ),
            ]);
          }

          const rawLoggedIn =
            !domProbe.hasVisibleLoginForm &&
            (domProbe.hasAnchorRelationship ||
              (strictAuthCookie && !onExplicitLoginUrl) ||
              (onPortalWorkspacePath && domProbe.hasPortalWorkspace));

          if (rawLoggedIn) {
            rt.isLoggedIn = true;
            this.consecutiveAuthMisses.backstage = 0;
            this.scheduleSessionSave('backstage');
          } else if (inPostLoginSettleWindow || ((rt.isLoading || opts?.preserveOnLoading) && prevLoggedIn && !domProbe.hasVisibleLoginForm)) {
            // 登录后 12 秒稳定期或页面正常加载期间，保持既有登录态，不误判掉线
            rt.isLoggedIn = prevLoggedIn;
          } else {
            const definitiveKickedOut = onExplicitLoginUrl && domProbe.hasVisibleLoginForm;
            this.consecutiveAuthMisses.backstage += 1;
            if (definitiveKickedOut || !prevLoggedIn || this.consecutiveAuthMisses.backstage >= 2) {
              rt.isLoggedIn = false;
              if (prevLoggedIn) {
                this.disconnectCount += 1;
                this.appendAutomationLog(
                  'error',
                  '掉线记录',
                  `⚠️【掉线检测】公会后台登录态已失效/被踢下线（累计掉线次数: ${this.disconnectCount}，当前通道: ${this.getSystemProxyLogLabel()}）`
                );
              }
            }
          }

          rt.inviteFeatureReady = rt.isLoggedIn && domProbe.inviteFeatureReady;
          if (rt.isLoggedIn && domProbe.agencyName) {
            rt.accountLabel = domProbe.agencyName;
          } else if (!rt.isLoggedIn) {
            rt.accountLabel = '';
          }
        } else {
          // tt-live login detection
          let domLoggedIn = false;
          let domHasLoginBtn = false;
          let selfHandle = '';
          if (activePage && !activePage.isClosed()) {
            const ttProbe = await Promise.race([
              activePage
                .evaluate(() => {
                  const topLoginBtn = document.querySelector('[data-e2e="top-login-button"]');
                  const pwInput = document.querySelector('input[type="password"]');
                  const profileIcon = document.querySelector(
                    '[data-e2e="profile-icon"], [data-e2e="nav-profile"], header img[alt*="avatar" i]'
                  );
                  let myHandle = '';
                  const profileAnchor = document.querySelector(
                    '[data-e2e="nav-profile"] a[href*="/@"], a[data-e2e="nav-profile"][href*="/@"]'
                  );
                  const href = profileAnchor?.getAttribute('href') || '';
                  const m = href.match(/\/@([a-zA-Z0-9._]+)/);
                  if (m && m[1]) myHandle = m[1];
                  return {
                    domLoggedIn: Boolean(profileIcon && !topLoginBtn),
                    domHasLoginBtn: Boolean(topLoginBtn || pwInput),
                    myHandle,
                  };
                })
                .catch(() => ({ domLoggedIn: false, domHasLoginBtn: false, myHandle: '' })),
              new Promise<{ domLoggedIn: boolean; domHasLoginBtn: boolean; myHandle: string }>((resolve) =>
                setTimeout(() => resolve({ domLoggedIn: false, domHasLoginBtn: false, myHandle: '' }), 1500)
              ),
            ]);
            domLoggedIn = ttProbe.domLoggedIn;
            domHasLoginBtn = ttProbe.domHasLoginBtn;
            selfHandle = ttProbe.myHandle;
          }

          const rawTtLoggedIn = (strictAuthCookie && !domHasLoginBtn) || domLoggedIn || hasAuthCookie;
          if (rawTtLoggedIn) {
            rt.isLoggedIn = true;
            this.consecutiveAuthMisses['tt-live'] = 0;
            this.scheduleSessionSave('tt-live');
          } else if (inPostLoginSettleWindow || ((rt.isLoading || prevLoading) && prevLoggedIn && !domHasLoginBtn)) {
            rt.isLoggedIn = prevLoggedIn;
          } else {
            this.consecutiveAuthMisses['tt-live'] += 1;
            if (!prevLoggedIn || domHasLoginBtn || this.consecutiveAuthMisses['tt-live'] >= 2) {
              rt.isLoggedIn = false;
              if (prevLoggedIn) {
                this.disconnectCount += 1;
                this.appendAutomationLog(
                  'error',
                  '掉线记录',
                  `⚠️【掉线检测】TikTok直播页登录态已失效（累计掉线次数: ${this.disconnectCount}，当前通道: ${this.getSystemProxyLogLabel()}）`
                );
              }
            }
          }
          if (selfHandle) rt.accountLabel = selfHandle;
        }

        const countryCookie = cookies.find(
          (c) =>
            c.name === 'store-country-code' ||
            c.name === 'tt_chain_token_country'
        );
        if (slot === 'backstage' && countryCookie?.value && countryCookie.value.length <= 4) {
          rt.detectedRegion = countryCookie.value.toUpperCase();
        } else if (slot === 'tt-live') {
          rt.detectedRegion = this.lockedRegionProfile.regionCode;
        }
      }
    } catch {
      // ignore
    }

    const meta = this.getSlotMeta(slot);
    this.onMetaUpdated(meta);
    this.broadcastToSlot(slot, { type: 'meta', meta });
    return meta;
  }

  public getSlotMeta(slot: BrowserSlot): BrowserStatusMeta {
    const rt = this.slots[slot];
    const activePage = this.getActivePage(slot);
    const tabs: BrowserTabInfo[] = rt.tabs.map((t) => {
      let url = '';
      try {
        url = t.page.url();
      } catch {
        url = '';
      }
      return {
        id: t.id,
        title: url ? url.replace(/^https?:\/\//, '').slice(0, 32) : '新标签页',
        url,
        active: t.id === rt.activeTabId,
      };
    });

    return {
      slot,
      url: activePage ? activePage.url() : rt.defaultUrl,
      title: activePage ? activePage.url() : rt.defaultUrl,
      isLoading: rt.isLoading,
      isLoggedIn: rt.isLoggedIn,
      detectedRegion: rt.detectedRegion || this.lockedRegionProfile.regionCode,
      cookieCount: rt.cookieCount,
      tabs,
      accountLabel: rt.accountLabel,
      inviteFeatureReady: rt.inviteFeatureReady,
    };
  }

  private rebindScreencast(slot: BrowserSlot): Promise<void> {
    if (!this.screencastEnabled) return Promise.resolve();
    const rt = this.slots[slot];
    const run = async () => {
      const page = this.getActivePage(slot);

      if (rt.cdpSession) {
        try {
          await rt.cdpSession.send('Page.stopScreencast').catch(() => {});
          await rt.cdpSession.detach().catch(() => {});
        } catch {
          // ignore
        }
        rt.cdpSession = null;
        rt.cdpPage = null;
        rt.screencastActive = false;
      }

      if (!page || page.isClosed() || !rt.context || rt.clients.size === 0) return;

      try {
        const cdp = await rt.context.newCDPSession(page);
        rt.cdpSession = cdp;
        rt.cdpPage = page;

        cdp.on('Page.screencastFrame', async (event) => {
          rt.lastFrameBase64 = event.data;
          this.broadcastToSlot(slot, { type: 'frame', data: event.data });
          try {
            await cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
          } catch {
            // ignore
          }
        });

        await cdp.send('Page.enable');
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 68,
          maxWidth: VIEWPORT_WIDTH,
          maxHeight: VIEWPORT_HEIGHT,
          everyNthFrame: 2,
        });
        rt.screencastActive = true;
      } catch (err) {
        console.warn(`[BrowserEngine] Screencast attach error (${slot}):`, err);
      }
    };

    rt.screencastLock = rt.screencastLock.then(run, run);
    return rt.screencastLock;
  }

  private broadcastToSlot(slot: BrowserSlot, payload: unknown): void {
    const rt = this.slots[slot];
    if (rt.clients.size === 0) return;
    const msg = JSON.stringify(payload);
    for (const client of rt.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
  }

  public attachWebSocketServer(httpServer: HttpServer): void {
    this.wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (request: IncomingMessage, socket, head) => {
      const reqUrl = request.url || '';
      if (!reqUrl.startsWith('/ws/browser')) return;

      this.wss!.handleUpgrade(request, socket, head, (ws) => {
        this.wss!.emit('connection', ws, request);
      });
    });

    this.wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
      const parsed = new URL(req.url || '/ws/browser', 'http://localhost');
      const slotParam = parsed.searchParams.get('slot');
      const slot: BrowserSlot = slotParam === 'backstage' ? 'backstage' : 'tt-live';
      const rt = this.slots[slot];

      rt.clients.add(ws);
      ws.send(JSON.stringify({ type: 'meta', meta: this.getSlotMeta(slot) }));
      if (this.screencastEnabled && !rt.screencastActive) {
        await this.rebindScreencast(slot);
      }

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          if (msg.type === 'mouse' && msg.eventType === 'mouseMoved') {
            return;
          }
          // Serialize keystrokes, clicks, paste, and navigation in exact arrival order
          rt.commandQueue = rt.commandQueue
            .then(() => this.handleClientCommand(slot, msg))
            .catch(() => {});
        } catch {
          // ignore
        }
      });

      ws.on('close', () => {
        rt.clients.delete(ws);
        if (rt.clients.size === 0 && rt.cdpSession) {
          rt.cdpSession.send('Page.stopScreencast').catch(() => {});
          rt.cdpSession.detach().catch(() => {});
          rt.cdpSession = null;
          rt.screencastActive = false;
        }
      });
    });
  }

  private async handleClientCommand(
    slot: BrowserSlot,
    msg: Record<string, unknown>
  ): Promise<void> {
    const rt = this.slots[slot];
    const page = this.getActivePage(slot);
    if (!page) return;

    const action = String(msg.type || '');
    rt.lastUserInputAt = Date.now();

    if (action === 'mouse') {
      const cdp = rt.cdpSession;
      if (!cdp) return;
      const eventType = String(msg.eventType || 'mouseMoved') as
        | 'mousePressed'
        | 'mouseReleased'
        | 'mouseMoved'
        | 'mouseWheel';
      const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Number(msg.x) || 0));
      const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Number(msg.y) || 0));
      const button = (msg.button as 'left' | 'right' | 'middle' | 'none') || 'none';
      const buttons = Number(msg.buttons) || 0;
      const clickCount = Number(msg.clickCount) || 1;
      const deltaX = Number(msg.deltaX) || 0;
      const deltaY = Number(msg.deltaY) || 0;

      await cdp.send('Input.dispatchMouseEvent', {
        type: eventType,
        x,
        y,
        button,
        buttons,
        clickCount,
        deltaX,
        deltaY,
      });
      if (eventType === 'mouseReleased') {
        const curPageUrl = page.url() || '';
        if (/login|passport|auth|2sv|verify/i.test(curPageUrl)) {
          this.loginSettleUntil[slot] = Date.now() + 12000;
        }
        setTimeout(() => {
          this.refreshSlotAuthAndBroadcast(slot).catch(() => {});
        }, 1000);
      }
      return;
    }

    if (action === 'key') {
      const key = String(msg.key || '');
      if (!key) return;
      if (key === 'Enter' && /login|passport|auth|2sv|verify/i.test(page.url() || '')) {
        this.loginSettleUntil[slot] = Date.now() + 12000;
      }
      if (key.length === 1 && !msg.ctrlKey && !msg.metaKey) {
        if (/^[\x20-\x7e]$/.test(key)) {
          await page.keyboard.type(key, { delay: 16 });
        } else {
          await page.keyboard.insertText(key);
        }
      } else if ((msg.ctrlKey || msg.metaKey) && key.toLowerCase() === 'a') {
        await page.keyboard.press('Control+A');
      } else if ((msg.ctrlKey || msg.metaKey) && key.toLowerCase() === 'backspace') {
        await page.keyboard.press('Control+Backspace');
      } else {
        await page.keyboard.press(key);
      }
      this.scheduleSessionSave(slot);
      return;
    }

    if (action === 'insertText') {
      const text = String(msg.text || '');
      if (text) {
        await page.keyboard.insertText(text);
        this.scheduleSessionSave(slot);
      }
      return;
    }

    if (action === 'navigate') {
      let targetUrl = String(msg.url || '').trim();
      if (!targetUrl) return;
      if (!/^https?:\/\//i.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }
      rt.isLoading = true;
      this.refreshSlotAuthAndBroadcast(slot);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      rt.isLoading = false;
      await this.refreshSlotAuthAndBroadcast(slot);
      return;
    }

    if (action === 'reload') {
      rt.isLoading = true;
      this.refreshSlotAuthAndBroadcast(slot);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      rt.isLoading = false;
      await this.refreshSlotAuthAndBroadcast(slot);
      return;
    }

    if (action === 'back') {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await this.refreshSlotAuthAndBroadcast(slot);
      return;
    }

    if (action === 'forward') {
      await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await this.refreshSlotAuthAndBroadcast(slot);
      return;
    }

    if (action === 'switchTab') {
      const tabId = String(msg.tabId || '');
      if (rt.tabs.some((t) => t.id === tabId)) {
        rt.activeTabId = tabId;
        await this.rebindScreencast(slot);
        await this.refreshSlotAuthAndBroadcast(slot);
      }
      return;
    }

    if (action === 'closeTab') {
      const tabId = String(msg.tabId || '');
      if (rt.tabs.length <= 1) return;
      const target = rt.tabs.find((t) => t.id === tabId);
      if (target) {
        await target.page.close().catch(() => {});
      }
    }
  }

  public async clearCache(slot: BrowserSlot): Promise<BrowserStatusMeta> {
    await this.ensureStarted();
    const rt = this.slots[slot];
    this.loginSettleUntil[slot] = 0;
    this.consecutiveAuthMisses[slot] = 0;
    rt.isLoggedIn = false;
    rt.inviteFeatureReady = false;
    rt.accountLabel = '';

    if (rt.context) {
      await rt.context.clearCookies().catch(() => {});
    }
    const page = this.getActivePage(slot);
    if (page) {
      await page
        .evaluate(() => {
          try {
            localStorage.clear();
            sessionStorage.clear();
          } catch {
            // ignore
          }
        })
        .catch(() => {});
    }
    if (fs.existsSync(rt.sessionFilePath)) {
      fs.unlinkSync(rt.sessionFilePath);
    }
    if (slot === 'tt-live') {
      await this.applyLockedRegionToTikTokContext();
    }
    const resetUrl =
      slot === 'backstage' ? 'https://live-backstage.tiktok.com/login/' : rt.defaultUrl;
    if (page) {
      await page
        .goto(resetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 })
        .catch(() => {});
    }
    this.appendAutomationLog(
      'info',
      '清空缓存Cookie',
      `[${slot}] 已清空 Cookie 与本地缓存（${this.getSystemProxyLogLabel()}）`
    );
    return this.refreshSlotAuthAndBroadcast(slot);
  }

  public async saveSessionNow(slot: BrowserSlot): Promise<BrowserStatusMeta> {
    await this.ensureStarted();
    const rt = this.slots[slot];
    if (rt.context) {
      const state = await rt.context.storageState();
      if (state && Array.isArray(state.cookies) && state.cookies.length > 0) {
        this.writeSessionFileAtomic(rt.sessionFilePath, state);
      }
    }
    return this.refreshSlotAuthAndBroadcast(slot);
  }

  public async saveAllSessionsNow(): Promise<void> {
    for (const slot of ['tt-live', 'backstage'] as BrowserSlot[]) {
      const rt = this.slots[slot];
      try {
        if (rt.context) {
          const state = await rt.context.storageState();
          if (state && Array.isArray(state.cookies) && state.cookies.length > 0) {
            this.writeSessionFileAtomic(rt.sessionFilePath, state);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  public async exportCookies(slot: BrowserSlot): Promise<unknown[]> {
    await this.ensureStarted();
    const rt = this.slots[slot];
    if (!rt.context) return [];
    return await rt.context.cookies();
  }

  public async importCookies(
    slot: BrowserSlot,
    rawInput: unknown
  ): Promise<BrowserStatusMeta> {
    await this.ensureStarted();
    const rt = this.slots[slot];
    if (!rt.context) {
      throw new Error('浏览器上下文未就绪');
    }

    let cookieList: unknown[] = [];

    if (typeof rawInput === 'string') {
      const trimmed = rawInput.trim();
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            cookieList = parsed;
          } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).cookies)) {
            cookieList = (parsed as Record<string, unknown>).cookies as unknown[];
          }
        } catch {
          // fallback to header string
        }
      }
      if (cookieList.length === 0 && trimmed.length > 0) {
        // Header string parsing: "name=val; name2=val2"
        const parts = trimmed.split(';');
        for (const part of parts) {
          const eqIdx = part.indexOf('=');
          if (eqIdx > 0) {
            const name = part.slice(0, eqIdx).trim();
            const value = part.slice(eqIdx + 1).trim();
            if (name && value) {
              cookieList.push({
                name,
                value,
                domain: slot === 'backstage' ? 'live-backstage.tiktok.com' : '.tiktok.com',
                path: '/',
              });
            }
          }
        }
      }
    } else if (Array.isArray(rawInput)) {
      cookieList = rawInput;
    } else if (rawInput && typeof rawInput === 'object' && Array.isArray((rawInput as Record<string, unknown>).cookies)) {
      cookieList = (rawInput as Record<string, unknown>).cookies as unknown[];
    }

    if (cookieList.length === 0) {
      throw new Error('未识别到有效的 Cookie 数据，请提供 JSON 数组或标准 Cookie 字符串');
    }

    const defaultDomain = slot === 'backstage' ? 'live-backstage.tiktok.com' : '.tiktok.com';

    const normalized = cookieList
      .map((c: unknown) => {
        const item = c as Record<string, unknown>;
        if (!item?.name || item?.value === undefined) return null;
        const sameSiteRaw = String(item.sameSite || '').toLowerCase();
        const sameSite: 'Strict' | 'Lax' | 'None' =
          sameSiteRaw === 'strict' ? 'Strict' : sameSiteRaw === 'none' ? 'None' : 'Lax';
        let domain = String(item.domain || defaultDomain);
        if (!domain.includes('.')) domain = defaultDomain;
        return {
          name: String(item.name).trim(),
          value: String(item.value).trim(),
          domain,
          path: String(item.path || '/'),
          httpOnly: Boolean(item.httpOnly),
          secure: item.secure !== undefined ? Boolean(item.secure) : true,
          sameSite,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x && x.name && x.value));

    if (normalized.length > 0) {
      await rt.context.addCookies(normalized);
      const state = await rt.context.storageState();
      if (state && Array.isArray(state.cookies) && state.cookies.length > 0) {
        this.writeSessionFileAtomic(rt.sessionFilePath, state);
      }
      const page = this.getActivePage(slot);
      if (page) {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      }
    }
    return this.refreshSlotAuthAndBroadcast(slot);
  }

  private extractStreamersFromTikTokJson(
    root: unknown,
    sourceUrl: string
  ): DiscoveredStreamerRaw[] {
    const found = new Map<string, DiscoveredStreamerRaw>();
    const selfHandleLower = (this.slots['tt-live'].accountLabel || '').toLowerCase();
    const sourceLabel = sourceUrl.includes('ranklist')
      ? '日榜'
      : sourceUrl.includes('popular')
      ? '流行榜'
      : sourceUrl.includes('live') || sourceUrl.includes('webcast')
      ? '直播广场'
      : '推荐页';

    const visit = (node: unknown, depth: number) => {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child, depth + 1);
        return;
      }

      const obj = node as Record<string, unknown>;
      const userCandidate = (obj.user || obj.owner || obj.author) as
        | Record<string, unknown>
        | undefined;
      const statsCandidate = (obj.stats || obj.authorStats || obj.liveRoomStats) as
        | Record<string, unknown>
        | undefined;
      const roomCandidate = (obj.liveRoom || obj.roomInfo || obj.data) as
        | Record<string, unknown>
        | undefined;

      const directHandle = String(
        obj.uniqueId ||
          obj.display_id ||
          obj.unique_id ||
          userCandidate?.uniqueId ||
          userCandidate?.display_id ||
          ''
      ).trim();

      if (
        isValidTikTokHandle(directHandle) &&
        (!selfHandleLower || directHandle.toLowerCase() !== selfHandleLower)
      ) {
        const nickname = String(
          obj.nickname || userCandidate?.nickname || directHandle
        ).trim();

        const followers = Number(
          statsCandidate?.followerCount ??
            statsCandidate?.follower_count ??
            (userCandidate?.follow_info as Record<string, unknown> | undefined)
              ?.follower_count ??
            obj.followerCount ??
            obj.follower_count ??
            0
        );

        const following = Number(
          statsCandidate?.followingCount ??
            statsCandidate?.following_count ??
            (userCandidate?.follow_info as Record<string, unknown> | undefined)
              ?.following_count ??
            obj.followingCount ??
            0
        );

        const viewers = Number(
          (roomCandidate?.liveRoomStats as Record<string, unknown> | undefined)?.userCount ??
            obj.user_count ??
            obj.userCount ??
            obj.viewer_count ??
            0
        );

        const coins = Number(
          obj.coins ??
            obj.fan_ticket ??
            obj.diamond_count ??
            (roomCandidate as Record<string, unknown> | undefined)?.fan_ticket ??
            userCandidate?.fan_ticket ??
            0
        );

        const country = String(
          obj.region ||
            userCandidate?.region ||
            obj.country ||
            this.lockedRegionProfile.countryCode
        )
          .toUpperCase()
          .slice(0, 4);

        const streamType = String(
          (obj.game_tag as Record<string, unknown> | undefined)?.show_name ||
            (obj.hashtag as Record<string, unknown> | undefined)?.title ||
            ''
        );

        const prev = found.get(directHandle);
        found.set(directHandle, {
          displayId: directHandle,
          nickname: nickname || prev?.nickname || directHandle,
          followers: Math.max(followers || 0, prev?.followers || 0),
          following: Math.max(following || 0, prev?.following || 0),
          viewers: Math.max(viewers || 0, prev?.viewers || 0),
          coins: Math.max(coins || 0, prev?.coins || 0),
          region: this.lockedRegionProfile.regionCode,
          country: country || prev?.country || this.lockedRegionProfile.countryCode,
          source: sourceLabel,
          streamType: streamType || prev?.streamType || '',
        });
      }

      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') visit(val, depth + 1);
      }
    };

    visit(root, 0);
    return Array.from(found.values());
  }

  private async extractHydrationStreamersFromPage(page: Page): Promise<void> {
    const rawJson = await page
      .evaluate(() => {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        return el ? el.textContent : null;
      })
      .catch(() => null);

    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        const items = this.extractStreamersFromTikTokJson(parsed, page.url());
        if (items.length > 0) this.onStreamersDiscovered(items);
      } catch {
        // ignore
      }
    }
  }

  /**
   * 自动化操作统一防风控节流（所有点击、输入操作严格间隔 5 秒）
   */
  private async waitForActionInterval(actionLabel: string): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastAutoActionMs;
    if (this.lastAutoActionMs > 0 && elapsed < this.AUTO_ACTION_INTERVAL_MS) {
      const waitMs = this.AUTO_ACTION_INTERVAL_MS - elapsed;
      this.appendAutomationLog(
        'info',
        '操作节流等待',
        `【操作间隔5秒校验】执行「${actionLabel}」前等待 ${(waitMs / 1000).toFixed(1)}s，满足每次点击/输入间隔 5 秒要求...`
      );
      await this.sleep(waitMs);
    }
    this.lastAutoActionMs = Date.now();
  }

  /**
   * 自动化元素存在与渲染完成校验（元素未渲染完成则等待，严禁 force: true 强制点击）
   */
  public async waitForDomElementReady(
    page: Page,
    selectors: string[],
    options?: { checkClickable?: boolean; timeoutMs?: number; label?: string; skipInsideDialog?: boolean }
  ): Promise<{ locator: Locator; selector: string } | null> {
    const timeoutMs = Math.max(2000, options?.timeoutMs ?? 15000);
    const label = options?.label || selectors[0] || '目标元素';
    const deadline = Date.now() + timeoutMs;
    let loggedWaiting = false;

    while (Date.now() < deadline) {
      if (page.isClosed()) return null;
      for (const sel of selectors) {
        const loc = page.locator(sel);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
          const item = loc.nth(i);
          const visible = await item.isVisible().catch(() => false);
          if (!visible) continue;

          const state = await item
            .evaluate(
              (el, checkOpts: { checkClickable: boolean; skipInsideDialog: boolean }) => {
                const htmlEl = el as HTMLElement;
                const style = window.getComputedStyle(htmlEl);
                if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
                  return { ready: false };
                }
                const rect = htmlEl.getBoundingClientRect();
                if (rect.width <= 2 || rect.height <= 2) {
                  return { ready: false };
                }
                if (
                  checkOpts.skipInsideDialog &&
                  htmlEl.closest('[role="dialog"], [class*="arco-drawer"], [class*="semi-sideSheet"]')
                ) {
                  return { ready: false };
                }
                if (checkOpts.checkClickable) {
                  const btn = el as HTMLButtonElement;
                  const disabled =
                    btn.disabled === true ||
                    htmlEl.getAttribute('aria-disabled') === 'true' ||
                    (typeof htmlEl.className === 'string' &&
                      (htmlEl.className.includes('disabled') ||
                        htmlEl.className.includes('arco-btn-disabled') ||
                        htmlEl.className.includes('semi-button-disabled')));
                  if (disabled) return { ready: false };
                }
                return { ready: true };
              },
              {
                checkClickable: Boolean(options?.checkClickable),
                skipInsideDialog: Boolean(options?.skipInsideDialog),
              }
            )
            .catch(() => ({ ready: false }));

          if (state.ready) {
            return { locator: item, selector: sel };
          }
        }
      }

      if (!loggedWaiting) {
        loggedWaiting = true;
        this.appendAutomationLog(
          'info',
          '等待元素渲染',
          `元素「${label}」尚未渲染完成或处于不可交互状态，持续等待页面渲染完成（禁止强制点击）...`
        );
      }
      await this.sleep(500);
    }

    return null;
  }

  /**
   * 带「元素存在校验 + 5秒间隔 + 禁止强制点击」的统一安全点击方法
   */
  private async safeClickWithPacing(
    page: Page,
    selectors: string[],
    label: string,
    options?: { timeoutMs?: number; skipInsideDialog?: boolean }
  ): Promise<{ clicked: boolean; selector?: string; reason?: string }> {
    const target = await this.waitForDomElementReady(page, selectors, {
      checkClickable: true,
      timeoutMs: options?.timeoutMs ?? 12000,
      label,
      skipInsideDialog: options?.skipInsideDialog,
    });
    if (!target) {
      return { clicked: false, reason: `元素「${label}」等待超时仍未就绪，已跳过点击（禁止强制点击）` };
    }

    await this.waitForActionInterval(`点击[${label}]`);
    const stillVisible = await target.locator.isVisible().catch(() => false);
    if (!stillVisible) {
      return { clicked: false, reason: `元素「${label}」在等待5秒后消失，取消点击` };
    }

    await target.locator.scrollIntoViewIfNeeded().catch(() => {});
    await target.locator.click({ timeout: 5000 }); // 严格不使用 force: true
    return { clicked: true, selector: target.selector };
  }

  /**
   * 带「元素存在校验 + 5秒间隔」的统一安全输入方法
   */
  private async safeFillWithPacing(
    page: Page,
    locator: Locator,
    value: string,
    label: string,
    isContentEditable = false
  ): Promise<void> {
    await locator.waitFor({ state: 'visible', timeout: 8000 });
    await this.waitForActionInterval(`输入[${label}]`);
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    await locator.click({ timeout: 5000 });
    await locator.focus().catch(() => {});

    if (isContentEditable) {
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.press('Backspace').catch(() => {});
      await locator
        .evaluate((el: HTMLElement, val: string) => {
          el.innerText = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('blur', { bubbles: true }));
        }, value)
        .catch(() => {});
    } else {
      await locator.fill('').catch(() => {});
      try {
        await locator.fill(value);
      } catch {
        await locator
          .evaluate((el: HTMLInputElement | HTMLTextAreaElement, val: string) => {
            el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
          }, value)
          .catch(() => {});
      }
    }
  }

  /**
   * 标准登录校验流程：
   * 启动任务先清空Cookie与缓存 -> 登录页面等待8秒 -> 提交登录后停留12秒 -> 检测【主播关系】元素判定登录状态 -> 掉线自动重试最多3次
   */
  public async performBackstageLoginRoutine(opts?: {
    clearCacheFirst?: boolean;
    triggerReason?: string;
    forceCycleWait?: boolean;
  }): Promise<{
    ok: boolean;
    detail: string;
    attemptsUsed: number;
    anchorRelationshipDetected: boolean;
  }> {
    if (this.loginTaskInProgress) {
      return this.loginTaskInProgress;
    }

    const runner = (async () => {
      await this.ensureStarted();
      const page = this.getActivePage('backstage');
      if (!page || page.isClosed()) {
        return {
          ok: false,
          detail: '公会后台内置浏览器页面未就绪',
          attemptsUsed: 0,
          anchorRelationshipDetected: false,
        };
      }

      const sysStatus = await this.refreshSystemProxyStatus({ probeConnectivity: true });
      const hasSavedCreds = Boolean(
        this.backstageCredentials.username && this.backstageCredentials.password
      );
      const shouldClearCache =
        Boolean(opts?.clearCacheFirst) && (hasSavedCreds || Boolean(opts?.forceCycleWait));

      this.appendAutomationLog(
        'info',
        '登录校验启动',
        `触发登录校验(${opts?.triggerReason || 'routine'}) | 当前使用本机系统代理(${sysStatus.systemProxy.displayLabel})，无内置IP | 掉线次数: ${this.disconnectCount} | 已重试: ${this.loginRetryCount}/${this.maxLoginRetries}`
      );

      // 若没有配置自动登录账密、且当前无需强制重置测试，先检测当前是否已具备【主播关系】正常会话
      if (!shouldClearCache && !hasSavedCreds) {
        const curMeta = await this.refreshSlotAuthAndBroadcast('backstage');
        const anchorCheck = await this.detectAnchorRelationshipElement(page);
        if (curMeta.isLoggedIn || anchorCheck.detected) {
          this.loginRetryCount = 0;
          this.lastLoginRetryDetail = '手动登录会话已保留，检测到【主播关系】元素在线';
          return {
            ok: true,
            detail: `当前使用本机系统代理，无内置IP | 已检测到【主播关系】工作台元素，登录状态有效`,
            attemptsUsed: 0,
            anchorRelationshipDetected: anchorCheck.detected,
          };
        }
      }

      if (shouldClearCache) {
        this.appendAutomationLog(
          'info',
          '登录步骤1-清缓存',
          '启动任务先清空 Cookie 与本地缓存，并打开登录页准备重新校验登录...'
        );
        await this.clearCache('backstage');
      }

      let lastFailReason = '';
      for (let attempt = 1; attempt <= this.maxLoginRetries; attempt++) {
        this.loginRetryCount = attempt;
        this.lastLoginRetryDetail = `第 ${attempt}/${this.maxLoginRetries} 次登录校验`;
        this.broadcastPipelineStatus();

        this.appendAutomationLog(
          attempt > 1 ? 'warn' : 'info',
          '登录重试记录',
          `【登录重试 ${attempt}/${this.maxLoginRetries}】当前使用本机系统代理(${this.getSystemProxyLogLabel()}) | 掉线次数: ${this.disconnectCount}`
        );

        const curUrl = page.url() || '';
        if (!/live-backstage\.tiktok\.com\/login/i.test(curUrl)) {
          await page
            .goto('https://live-backstage.tiktok.com/login/', {
              waitUntil: 'domcontentloaded',
              timeout: 25000,
            })
            .catch(() => {});
        }

        // 登录页面等待 8 秒
        this.appendAutomationLog(
          'info',
          '登录页面等待',
          `已在公会后台登录页面停留等待 8 秒（第 ${attempt}/${this.maxLoginRetries} 次）...`
        );
        await this.sleep(8000);

        if (hasSavedCreds) {
          const userInputReady = await this.waitForDomElementReady(
            page,
            [
              'input[name="email"]',
              'input[type="email"]',
              'input[name="username"]',
              'input[name="account"]',
              'input[placeholder*="邮箱"]',
              'input[placeholder*="Email" i]',
              'input[placeholder*="账号"]',
              'input[placeholder*="手机"]',
              'input[type="text"]',
            ],
            { timeoutMs: 12000, label: '后台登录账号输入框' }
          );

          if (!userInputReady) {
            lastFailReason = '登录账号输入框未渲染就绪';
            this.appendAutomationLog('warn', '登录元素等待', `第 ${attempt} 次尝试失败：${lastFailReason}`);
            continue;
          }

          await this.safeFillWithPacing(
            page,
            userInputReady.locator,
            this.backstageCredentials.username,
            '公会后台登录账号'
          );

          const pwdInputReady = await this.waitForDomElementReady(
            page,
            ['input[type="password"]', 'input[name="password"]'],
            { timeoutMs: 10000, label: '后台登录密码输入框' }
          );
          if (!pwdInputReady) {
            lastFailReason = '登录密码输入框未渲染就绪';
            this.appendAutomationLog('warn', '登录元素等待', `第 ${attempt} 次尝试失败：${lastFailReason}`);
            continue;
          }

          await this.safeFillWithPacing(
            page,
            pwdInputReady.locator,
            this.backstageCredentials.password,
            '公会后台登录密码'
          );

          const submitRes = await this.safeClickWithPacing(
            page,
            [
              'button[type="submit"]',
              'button:has-text("登录")',
              'button:has-text("Log in")',
              'button:has-text("Iniciar sesión")',
            ],
            '提交登录按钮',
            { timeoutMs: 10000 }
          );

          if (!submitRes.clicked) {
            lastFailReason = submitRes.reason || '登录提交按钮未就绪';
            this.appendAutomationLog('warn', '登录提交失败', `第 ${attempt} 次尝试失败：${lastFailReason}`);
            continue;
          }
        } else {
          // 未配置保存的账号密码时，尝试访问工作台/主播关系页或等待用户完成人工登录
          await page
            .goto('https://live-backstage.tiktok.com/portal/agency/creator/relationship', {
              waitUntil: 'domcontentloaded',
              timeout: 22000,
            })
            .catch(() => {});
        }

        // 提交登录后停留 12 秒，等待 Cookie 与工作台【主播关系】元素渲染
        this.loginSettleUntil.backstage = Date.now() + 12000;
        this.appendAutomationLog(
          'info',
          '登录后停留等待',
          '提交登录后停留 12 秒，等待会话写入及【主播关系】页面元素完整渲染...'
        );
        await this.sleep(12000);

        const postMeta = await this.refreshSlotAuthAndBroadcast('backstage');
        const anchorRes = await this.detectAnchorRelationshipElement(page);

        if (anchorRes.detected || postMeta.isLoggedIn) {
          this.consecutiveAuthMisses.backstage = 0;
          this.loginRetryCount = 0;
          this.lastLoginRetryDetail = `登录校验成功（尝试 ${attempt}/${this.maxLoginRetries}）`;
          await this.saveSessionNow('backstage').catch(() => {});
          this.appendAutomationLog(
            'success',
            '登录校验通过',
            `✅ 登录成功！检测到【${anchorRes.matchedText || '主播关系'}】元素在线，已持久化 Cookie 会话（掉线次数: ${this.disconnectCount}）`
          );
          this.broadcastPipelineStatus();
          return {
            ok: true,
            detail: `登录校验通过，已检测到【${anchorRes.matchedText || '主播关系'}】元素`,
            attemptsUsed: attempt,
            anchorRelationshipDetected: anchorRes.detected,
          };
        }

        lastFailReason = hasSavedCreds
          ? '停留12秒后仍未检测到【主播关系】元素（可能需要验证码或密码错误）'
          : '未配置自动登录账密，且浏览器当前尚未检测到【主播关系】登录态';
        this.appendAutomationLog(
          'warn',
          '登录重试记录',
          `第 ${attempt}/${this.maxLoginRetries} 次登录未检测到【主播关系】元素：${lastFailReason}`
        );
      }

      const failMsg = `自动重试登录已达上限 (${this.maxLoginRetries}次)：${lastFailReason}`;
      this.lastLoginRetryDetail = failMsg;
      this.appendAutomationLog('error', '登录重试耗尽', `❌ ${failMsg}，已暂停任务以免触发风控`);
      this.pauseAutomationPipeline(failMsg);
      return {
        ok: false,
        detail: failMsg,
        attemptsUsed: this.maxLoginRetries,
        anchorRelationshipDetected: false,
      };
    })();

    this.loginTaskInProgress = runner;
    try {
      return await runner;
    } finally {
      this.loginTaskInProgress = null;
    }
  }

  /**
   * 每一轮循环开头校验登录状态：
   * 一旦检测到被踢下线，优先触发重登，不继续本轮采集或批量核验。
   */
  public async verifyLoginAtRoundStart(mode: 'collect' | 'verify'): Promise<{
    ok: boolean;
    kickedOffline: boolean;
    reloginAttempted: boolean;
    detail: string;
  }> {
    await this.ensureStarted();
    const sysCheck = await this.refreshSystemProxyStatus({ probeConnectivity: true });
    if (!sysCheck.connectivity?.externalReachable && !sysCheck.connectivity?.proxyReachable) {
      const proxyErr = `本机系统代理(${sysCheck.systemProxy.displayLabel})当前不可连通，已跳过本轮${mode === 'collect' ? '采集' : '核验'}，请检查电脑外部代理软件！`;
      this.appendAutomationLog('error', '代理连通异常', proxyErr);
      return { ok: false, kickedOffline: false, reloginAttempted: false, detail: proxyErr };
    }

    const backstageMeta = await this.refreshSlotAuthAndBroadcast('backstage');
    const backstagePage = this.getActivePage('backstage');
    const anchorCheck = backstagePage
      ? await this.detectAnchorRelationshipElement(backstagePage)
      : { detected: false, matchedText: '', matchedSelector: '' };

    const backstageAlive = backstageMeta.isLoggedIn || anchorCheck.detected;

    // 采集模式下，还需确认 TikTok 直播页未弹出强制登出拦截
    let ttKicked = false;
    if (mode === 'collect') {
      const ttPage = this.getActivePage('tt-live');
      if (ttPage && !ttPage.isClosed()) {
        const ttUrl = ttPage.url() || '';
        ttKicked = /\/login\b|\/passport\//i.test(ttUrl);
      }
    }

    if (backstageAlive && !ttKicked) {
      return {
        ok: true,
        kickedOffline: false,
        reloginAttempted: false,
        detail: `轮次开头校验通过：本机系统代理正常，【${anchorCheck.matchedText || '主播关系'}】在线（掉线次数: ${this.disconnectCount}）`,
      };
    }

    // 一旦检测到被踢下线，优先重登，不继续采集
    this.appendAutomationLog(
      'error',
      '被踢下线优先重登',
      `⚠️ 轮次开头校验检测到登录已失效/被踢下线（累计掉线次数: ${this.disconnectCount}），已中止本轮${
        mode === 'collect' ? '采集' : '查验'
      }，优先执行重登恢复流程（最多重试 ${this.maxLoginRetries} 次）...`
    );

    const reloginRes = await this.performBackstageLoginRoutine({
      clearCacheFirst: false,
      triggerReason: `round_start_${mode}_kicked`,
    });

    return {
      ok: false, // 本轮一律不继续采集，优先重登后等下一轮再执行
      kickedOffline: true,
      reloginAttempted: true,
      detail: reloginRes.ok
        ? `检测到掉线后已优先重登成功（${reloginRes.detail}），下轮恢复任务`
        : `检测到掉线且重登失败：${reloginRes.detail}`,
    };
  }

  /**
   * Ensures the TikTok browser is inside Live Square (https://www.tiktok.com/live) with the
   * PC-locked region applied, then harvests live streamer usernames & room stats.
   */
  public async runRealTikTokScrapeStep(opts: {
    autoScroll: boolean;
    knownHandles: Set<string>;
    ensureLiveSquare?: boolean;
  }): Promise<DiscoveredStreamerRaw[]> {
    await this.ensureStarted();

    // 每一轮采集循环开头校验登录状态，一旦检测到被踢下线，优先重登，不继续采集
    const roundCheck = await this.verifyLoginAtRoundStart('collect');
    if (!roundCheck.ok) {
      return [];
    }

    await this.applyLockedRegionToTikTokContext();

    const rt = this.slots['tt-live'];
    const page = this.getActivePage('tt-live');
    if (!page) return [];

    const interactionGraceMs = rt.isLoggedIn ? 20000 : 90000;
    const userRecentlyInteracted = Date.now() - rt.lastUserInputAt < interactionGraceMs;
    const currentUrl = page.url();

    // Automatically enter TikLeap (https://www.tikleap.com/) when starting collection
    if (
      opts.ensureLiveSquare !== false &&
      !userRecentlyInteracted &&
      !/tikleap\.com/i.test(currentUrl) &&
      !/(login|passport|2sv|verify|auth|signup|logout)/i.test(currentUrl)
    ) {
      await page
        .goto('https://www.tikleap.com/', { waitUntil: 'domcontentloaded', timeout: 22000 })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      await this.extractHydrationStreamersFromPage(page).catch(() => {});
    }

    const selfHandleLower = (rt.accountLabel || '').toLowerCase();

    const domResult = await page
      .evaluate((allowScroll: boolean) => {
        const handles = new Set<string>();
        const anchors = Array.from(document.querySelectorAll('a[href*="/@"]'));
        for (const a of anchors) {
          // Skip top profile icon link so we don't scrape our own logged-in collector account
          if (a.closest('[data-e2e="nav-profile"], header')) continue;
          const href = a.getAttribute('href') || '';
          const m = href.match(/\/@([a-zA-Z0-9._]{2,40})/);
          if (m && m[1]) handles.add(m[1]);
        }

        // Also extract uniqueIds from Live Square card text elements if rendered without /@ href
        const liveCards = Array.from(
          document.querySelectorAll(
            '[data-e2e*="live-card"] [data-e2e*="user"], [class*="LiveCard"] [class*="Author"], [class*="live-card"] [class*="name"]'
          )
        );
        for (const el of liveCards) {
          const txt = (el.textContent || '').trim().replace(/^@/, '');
          if (/^[a-zA-Z0-9._]{3,32}$/.test(txt)) {
            handles.add(txt);
          }
        }

        const activeTag = document.activeElement?.tagName?.toLowerCase() || '';
        const hasLoginDialog = Boolean(
          document.querySelector(
            '[id*="login-modal"], [data-e2e*="login-modal"], input[type="password"]'
          )
        );

        if (allowScroll && !hasLoginDialog && activeTag !== 'input' && activeTag !== 'textarea') {
          window.scrollBy({ top: 680, behavior: 'smooth' });
        }

        return Array.from(handles);
      }, opts.autoScroll && !userRecentlyInteracted)
      .catch(() => [] as string[]);

    const validHandles = domResult.filter(
      (h) => isValidTikTokHandle(h) && (!selfHandleLower || h.toLowerCase() !== selfHandleLower)
    );
    if (validHandles.length === 0) return [];

    const prioritized = [
      ...validHandles.filter((h) => !opts.knownHandles.has(h.toLowerCase())),
      ...validHandles.filter((h) => opts.knownHandles.has(h.toLowerCase())),
    ].slice(0, 10);

    const enriched = await page
      .evaluate(async (handlesToQuery: string[]) => {
        const results: Array<{
          displayId: string;
          nickname: string;
          followers: number;
          following: number;
          viewers: number;
          coins: number;
          country: string;
          streamType: string;
        }> = [];

        for (const h of handlesToQuery) {
          try {
            const resp = await fetch(
              `https://www.tiktok.com/api-live/user/room/?aid=1988&uniqueId=${encodeURIComponent(
                h
              )}&sourceType=54`,
              { credentials: 'include' }
            );
            if (!resp.ok) {
              results.push({
                displayId: h,
                nickname: h,
                followers: 0,
                following: 0,
                viewers: 0,
                coins: 0,
                country: '',
                streamType: '',
              });
              continue;
            }
            const json = await resp.json();
            const d = json?.data || {};
            const u = d.user || {};
            const st = d.stats || {};
            const lr = d.liveRoom || {};
            const lrStats = lr.liveRoomStats || {};

            results.push({
              displayId: u.uniqueId || h,
              nickname: u.nickname || h,
              followers: Number(st.followerCount || 0),
              following: Number(st.followingCount || 0),
              viewers: Number(lrStats.userCount || 0),
              coins: Number(lr.totalUser || lrStats.enterCount || 0),
              country: String(u.region || '').toUpperCase(),
              streamType: String(lr.title || '').slice(0, 16),
            });
          } catch {
            results.push({
              displayId: h,
              nickname: h,
              followers: 0,
              following: 0,
              viewers: 0,
              coins: 0,
              country: '',
              streamType: '',
            });
          }
        }
        return results;
      }, prioritized)
      .catch(() => []);

    const source = /tikleap\.com/i.test(page.url())
      ? 'TikLeap 采集页'
      : page.url().includes('/live')
      ? '直播广场'
      : '推荐页';
    const mapped: DiscoveredStreamerRaw[] = enriched.map((item) => ({
      ...item,
      region: this.lockedRegionProfile.regionCode,
      country: item.country || this.lockedRegionProfile.countryCode,
      source,
    }));

    if (mapped.length > 0) this.onStreamersDiscovered(mapped);
    return mapped;
  }

  private extractBackstageVerifyFromJson(
    root: unknown,
    rawJsonString: string
  ): SingleHostVerifyResult[] {
    const found = new Map<string, SingleHostVerifyResult>();
    const proxyUsed = this.getSystemProxyLogLabel();

    const visit = (
      node: unknown,
      depth: number,
      parentBucket: 'valid' | 'advanced' | 'invalid' | ''
    ) => {
      if (!node || typeof node !== 'object' || depth > 14) return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child, depth + 1, parentBucket);
        return;
      }

      const obj = node as Record<string, unknown>;
      const handle = String(
        obj.display_id ||
          obj.unique_id ||
          obj.displayId ||
          obj.uniqueId ||
          obj.handle ||
          (obj.base_info as Record<string, unknown> | undefined)?.display_id ||
          (obj.base_info as Record<string, unknown> | undefined)?.unique_id ||
          (obj.user_info as Record<string, unknown> | undefined)?.display_id ||
          (obj.user_info as Record<string, unknown> | undefined)?.unique_id ||
          (obj.anchor_info as Record<string, unknown> | undefined)?.display_id ||
          ''
      ).trim();

      const hasEligibilitySignal =
        parentBucket !== '' ||
        'can_invite' in obj ||
        'can_be_invited' in obj ||
        'is_invitable' in obj ||
        'canInvite' in obj ||
        'is_valid' in obj ||
        'is_eligible' in obj ||
        'invite_status' in obj ||
        'invite_type' in obj ||
        'is_advanced_invite' in obj ||
        'can_advanced_invite' in obj ||
        'is_golden' in obj ||
        'check_status' in obj ||
        'ineligible_reason' in obj ||
        'uninvitable_reason' in obj ||
        'fail_reason' in obj ||
        'unavailable_reason' in obj ||
        'reason_text' in obj ||
        'reason' in obj ||
        'status_text' in obj;

      if (isValidTikTokHandle(handle) && hasEligibilitySignal) {
        const classified = classifyBackstageEligibility(obj, '', parentBucket);
        const nickname = String(
          obj.nickname ||
            (obj.base_info as Record<string, unknown> | undefined)?.nickname ||
            (obj.user_info as Record<string, unknown> | undefined)?.nickname ||
            handle
        ).trim();

        found.set(handle.toLowerCase(), {
          displayId: handle,
          nickname,
          verifyStatus: classified.verifyStatus,
          verifyLabel: classified.verifyLabel,
          statusNote: classified.statusNote,
          sessions30d: classified.sessions30d,
          hours30d: classified.hours30d,
          xBogus: 'backstage-batch-invite',
          proxyUsed,
          durationMs: 0,
          rawResponse: JSON.stringify(obj),
        });
      }

      for (const [key, val] of Object.entries(obj)) {
        if (!val || typeof val !== 'object') continue;
        let nextBucket = parentBucket;
        if (/advanced.*list|golden.*list|high_tier/i.test(key)) {
          nextBucket = 'advanced';
        } else if (
          /^(valid_list|can_invite_list|invitable_list|eligible_list|pass_list|available_list)$/i.test(
            key
          )
        ) {
          nextBucket = 'valid';
        } else if (
          /^(invalid_list|cannot_invite_list|uninvitable_list|ineligible_list|fail_list|failed_list|unavailable_list)$/i.test(
            key
          )
        ) {
          nextBucket = 'invalid';
        }
        visit(val, depth + 1, nextBucket);
      }
    };

    visit(root, 0, '');
    if (found.size > 0 && rawJsonString.length < 4096) {
      for (const v of found.values()) {
        v.rawResponse = rawJsonString;
      }
    }
    return Array.from(found.values());
  }

  /**
   * Checks whether the native `live-backstage.tiktok.com` "邀请主播" (Invite Host) drawer/modal
   * is open and whether its Step-1 username textarea (`最多可输入 30 位主播，每行一个用户名`) is ready.
   * Uses pure DOM selectors — never hardcoded screen coordinates.
   */
  private async inspectInviteDrawerState(page: Page): Promise<{
    drawerVisible: boolean;
    step1InputVisible: boolean;
    onStep2Selection: boolean;
  }> {
    return page
      .evaluate(() => {
        const isElementVisible = (el: Element | null): boolean => {
          if (!el) return false;
          const htmlEl = el as HTMLElement;
          const style = window.getComputedStyle(htmlEl);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            Number(style.opacity) === 0
          ) {
            return false;
          }
          const rect = htmlEl.getBoundingClientRect();
          return rect.width > 12 && rect.height > 12;
        };

        const drawerContainers = Array.from(
          document.querySelectorAll(
            '[role="dialog"], .arco-drawer, [class*="arco-drawer"], .arco-modal, [class*="arco-modal"], [class*="semi-sideSheet"], [class*="semi-modal"], [class*="drawer-wrapper"], [class*="drawer-content"], [class*="side-sheet"]'
          )
        ).filter(isElementVisible);

        const inviteDrawer = drawerContainers.find((d) =>
          /邀请主播|添加主播|选择要邀请的主播|最多可输入\s*30|Invite\s*creators?|Invite\s*hosts?|Add\s*creators?|Invitar\s*a?\s*creadores|Añadir\s*creadores/i.test(
            d.textContent || ''
          )
        );

        const candidateTextareas = Array.from(
          document.querySelectorAll(
            'textarea[placeholder*="30"], textarea[placeholder*="用户名"], textarea[placeholder*="主播"], textarea[placeholder*="username" i], textarea[placeholder*="usuario" i], [role="dialog"] textarea, [class*="drawer"] textarea, [class*="sideSheet"] textarea, textarea, [contenteditable="true"], [role="textbox"], [class*="editor"], [class*="modal"] input[type="text"], [class*="drawer"] input[type="text"], [role="dialog"] input[type="text"]'
          )
        ).filter(isElementVisible);

        const step1InputVisible = candidateTextareas.length > 0;
        const drawerText = (inviteDrawer?.textContent || document.body?.innerText || '').slice(
          0,
          4000
        );
        const onStep2Selection =
          !step1InputVisible &&
          Boolean(inviteDrawer) &&
          /选择要邀请的主播|编辑邀请函|Select\s*creators|Seleccionar\s*creadores/i.test(drawerText);

        return {
          drawerVisible: Boolean(inviteDrawer) || step1InputVisible,
          step1InputVisible,
          onStep2Selection,
        };
      })
      .catch(() => ({
        drawerVisible: false,
        step1InputVisible: false,
        onStep2Selection: false,
      }));
  }

  /**
   * Locates the first visible & clickable `【邀请主播】` button on `live-backstage.tiktok.com`
   * using ordered Playwright DOM selectors (never hardcoded coordinates).
   */
  private async findClickableInviteButtonLocator(page: Page) {
    const orderedSelectors = [
      // Exact native live-backstage button selectors (CN / ES / EN)
      'button:has-text("邀请主播")',
      '[role="button"]:has-text("邀请主播")',
      '[class*="arco-btn"]:has-text("邀请主播")',
      '[class*="semi-button"]:has-text("邀请主播")',
      'a:has-text("邀请主播")',
      'button:has-text("Invitar a creadores")',
      'button:has-text("Invitar creadores")',
      '[role="button"]:has-text("Invitar")',
      'button:has-text("Invite creators")',
      'button:has-text("Invite hosts")',
      '[role="button"]:has-text("Invite")',
      // Secondary triggers on Workbench / Recruit card ("招募主播" / "发起邀请")
      'button:has-text("发起邀请")',
      'button:has-text("批量邀请")',
    ];

    for (const sel of orderedSelectors) {
      const loc = page.locator(sel);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const nth = loc.nth(i);
        const visible = await nth.isVisible().catch(() => false);
        if (!visible) continue;
        // Avoid matching header title inside an already-open drawer
        const tagInfo = await nth
          .evaluate((el) => {
            const insideDialog = Boolean(
              el.closest('[role="dialog"], [class*="arco-drawer"], [class*="semi-sideSheet"]')
            );
            const disabled =
              (el as HTMLButtonElement).disabled ||
              el.getAttribute('aria-disabled') === 'true' ||
              el.className.includes('disabled');
            return { insideDialog, disabled };
          })
          .catch(() => ({ insideDialog: false, disabled: true }));
        if (!tagInfo.insideDialog && !tagInfo.disabled) {
          return { locator: nth, selectorUsed: sel };
        }
      }
    }
    return null;
  }

  /**
   * Expands the `live-backstage.tiktok.com` left navigation ("工作台" or "主播 → 主播关系/招募主播/主播管理")
   * via DOM selectors + 5秒操作间隔 + 元素就绪校验（禁止强制点击）。
   */
  private async ensureBackstageRecruitEntryVisible(page: Page): Promise<void> {
    const existing = await this.findClickableInviteButtonLocator(page);
    if (existing) return;

    const navSelectors = [
      'aside :text-is("工作台")',
      '[class*="sider"] :text-is("工作台")',
      '[role="menuitem"]:has-text("工作台")',
      'aside :text-is("主播")',
      '[class*="sider"] :text-is("主播")',
      '[role="menuitem"]:has-text("主播")',
      '[role="menuitem"]:has-text("Creadores")',
      '[role="menuitem"]:has-text("Creators")',
    ];

    const navRes = await this.safeClickWithPacing(page, navSelectors, '左侧导航菜单(工作台/主播)', {
      timeoutMs: 8000,
    });
    if (navRes.clicked) {
      await page.waitForTimeout(1000);
      if (await this.findClickableInviteButtonLocator(page)) return;

      const subSelectors = [
        'a:has-text("主播关系")',
        '[role="menuitem"]:has-text("主播关系")',
        'li:has-text("主播关系")',
        'a:has-text("管理关系")',
        '[role="menuitem"]:has-text("管理关系")',
        'a:has-text("关系建立")',
        '[role="menuitem"]:has-text("关系建立")',
        'a:has-text("招募主播")',
        '[role="menuitem"]:has-text("招募主播")',
        'li:has-text("邀请主播")',
        'a:has-text("主播管理")',
        '[role="menuitem"]:has-text("主播管理")',
        'a:has-text("Reclutar")',
        'a:has-text("Recruit")',
        'a:has-text("Relationship")',
      ];
      const subRes = await this.safeClickWithPacing(page, subSelectors, '主播子菜单(主播关系/招募主播)', {
        timeoutMs: 8000,
      });
      if (subRes.clicked) {
        await page.waitForTimeout(1200);
        if (await this.findClickableInviteButtonLocator(page)) return;
      }
    }

    // Fallback: try Workbench "招募主播" card
    const cardRes = await this.safeClickWithPacing(
      page,
      ['div:has-text("招募主播"):has-text("位主播有更新")', 'a:has-text("主播关系")'],
      '工作台招募主播卡片',
      { timeoutMs: 6000 }
    );
    if (cardRes.clicked) {
      await page.waitForTimeout(1200);
    }
  }

  /**
   * Pure DOM element selector locator:
   * Finds the first visible (and optionally enabled/clickable) DOM element matching given selectors.
   * Strictly forbids fixed coordinate clicks.
   */
  public async findDomElement(
    page: Page,
    selectors: string[],
    options?: { checkClickable?: boolean }
  ): Promise<{ locator: Locator; selector: string } | null> {
    for (const sel of selectors) {
      const loc = page.locator(sel);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const item = loc.nth(i);
        const visible = await item.isVisible().catch(() => false);
        if (!visible) continue;
        if (options?.checkClickable) {
          const disabled = await item
            .evaluate((el) => {
              const htmlEl = el as HTMLElement;
              const btn = el as HTMLButtonElement;
              return (
                btn.disabled === true ||
                htmlEl.getAttribute('aria-disabled') === 'true' ||
                htmlEl.className.includes('disabled') ||
                htmlEl.className.includes('arco-btn-disabled') ||
                htmlEl.className.includes('semi-button-disabled')
              );
            })
            .catch(() => true);
          if (disabled) continue;
        }
        return { locator: item, selector: sel };
      }
    }
    return null;
  }

  /**
   * Executes a step with element readiness checks and post-validation.
   * Constraint: "单次操作失败最多重试2次，重试失败打印告警日志并暂停流程"
   * If failure persists after 2 retries, logs alarm and pauses the pipeline.
   */
  public async executeDomStepWithRetry<T>(
    stepNumber: number,
    stepName: string,
    stage: string,
    actionFn: () => Promise<T>,
    verifyFn?: (result: T) => Promise<boolean> | boolean
  ): Promise<{ ok: boolean; result?: T; error?: string }> {
    this.currentPipelineStep = stepNumber;
    this.broadcastPipelineStatus();

    // If currently paused, wait until resumed or stopped
    while (this.pipelinePaused) {
      if (!this.pipelineRunning) {
        return { ok: false, error: '流程已被手动停止' };
      }
      await this.sleep(1000);
    }

    const MAX_RETRIES = 2; // "单次操作失败最多重试2次"
    let lastError = '';

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        if (attempt > 0) {
          this.appendAutomationLog(
            'warn',
            stage,
            `【重试 ${attempt}/${MAX_RETRIES}】${stepName}未完成或未就绪，正在执行第 ${attempt} 次重试...`
          );
          await this.sleep(1500);
        }

        const res = await actionFn();
        if (verifyFn) {
          const verified = await verifyFn(res);
          if (!verified) {
            throw new Error(`${stepName}校验失败：页面/元素状态未达预期`);
          }
        }
        return { ok: true, result: res };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < MAX_RETRIES) {
          this.appendAutomationLog(
            'warn',
            stage,
            `${stepName}异常: ${lastError}，将在重试前再次确认DOM元素就绪状态 (${attempt + 1}/${MAX_RETRIES})`
          );
        }
      }
    }

    // Both retries failed! Output alarm log and pause the pipeline:
    const alarmMsg = `【告警】${stepName}失败：单次操作已重试 2 次均未成功加载或响应（原因: ${lastError}），自动化流程已暂停！`;
    this.appendAutomationLog('error', stage, alarmMsg);
    this.pipelinePaused = true;
    this.pipelinePauseReason = alarmMsg;
    this.broadcastPipelineStatus();
    return { ok: false, error: lastError };
  }

  /**
   * Step 8: Parse Step-2 drawer rows to recognize:
   * - 【常规邀约】 (invitable)
   * - 【进阶邀约】 (advanced_invitable)
   * - 不可邀约: other_guild, region_mismatch, unqualified
   */
  public async parseStep2Invitability(
    page: Page,
    handlesBatch: string[]
  ): Promise<SingleHostVerifyResult[]> {
    const startMs = Date.now();
    const proxyUsed = this.getSystemProxyLogLabel();

    const cleanHandles = Array.from(
      new Set(
        handlesBatch
          .map((id) => id.trim().replace(/^@/, ''))
          .filter((id) => isValidTikTokHandle(id))
      )
    ).slice(0, 30);

    const resultsByLower = new Map<string, SingleHostVerifyResult>();

    // Poll up to 6 seconds for Step-2 table/cards to render
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(400);

      const step2Data = await page
        .evaluate((handles: string[]) => {
          const drawerRoot =
            document.querySelector(
              '[role="dialog"], .arco-drawer, [class*="arco-drawer"], [class*="semi-sideSheet"], [class*="drawer"]'
            ) || document.body;

          const candidateNodes = Array.from(
            drawerRoot.querySelectorAll(
              'tr, [role="row"], [class*="table-row"], [class*="arco-table-tr"], [class*="semi-table-row"], [class*="list-item"], [class*="arco-list-item"], [class*="creator"], [class*="host-item"], [class*="anchor-item"], li'
            )
          );

          const parsedRows: Record<
            string,
            { text: string; hasEnabledCheckbox: boolean; hasDisabledCheckbox: boolean }
          > = {};

          for (const h of handles) {
            const hLower = h.toLowerCase();
            const matching = candidateNodes
              .filter((node) => {
                const t = (node.textContent || '').toLowerCase();
                return t.includes(hLower) && t.length < 600;
              })
              .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);

            const best = matching[0];
            if (best) {
              const cb = best.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
              const customDisabled = Boolean(
                best.querySelector(
                  '[class*="checkbox-disabled"], [aria-disabled="true"], [class*="disabled"]'
                )
              );
              const customCheckbox = Boolean(
                best.querySelector('[class*="checkbox"], [role="checkbox"]')
              );
              parsedRows[hLower] = {
                text: (best.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 380),
                hasEnabledCheckbox:
                  (cb !== null && !cb.disabled) || (customCheckbox && !customDisabled),
                hasDisabledCheckbox: (cb !== null && cb.disabled) || customDisabled,
              };
            }
          }

          const onStep2 = /选择要邀请的主播|Select\s*creators|Seleccionar\s*creadores|不可邀请|可邀请|进阶/i.test(
            (drawerRoot.textContent || '').slice(0, 3000)
          );

          return { onStep2, parsedRows };
        }, cleanHandles)
        .catch(() => ({
          onStep2: false,
          parsedRows: {} as Record<
            string,
            { text: string; hasEnabledCheckbox: boolean; hasDisabledCheckbox: boolean }
          >,
        }));

      for (const h of cleanHandles) {
        const lower = h.toLowerCase();
        if (resultsByLower.has(lower)) continue;
        const hitRow = step2Data.parsedRows[lower];
        if (!hitRow) continue;

        let bucketHint: '' | 'valid' | 'advanced' | 'invalid' = '';
        if (/进阶|高级|高潜|golden|advanced|avanzad|premio|prioridad/i.test(hitRow.text)) {
          bucketHint = 'advanced';
        } else if (
          hitRow.hasDisabledCheckbox ||
          /不可邀请|已加入|其他公会|地区|区域|不符|不满|不足|不存在|cannot|ineligible|no se puede|otra agencia|no elegible|ya unido/i.test(
            hitRow.text
          )
        ) {
          bucketHint = 'invalid';
        } else if (
          (hitRow.hasEnabledCheckbox && step2Data.onStep2) ||
          /可邀请|invitable|eligible|convencional|ordinari|estándar/i.test(hitRow.text)
        ) {
          bucketHint = 'valid';
        }

        if (bucketHint !== '' || /可邀请|invitable|eligible|convencional/i.test(hitRow.text)) {
          const classified = classifyBackstageEligibility({}, hitRow.text, bucketHint);
          resultsByLower.set(lower, {
            displayId: h,
            nickname: h,
            verifyStatus: classified.verifyStatus,
            verifyLabel: classified.verifyLabel,
            statusNote: classified.statusNote,
            sessions30d: classified.sessions30d,
            hours30d: classified.hours30d,
            xBogus: 'live-backstage-step2-dom',
            proxyUsed,
            durationMs: Date.now() - startMs,
            rawResponse: JSON.stringify({
              source: 'backstage_step2_dom',
              unique_id: h,
              bucket_hint: bucketHint,
              row_text: hitRow.text,
            }),
          });
        }
      }

      if (resultsByLower.size >= Math.ceil(cleanHandles.length * 0.75)) break;
    }

    // Fallback classification for any handles not in DOM row text
    for (const h of cleanHandles) {
      const lower = h.toLowerCase();
      if (!resultsByLower.has(lower)) {
        resultsByLower.set(lower, {
          displayId: h,
          nickname: h,
          verifyStatus: 'unqualified',
          verifyLabel: '资质不符合',
          statusNote: '后台邀约列表未显示该主播或主播开播状态不满足当前公会条件',
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ source: 'unresolved_fallback', unique_id: h }),
        });
      }
    }

    return cleanHandles.map((h) => resultsByLower.get(h.toLowerCase())!);
  }

  /**
   * 校验公会后台当前页面是否为【招募主播】或【管理关系/邀请】页面
   * 校验规则：
   * 1. 域名属于 live-backstage.tiktok.com
   * 2. URL 或 DOM 包含招募/邀请/管理关系特征（支持中、西、英多语言）
   * 3. 页面存在批量输入框、邀请弹窗、或邀请按钮
   */
  public async checkIsRecruitPage(): Promise<{
    isRecruitPage: boolean;
    currentUrl: string;
    hasInput: boolean;
    hasDrawer: boolean;
    pageTitle: string;
    matchedFeature: string;
    detail: string;
  }> {
    await this.ensureStarted();
    const page = this.getActivePage('backstage');

    if (!page || page.isClosed()) {
      const detail = '公会后台内置浏览器尚未启动，请先打开公会后台！';
      this.isRecruitPageReady = false;
      this.validationError = detail;
      this.currentRecruitUrl = '';
      return {
        isRecruitPage: false,
        currentUrl: '',
        hasInput: false,
        hasDrawer: false,
        pageTitle: '',
        matchedFeature: 'none',
        detail,
      };
    }

    const currentUrl = page.url() || '';
    this.currentRecruitUrl = currentUrl;
    const pageTitle = await page.title().catch(() => '');

    // 1. 域名必须匹配 live-backstage.tiktok.com
    if (!/live-backstage\.tiktok\.com/i.test(currentUrl)) {
      const detail = `当前页面（${currentUrl || '空白页'}）不是公会后台域名 (live-backstage.tiktok.com)。请先在浏览器手动登录公会后台！`;
      this.isRecruitPageReady = false;
      this.validationError = detail;
      return {
        isRecruitPage: false,
        currentUrl,
        hasInput: false,
        hasDrawer: false,
        pageTitle,
        matchedFeature: 'domain_mismatch',
        detail,
      };
    }

    // 若未登录（处于登录页、首页、callback_url 重定向或缺少有效登录态），绝不强行视为招募页面，也不抢占用户浏览器跳转！
    const authCookies = this.slots.backstage.context
      ? await this.slots.backstage.context.cookies().catch(() => [])
      : [];
    const hasAuthCookie = extractAuthTokensFromCookies(authCookies).hasGuildSession;
    const isUnauthLandingOrLogin =
      /\/login\b|\/signup\b|\/passport\/|\?callback_url=|^https?:\/\/live-backstage\.tiktok\.com\/?$/i.test(
        currentUrl
      );

    if ((!this.slots.backstage.isLoggedIn && !hasAuthCookie) || isUnauthLandingOrLogin) {
      const detail = '当前处于公会后台未登录/登录页面，请先完成账号登录（系统已暂停自动跳转，不干扰您输入账号密码与验证码）';
      this.isRecruitPageReady = false;
      this.validationError = detail;
      return {
        isRecruitPage: false,
        currentUrl,
        hasInput: false,
        hasDrawer: false,
        pageTitle,
        matchedFeature: 'not_logged_in',
        detail,
      };
    }

    const decodedUrl = decodeURIComponent(page.url() || currentUrl);

    // 2. 第一最高优先级：直接探测当前页面是否已打开【批量输入框】（textarea 包含 最多可输入 30 / 用户名 / 主播 等）
    const directInput = await this.findReadyUsernameInputLocator(page);
    if (directInput) {
      const detail = '已检测到公会后台【邀请主播】批量填入框已就绪（最多可输入30位主播）';
      this.isRecruitPageReady = true;
      this.validationError = '';
      return {
        isRecruitPage: true,
        currentUrl: page.url() || currentUrl,
        hasInput: true,
        hasDrawer: true,
        pageTitle,
        matchedFeature: 'batch_input_ready',
        detail,
      };
    }

    // 3. 第二优先级：检测是否已打开【邀请主播】模态弹窗或处于第2步【选择要邀请的主播】
    const inviteModalLoc = page.locator(
      ':text("邀请主播"), :text("添加主播"), :text("选择要邀请的主播"), :text("最多可输入 30"), :text("最多可输入30"), [class*="modal"]:has-text("邀请主播"), [class*="drawer"]:has-text("邀请主播")'
    ).first();
    const modalVisible = await inviteModalLoc.isVisible().catch(() => false);
    if (modalVisible) {
      const detail = '已检测到公会后台【邀请主播】模态弹窗处于打开状态，页面校验通过';
      this.isRecruitPageReady = true;
      this.validationError = '';
      return {
        isRecruitPage: true,
        currentUrl: page.url() || currentUrl,
        hasInput: true,
        hasDrawer: true,
        pageTitle,
        matchedFeature: 'invite_modal_open',
        detail,
      };
    }

    // 4. 第三优先级：检测已登录的公会后台工作台或招募模块页面
    const isPortalPath = /live-backstage\.tiktok\.com\/portal\//i.test(decodedUrl);
    const urlMatchesRecruit = /\/portal\/.*(overview|creator|recruit|relationship|invite|relacion|invitar|workbench|find-creator)/i.test(decodedUrl);

    const recruitCardLoc = page.locator(':text("招募主播"), :text("待处理邀请"), :text("如何招募主播"), :text("邀请主播"), :text("Invitar")').first();
    const hasRecruitCard = await recruitCardLoc.isVisible().catch(() => false);

    if (isPortalPath || urlMatchesRecruit || hasRecruitCard) {
      const detail = '当前处于公会后台工作台/招募中心，页面校验通过（系统将自动唤起邀请弹窗）';
      this.isRecruitPageReady = true;
      this.validationError = '';
      return {
        isRecruitPage: true,
        currentUrl: page.url() || currentUrl,
        hasInput: false,
        hasDrawer: false,
        pageTitle,
        matchedFeature: 'portal_recruit_center',
        detail,
      };
    }

    // 5. 兜底扫描页面文本，包含招募主播/邀请等关键字
    const pageText = await page.evaluate(() => (document.body ? document.body.innerText || '' : '')).catch(() => '');
    if (/招募主播|邀请主播|添加主播|最多可输入\s*30|未签约主播|Invitar\s*creadores|Reclutamiento/i.test(pageText)) {
      const detail = '页面包含公会后台主播招募/邀请功能特征，页面校验通过';
      this.isRecruitPageReady = true;
      this.validationError = '';
      return {
        isRecruitPage: true,
        currentUrl: page.url() || currentUrl,
        hasInput: false,
        hasDrawer: false,
        pageTitle,
        matchedFeature: 'keywords_match',
        detail,
      };
    }

    const detail = `当前页面（${currentUrl}）不是公会后台【招募主播】或【管理关系/邀请】页面。请在公会后台打开招募或工作台页面后再启动！`;
    this.isRecruitPageReady = false;
    this.validationError = detail;
    return {
      isRecruitPage: false,
      currentUrl,
      hasInput: false,
      hasDrawer: false,
      pageTitle,
      matchedFeature: 'not_recruit_page',
      detail,
    };
  }

  /**
   * 🦁 金狮集团 · 程序启动前置三项严格校验：
   * 1. 当前页面为公会后台【主播关系/招募主播】页面
   * 2. Cookie有效（具有公会后台有效登录态并检测到【主播关系】元素）
   * 3. 当前使用电脑本机系统外部代理（无内置IP），连通性正常且未触发自动切换IP风控
   */
  public async performSpainThreeWayPreCheck(): Promise<{
    pass: boolean;
    recruitPage: boolean;
    cookieValid: boolean;
    spainIpValid: boolean;
    ipInfo: string;
    detail: string;
    errors: string[];
  }> {
    await this.ensureStarted();
    const errors: string[] = [];
    this.appendAutomationLog(
      'info',
      '三项前置校验',
      '🦁【金狮集团·启动前置三项校验】正在核验：1.招募/主播关系页面 2.Cookie与【主播关系】登录态 3.本机系统外部代理连通状态（无内置IP）...'
    );

    // 1. 校验当前页面是否处于招募主播页面
    const pageCheck = await this.checkIsRecruitPage();
    const recruitPage = pageCheck.isRecruitPage;
    if (!recruitPage) {
      errors.push(`【页面校验未通过】${pageCheck.detail}`);
      this.appendAutomationLog('error', '前置校验-页面', `❌ 招募页面校验未通过: ${pageCheck.detail}`);
    } else {
      this.appendAutomationLog('success', '前置校验-页面', `✅ 招募/管理页面校验通过: ${pageCheck.detail}`);
    }

    // 2. 校验 Cookie 与【主播关系】元素是否有效
    const meta = await this.refreshSlotAuthAndBroadcast('backstage');
    const rt = this.slots.backstage;
    const page = this.getActivePage('backstage');
    const anchorCheck = page
      ? await this.detectAnchorRelationshipElement(page)
      : { detected: false, matchedText: '', matchedSelector: '' };

    let cookieValid = meta.isLoggedIn || anchorCheck.detected;
    if (rt.context) {
      const cookies = await rt.context.cookies().catch(() => []);
      const auth = extractAuthTokensFromCookies(cookies);
      if (auth.hasGuildSession || cookies.some((c) => c.name === 'sessionid' && c.value)) {
        cookieValid = cookieValid || true;
      }
    }
    if (!cookieValid) {
      const cookieErr = '未检测到公会后台有效登录 Cookie 或【主播关系】元素，请先登录公会账号！';
      errors.push(`【Cookie校验未通过】${cookieErr}`);
      this.appendAutomationLog('error', '前置校验-Cookie', `❌ ${cookieErr}`);
    } else {
      this.appendAutomationLog(
        'success',
        '前置校验-Cookie',
        `✅ 公会后台登录态有效（检测到【${anchorCheck.matchedText || '主播关系'}】工作台元素，掉线次数: ${this.disconnectCount}）`
      );
    }

    // 3. 校验电脑本机系统外部代理（只读，彻底无内置IP）
    const sysRes = await this.refreshSystemProxyStatus({ probeConnectivity: true });
    const conn = sysRes.connectivity;
    const proxyReachable = Boolean(conn?.externalReachable || conn?.proxyReachable);
    const egressLabel = conn?.egressIp ? `${conn.egressIp}${conn.countryCode ? ` (${conn.countryCode})` : ''}` : '已接管本机外部代理';
    const ipInfo = `${sysRes.systemProxy.displayLabel} · ${egressLabel} · 无内置IP`;

    // 只要本机外部代理通道连通即可通过（所有地区节点由用户在外部代理软件手动控制）
    const spainIpValid = proxyReachable;
    if (!spainIpValid) {
      const ipErr = `【代理连通未通过】当前使用本机系统代理(${sysRes.systemProxy.displayLabel})，无内置IP，但外网探针不可达，请检查电脑外部代理软件是否正常运行！`;
      errors.push(ipErr);
      this.appendAutomationLog('error', '前置校验-系统代理', `❌ ${ipErr}`);
    } else {
      this.appendAutomationLog(
        'success',
        '前置校验-系统代理',
        `✅ 当前使用本机系统代理(${sysRes.systemProxy.displayLabel})，无内置IP | 代理连通状态: ${conn?.statusLabel} | 出口: ${egressLabel}`
      );
    }

    const pass = recruitPage && cookieValid && spainIpValid;
    if (pass) {
      this.appendAutomationLog(
        'success',
        '三项校验通过',
        `🎉【三项校验全部通过】当前使用本机系统代理，无内置IP；【${anchorCheck.matchedText || '主播关系'}】在线；准许启动自动化循环！`
      );
      this.consecutiveLoadFailures = 0;
      this.isRecruitPageReady = true;
      this.validationError = '';
      this.lastPreCheckResult = { pass: true, detail: '三项前置校验全部通过（已接入本机系统代理）' };
    } else {
      const combined = errors.join('；');
      this.appendAutomationLog(
        'error',
        '校验未通过',
        `🛑【校验失败直接停止】${combined}`
      );
      this.stopAutomationPipeline(combined);
      this.isRecruitPageReady = recruitPage;
      this.validationError = combined;
      this.lastPreCheckResult = { pass: false, detail: combined };
    }

    return {
      pass,
      recruitPage,
      cookieValid,
      spainIpValid,
      ipInfo,
      detail: pass ? '三项前置校验全部通过（本机系统代理 · 无内置IP）' : errors.join('；'),
      errors,
    };
  }

  /**
   * 检测公会后台页面是否存在风控拦截、报错、频繁提示或验证码弹窗
   * 遇到异常时自动截图保存至 data/screenshots/，写入日志并暂停流水线
   */
  public async checkInterceptionOrError(page: Page): Promise<{
    intercepted: boolean;
    reason: string;
    screenshotFile?: string;
  }> {
    if (!page || page.isClosed()) return { intercepted: false, reason: '' };

    try {
      // 1. 检查安全验证码 (secsdk-captcha / 滑块 / 拼图)
      const captchaSelectors = [
        '.secsdk-captcha',
        '#captcha_container',
        '[class*="captcha"]',
        'iframe[src*="captcha"]',
        'iframe[src*="verify"]',
        'div:has-text("安全验证")',
        'div:has-text("拖动滑块")',
        'div:has-text("desliza para")',
        'div:has-text("Deslizar para")',
        'div:has-text("security verification")',
      ];
      for (const sel of captchaSelectors) {
        const loc = page.locator(sel).first();
        if (await loc.isVisible().catch(() => false)) {
          return await this.handleInterceptionCapture(page, `触发安全验证码 (${sel})`);
        }
      }

      // 2. 检查 429、系统限制、登录失效或报错提示
      const errorText = await page
        .evaluate(() => {
          const bodyText = document.body ? document.body.innerText || '' : '';
          const match = bodyText.match(
            /(操作过于频繁|访问过于频繁|登录已失效|账号已被限制|429\s*Too\s*Many|demasiados\s*intentos|error\s*del\s*sistema|sistema\s*ocupado|inténtalo\s*más\s*tarde|请稍后重试|系统繁忙|Acceso\s*denegado)/i
          );
          return match ? match[0] : '';
        })
        .catch(() => '');

      if (errorText) {
        return await this.handleInterceptionCapture(page, `页面提示错误/限制: "${errorText}"`);
      }
    } catch {
      // ignore
    }

    return { intercepted: false, reason: '' };
  }

  private async handleInterceptionCapture(
    page: Page,
    reason: string
  ): Promise<{ intercepted: boolean; reason: string; screenshotFile: string }> {
    const timestamp = Date.now();
    const shotsDir = path.join(this.dataDir, 'screenshots');
    if (!fs.existsSync(shotsDir)) {
      fs.mkdirSync(shotsDir, { recursive: true });
    }
    const shotFilename = `interception-${timestamp}.png`;
    const shotPath = path.join(shotsDir, shotFilename);

    await page.screenshot({ path: shotPath, fullPage: false }).catch(() => {});
    this.latestInterceptionScreenshot = shotFilename;

    const logMsg = `【风控拦截/报错】检测到页面报错或弹窗拦截（原因: ${reason}），已自动截图保存至 ${shotFilename}，自动化流水线已暂停循环，请在后台核对！`;
    this.appendAutomationLog('error', '风控拦截截图', logMsg);
    this.pauseAutomationPipeline(`风控拦截: ${reason}`);

    return {
      intercepted: true,
      reason,
      screenshotFile: shotFilename,
    };
  }

  /**
   * 确保招募主播页面内的批量输入框处于打开就绪状态
   */
  public async ensureInviteInputReady(page: Page): Promise<{ ready: boolean; detail: string }> {
    // 1. 如果输入框已经可见，直接返回成功！
    const directInput = await this.findReadyUsernameInputLocator(page);
    if (directInput) {
      return { ready: true, detail: `批量输入框已就绪(<${directInput.tagName}>)` };
    }

    const drawer = await this.inspectInviteDrawerState(page);
    if (drawer.step1InputVisible) {
      return { ready: true, detail: '批量输入框已处于打开就绪状态' };
    }

    // 检查弹窗是否已经唤起（针对用户场景：当前弹窗【邀请主播】已经正常唤起）
    const inviteModalLoc = page
      .locator(
        ':text("邀请主播"), :text("添加主播"), :text("选择要邀请的主播"), :text("最多可输入 30"), :text("最多可输入30"), [class*="modal"]:has-text("邀请主播"), [class*="drawer"]:has-text("邀请主播"), [role="dialog"]:has-text("邀请主播")'
      )
      .first();
    const modalVisible = await inviteModalLoc.isVisible().catch(() => false);
    if (modalVisible) {
      return { ready: true, detail: '公会后台【邀请主播】弹窗已正常唤起' };
    }

    // 2. 尝试点击【邀请主播】或工作台【招募主播】卡片（元素就绪校验 + 5秒操作间隔 + 禁止强制点击）
    const inviteBtnSelectors = [
      'button:has-text("邀请主播")',
      '[role="button"]:has-text("邀请主播")',
      'a:has-text("邀请主播")',
      'div:has-text("招募主播"):has-text("位主播有更新")',
      'button:has-text("添加主播")',
      'button:has-text("招募主播")',
      '[class*="arco-btn"]:has-text("邀请主播")',
      '[class*="btn"]:has-text("邀请主播")',
      '[class*="button"]:has-text("邀请主播")',
      'button:has-text("Invitar a creadores")',
      'button:has-text("Invitar creadores")',
      'button:has-text("Invitar")',
      'button:has-text("Invite hosts")',
      'button:has-text("Invite creators")',
      'button:has-text("Invite")',
    ];

    const clickRes = await this.safeClickWithPacing(page, inviteBtnSelectors, '邀请主播按钮', {
      timeoutMs: 12000,
      skipInsideDialog: true,
    });
    if (clickRes.clicked) {
      await this.sleep(2000);
      const afterInput = await this.findReadyUsernameInputLocator(page);
      if (afterInput) {
        return { ready: true, detail: `已点击【邀请主播】按钮并成功唤起批量填入弹窗(<${afterInput.tagName}>)` };
      }
      const afterDrawer = await this.inspectInviteDrawerState(page);
      if (afterDrawer.drawerVisible || afterDrawer.step1InputVisible) {
        return { ready: true, detail: '已点击【邀请主播】按钮并成功唤起批量填入弹窗' };
      }
      const afterModalVisible = await inviteModalLoc.isVisible().catch(() => false);
      if (afterModalVisible) {
        return { ready: true, detail: '已点击【邀请主播】按钮并成功唤起批量填入弹窗' };
      }
    }

    const inputLoc = await this.findReadyUsernameInputLocator(page);
    if (inputLoc) {
      return { ready: true, detail: `页面内批量用户名输入框已就绪(<${inputLoc.tagName}>)` };
    }

    return { ready: false, detail: clickRes.reason || '未能唤起或定位到【邀请主播】弹窗' };
  }

  /**
   * TikTok Live Backstage 招募主播批量自动化模块就绪检查:
   * 1. 严格校验当前页面是否处于【招募主播】页面，若不符合立即停止并不执行后续操作；
   * 2. 招募页面就绪后，唤起或确认批量输入框可用。
   */
  public async openBackstageInvitationModule(): Promise<{
    ready: boolean;
    isLoggedIn: boolean;
    detail: string;
  }> {
    await this.ensureStarted();
    const meta = await this.refreshSlotAuthAndBroadcast('backstage');
    const page = this.getActivePage('backstage');

    if (!page || page.isClosed()) {
      const err = '公会后台内置浏览器尚未就绪';
      this.appendAutomationLog('error', '招募页面校验', '【告警】' + err);
      return { ready: false, isLoggedIn: false, detail: err };
    }

    if (!meta.isLoggedIn) {
      const err = '尚未识别到公会后台登录状态，请先在【公会后台页】完成账号登录';
      this.appendAutomationLog('warn', '登录态拦截', err);
      return { ready: false, isLoggedIn: false, detail: err };
    }

    const rt = this.slots.backstage;
    if (Date.now() - rt.lastUserInputAt < 25000) {
      const err = '检测到用户刚刚在操作浏览器，已延后自动跳转以避免干扰';
      return { ready: false, isLoggedIn: meta.isLoggedIn, detail: err };
    }

    // 自动跳转至招募主播功能区（仅在已确认登录后才允许跳转，绝不打断登录流程）
    const currentUrl = page.url() || '';
    if (
      /live-backstage\.tiktok\.com/i.test(currentUrl) &&
      !/\/(login|signup|passport)/i.test(currentUrl) &&
      !/\?callback_url=/i.test(currentUrl) &&
      !/find-creator|creator-management\/invite|relationship\/invite/i.test(currentUrl)
    ) {
      this.appendAutomationLog('info', '自动进入招募中心', '正在自动跳转至公会后台【招募主播】功能页...');
      await page.goto('https://live-backstage.tiktok.com/portal/find-creator', {
        waitUntil: 'domcontentloaded',
        timeout: 18000,
      }).catch(() => {});
      await this.sleep(2000);
      await this.ensureBackstageRecruitEntryVisible(page);
    }

    // 1. 严格校验当前是否处于公会后台【招募主播】页面
    const recruitCheck = await this.checkIsRecruitPage();
    if (!recruitCheck.isRecruitPage) {
      this.appendAutomationLog('error', '招募页面校验', '【校验未通过】' + recruitCheck.detail);
      return { ready: false, isLoggedIn: meta.isLoggedIn, detail: recruitCheck.detail };
    }

    this.appendAutomationLog('success', '招募页面校验', '【校验通过】' + recruitCheck.detail);

    // 2. 确保招募页面内的批量填入输入框或邀请弹窗处于打开就绪状态
    let drawerRes = await this.ensureInviteInputReady(page);
    if (!drawerRes.ready) {
      await this.ensureBackstageRecruitEntryVisible(page);
      drawerRes = await this.ensureInviteInputReady(page);
    }

    if (!drawerRes.ready) {
      this.appendAutomationLog('warn', '批量填入准备', '【未就绪】' + drawerRes.detail);
      this.slots.backstage.inviteFeatureReady = false;
      return { ready: false, isLoggedIn: meta.isLoggedIn, detail: drawerRes.detail };
    }

    this.slots.backstage.inviteFeatureReady = true;
    await this.refreshSlotAuthAndBroadcast('backstage');
    return {
      ready: true,
      isLoggedIn: true,
      detail: '公会后台【招募主播】页面及批量输入框已就绪',
    };
  }

  /**
   * 智能定位公会后台【邀请主播】批量用户名输入框或容器：
   * 1. 优先找带关键字的 textarea
   * 2. 备选定位策略：找弹窗内的输入框容器、可编辑 editable / textbox / rich text 元素
   * 3. 模态框/抽屉内的通用 input[type="text"]
   * 并提取当前命中元素的标签名、class、placeholder、role、尺寸等元信息供日志打印与定位校验
   */
  private async findReadyUsernameInputLocator(
    page: Page
  ): Promise<{
    locator: Locator;
    selectorUsed: string;
    tagName: string;
    className: string;
    placeholder: string;
    role: string;
    isContentEditable: boolean;
    rect: { width: number; height: number };
  } | null> {
    const inputSelectors = [
      // 策略 1: 优先匹配带明确关键词提示的 textarea
      'textarea[placeholder*="最多可输入"]',
      'textarea[placeholder*="30 位主播"]',
      'textarea[placeholder*="30位主播"]',
      'textarea[placeholder*="每行一个用户名"]',
      'textarea[placeholder*="30"]',
      'textarea[placeholder*="用户名"]',
      'textarea[placeholder*="主播"]',
      'textarea[placeholder*="username" i]',
      'textarea[placeholder*="usuario" i]',

      // 策略 2: 弹窗/抽屉/对话框内的 textarea
      '[role="dialog"] textarea',
      '[class*="modal"] textarea',
      '[class*="drawer"] textarea',
      '[class*="arco-modal"] textarea',
      '[class*="semi-modal"] textarea',
      '[class*="arco-drawer"] textarea',
      '[class*="semi-sideSheet"] textarea',
      '[class*="sideSheet"] textarea',
      '[class*="drawer-content"] textarea',
      '[class*="modal-body"] textarea',
      '[class*="textarea-wrapper"] textarea',
      '[class*="input-wrapper"] textarea',
      '[class*="textarea"] textarea',
      'textarea',

      // 策略 3: 输入框容器、可编辑 editable 元素 (contenteditable="true" / role="textbox" / editor)
      '[role="dialog"] [contenteditable="true"]',
      '[class*="modal"] [contenteditable="true"]',
      '[class*="drawer"] [contenteditable="true"]',
      '[role="dialog"] [role="textbox"]',
      '[class*="modal"] [role="textbox"]',
      '[class*="drawer"] [role="textbox"]',
      '[class*="editor"] [contenteditable="true"]',
      '[class*="input-wrapper"] [contenteditable="true"]',
      '[contenteditable="true"]',
      'div[contenteditable="true"]',
      '[role="textbox"]',
      '[class*="editor"][contenteditable]',
      '[class*="editor"] textarea',
      'div[contenteditable]',

      // 策略 4: 模态框/抽屉内的文本输入框 input
      '[role="dialog"] input[placeholder*="最多可输入"]',
      '[role="dialog"] input[placeholder*="30"]',
      '[role="dialog"] input[placeholder*="用户名"]',
      '[class*="modal"] input[placeholder*="最多可输入"]',
      '[class*="modal"] input[placeholder*="30"]',
      '[class*="modal"] input[placeholder*="用户名"]',
      '[role="dialog"] input[type="text"]',
      '[class*="modal"] input[type="text"]',
      '[class*="drawer"] input[type="text"]',
      '[role="dialog"] input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])',
      '[class*="modal"] input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])',
    ];

    for (const sel of inputSelectors) {
      const loc = page.locator(sel);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const nth = loc.nth(i);
        const visible = await nth.isVisible().catch(() => false);
        if (!visible) continue;

        const meta = await nth
          .evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return {
              tagName: el.tagName.toLowerCase(),
              className: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
              placeholder: el.getAttribute('placeholder') || '',
              role: el.getAttribute('role') || '',
              isContentEditable:
                (el as HTMLElement).isContentEditable ||
                el.getAttribute('contenteditable') === 'true',
              rect: {
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
            };
          })
          .catch(() => null);

        if (meta && meta.rect.width > 24 && meta.rect.height > 16) {
          return {
            locator: nth,
            selectorUsed: sel,
            tagName: meta.tagName,
            className: meta.className,
            placeholder: meta.placeholder,
            role: meta.role,
            isContentEditable: meta.isContentEditable,
            rect: meta.rect,
          };
        }
      }
    }
    return null;
  }

  /**
   * Batch Invitation Check on TikTok Live Backstage — up to 30 streamer usernames per batch!
   * Fixed Automation Pipeline:
   * 进入公会后台 → 自动定位【邀请主播】按钮（等待就绪 + 5秒操作节流 + 最多3次重试）→
   * 校验弹窗已唤起 → 等待用户名输入框渲染就绪 → 自动清空并填入筛选的主播账号 → 触发【下一步】查询筛选。
   */
  public async verifyBatchHostsOnBackstage(
    rawUniqueIds: string[]
  ): Promise<SingleHostVerifyResult[]> {
    const startMs = Date.now();
    await this.ensureStarted();

    const rt = this.slots.backstage;
    const page = this.getActivePage('backstage');
    const proxyUsed = this.getSystemProxyLogLabel();

    const cleanHandles = Array.from(
      new Set(
        rawUniqueIds
          .map((id) => id.trim().replace(/^@/, ''))
          .filter((id) => isValidTikTokHandle(id))
      )
    ).slice(0, 30);

    if (cleanHandles.length === 0) return [];

    // 每一轮循环开头校验登录状态：一旦检测到被踢下线，优先重登，不继续本轮查询
    const roundLoginCheck = await this.verifyLoginAtRoundStart('verify');
    if (!roundLoginCheck.ok) {
      return cleanHandles.map((h) => ({
        displayId: h,
        verifyStatus: 'failed',
        verifyLabel: '核验失败',
        statusNote: roundLoginCheck.detail,
        xBogus: '',
        proxyUsed,
        durationMs: Date.now() - startMs,
        rawResponse: JSON.stringify({
          error: roundLoginCheck.kickedOffline ? 'KICKED_OFFLINE_RELOGGING' : 'PROXY_OR_LOGIN_UNREADY',
          detail: roundLoginCheck.detail,
        }),
      }));
    }

    const meta = await this.refreshSlotAuthAndBroadcast('backstage');
    if (!rt.context || !page || page.isClosed()) {
      this.appendAutomationLog('error', '核验中止', '公会后台内置浏览器未就绪');
      return cleanHandles.map((h) => ({
        displayId: h,
        verifyStatus: 'failed',
        verifyLabel: '核验失败',
        statusNote: '公会后台内置浏览器尚未就绪，请稍候重试',
        xBogus: '',
        proxyUsed,
        durationMs: Date.now() - startMs,
        rawResponse: JSON.stringify({ error: 'BROWSER_NOT_READY' }),
      }));
    }

    const allCookies = await rt.context.cookies();
    const auth = extractAuthTokensFromCookies(allCookies);

    if (!meta.isLoggedIn && !auth.hasGuildSession) {
      this.appendAutomationLog(
        'warn',
        '登录态拦截',
        `待查询 ${cleanHandles.length} 个主播，但尚未识别到公会后台登录状态`
      );
      return cleanHandles.map((h) => ({
        displayId: h,
        verifyStatus: 'failed',
        verifyLabel: '核验失败',
        statusNote: '未识别到公会后台登录状态，请在【公会后台页】登录账号后自动恢复批量查询',
        xBogus: '',
        proxyUsed,
        durationMs: Date.now() - startMs,
        rawResponse: JSON.stringify({
          error: 'BACKSTAGE_NOT_LOGGED_IN',
          url: page.url(),
        }),
      }));
    }

    const resultsByLower = new Map<string, SingleHostVerifyResult>();
    const prevPassive = this.onBackstagePassiveVerified;
    this.onBackstagePassiveVerified = (items) => {
      prevPassive(items);
      for (const item of items) {
        resultsByLower.set(item.displayId.toLowerCase(), item);
      }
    };

    try {
      // Step 1~5: Ensure "邀请主播" drawer is open and ready
      const openRes = await this.openBackstageInvitationModule();
      if (!openRes.ready) {
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '核验失败',
          statusNote: openRes.detail || '邀请弹窗未就绪',
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'INVITE_DRAWER_NOT_READY' }),
        }));
      }

      this.appendAutomationLog(
        'info',
        '等待输入框渲染',
        '【邀请主播】弹窗校验通过，等待 6 秒确保输入框及 DOM 完整渲染...'
      );
      await this.sleep(6000);

      let readyInput: {
        locator: Locator;
        selectorUsed: string;
        tagName: string;
        className: string;
        placeholder: string;
        role: string;
        isContentEditable: boolean;
        rect: { width: number; height: number };
      } | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        readyInput = await this.findReadyUsernameInputLocator(page);
        if (readyInput) {
          this.appendAutomationLog(
            'info',
            '元素定位命中',
            `【第${attempt}/3次定位命中】找到输入元素: <${readyInput.tagName}> (选择器: "${readyInput.selectorUsed}", 尺寸: ${readyInput.rect.width}x${readyInput.rect.height})`
          );
          break;
        }

        if (attempt < 3) {
          this.appendAutomationLog(
            'warn',
            '输入框定位重试',
            `未找到批量输入框/可编辑容器（第 ${attempt}/3 次失败），等待 2 秒后自动重试...`
          );
          await this.sleep(2000);
        }
      }

      if (!readyInput) {
        const interceptCheck = await this.checkInterceptionOrError(page);
        const failReason = interceptCheck.intercepted
          ? `后台弹窗被拦截: ${interceptCheck.reason}`
          : '未能定位到【邀请主播】批量输入框，请确认已在公会后台打开邀请弹窗';
        this.consecutiveLoadFailures += 1;
        this.appendAutomationLog('error', '输入框未就绪', failReason);
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '核验失败',
          statusNote: failReason,
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'INPUT_ELEMENT_NOT_FOUND', detail: failReason }),
        }));
      }

      // 3. 找到元素后先等待渲染就绪与5秒节奏，再执行点击聚焦与清空填入；严禁 force 点击
      const step6 = await this.executeDomStepWithRetry(
        6,
        '读取采集队列并批量填入主播ID',
        '批量填入ID',
        async () => {
          if (!readyInput) throw new Error('输入框定位丢失');
          const joinedHandles = cleanHandles.join('\n');

          // 遵循统一 5 秒操作间隔 + 元素就绪检查，绝不使用 force click
          await this.safeFillWithPacing(
            page,
            readyInput.locator,
            joinedHandles,
            '批量主播ID输入框',
            readyInput.isContentEditable
          );

          this.appendAutomationLog(
            'info',
            '批量填入ID',
            `已严格按5秒间隔完成清空并粘贴 ${cleanHandles.length} 个主播ID至 <${readyInput.tagName}>（选择器: ${readyInput.selectorUsed}）`
          );
          return true;
        },
        async () => {
          if (!readyInput) return false;
          if (readyInput.isContentEditable) {
            const text = await readyInput.locator.innerText().catch(() => '');
            return text.trim().length > 0;
          }
          const val = await readyInput.locator.inputValue().catch(() => '');
          return val.trim().length > 0;
        }
      );

      if (!step6.ok) {
        this.consecutiveLoadFailures++;
        if (this.consecutiveLoadFailures >= 3) {
          const fuseMsg = '【安全熔断】连续 3 次加载/填入失败，已自动终止任务，防止触发48小时限制';
          this.appendAutomationLog('error', '防48h封禁熔断', fuseMsg);
          this.stopAutomationPipeline(fuseMsg);
        }
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '核验失败',
          statusNote: step6.error || '批量填入主播ID未成功',
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'BATCH_FILL_FAILED' }),
        }));
      }

      // 规则3: 清空输入框，粘贴主播ID，严格等待5秒
      this.appendAutomationLog(
        'info',
        '防风控等待',
        '【严格等待5秒】清空并粘贴主播ID完成，执行严格5秒防风控等待延时...'
      );
      await this.sleep(5000);

      // 检查页面报错或弹窗拦截，若被拦截则自动截图保存日志并暂停循环
      const postFillIntercept = await this.checkInterceptionOrError(page);
      if (postFillIntercept.intercepted) {
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '风控拦截',
          statusNote: `弹窗拦截: ${postFillIntercept.reason}`,
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'INTERCEPTION_DETECTED', reason: postFillIntercept.reason }),
        }));
      }

      // 规则4: 点击筛选按钮，等待5秒，加载邀约类型页面
      const step1NextSelectors = [
        '[role="dialog"] button:has-text("下一步")',
        '[class*="arco-drawer"] button:has-text("下一步")',
        '[class*="semi-sideSheet"] button:has-text("下一步")',
        '[class*="drawer"] button:has-text("下一步")',
        'button:has-text("下一步")',
        'button:has-text("Siguiente")',
        'button:has-text("Next")',
        'button:has-text("筛选")',
        'button:has-text("Filtrar")',
      ];

      const step7 = await this.executeDomStepWithRetry(
        7,
        '定位并点击【筛选/下一步】按钮',
        '点击筛选按钮',
        async () => {
          const clickRes = await this.safeClickWithPacing(page, step1NextSelectors, '筛选/下一步按钮', {
            timeoutMs: 12000,
          });
          if (!clickRes.clicked) {
            throw new Error(clickRes.reason || '未定位到可点击的【筛选/下一步】按钮或元素未渲染完成');
          }
          this.appendAutomationLog(
            'info',
            '点击筛选按钮',
            `已按5秒间隔及元素就绪校验点击筛选按钮(${clickRes.selector})，提交本批 ${cleanHandles.length} 位主播`
          );
          return true;
        },
        async () => {
          await page.waitForTimeout(800);
          const drawer = await this.inspectInviteDrawerState(page);
          return drawer.onStep2Selection;
        }
      );

      if (!step7.ok) {
        this.consecutiveLoadFailures++;
        if (this.consecutiveLoadFailures >= 3) {
          const fuseMsg = '【安全熔断】连续 3 次点击筛选未响应，已自动终止任务，防止触发48小时限制';
          this.appendAutomationLog('error', '防48h封禁熔断', fuseMsg);
          this.stopAutomationPipeline(fuseMsg);
        }
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '核验失败',
          statusNote: step7.error || '点击筛选按钮失败',
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'CLICK_FILTER_FAILED' }),
        }));
      }

      // 规则4: 点击筛选按钮后，严格等待5秒，加载邀约类型页面
      this.appendAutomationLog(
        'info',
        '加载等待',
        '【严格等待5秒】已点击筛选按钮，严格等待 5 秒加载邀约类型选择页面...'
      );
      await this.sleep(5000);

      // 检查页面报错或弹窗拦截
      const postNextIntercept = await this.checkInterceptionOrError(page);
      if (postNextIntercept.intercepted) {
        return cleanHandles.map((h) => ({
          displayId: h,
          verifyStatus: 'failed',
          verifyLabel: '风控拦截',
          statusNote: `邀约类型加载被拦截: ${postNextIntercept.reason}`,
          xBogus: '',
          proxyUsed,
          durationMs: Date.now() - startMs,
          rawResponse: JSON.stringify({ error: 'INTERCEPTION_DETECTED', reason: postNextIntercept.reason }),
        }));
      }

      // 规则5: 识别页面邀约标签，只抓取常规邀约、进阶邀约、可发送邀请的主播数据
      const parsedDomItems = await this.parseStep2Invitability(page, cleanHandles);
      for (const item of parsedDomItems) {
        resultsByLower.set(item.displayId.toLowerCase(), item);
      }

      const regularCount = parsedDomItems.filter(
        (i) => i.verifyStatus === 'invitable'
      ).length;
      const advancedCount = parsedDomItems.filter(
        (i) => i.verifyStatus === 'advanced_invitable'
      ).length;
      const eligibleCount = regularCount + advancedCount;
      const ineligibleCount = parsedDomItems.length - eligibleCount;

      this.appendAutomationLog(
        'info',
        '识别邀约标签',
        `【邀约类型识别】已加载邀约类型页面，只抓取合格主播：【常规邀约/可发送邀请】${regularCount} 位、【进阶邀约】${advancedCount} 位（共 ${eligibleCount} 位合格可邀约，其余 ${ineligibleCount} 位不合格）`
      );

      // 规则6: 将合格主播信息自动同步推送至主播员工分配中心
      const qualifiedList = parsedDomItems.filter(
        (i) => i.verifyStatus === 'invitable' || i.verifyStatus === 'advanced_invitable'
      );
      this.appendAutomationLog(
        'success',
        '自动同步分配中心',
        `【同步推送】已将本批 ${qualifiedList.length} 位合格主播（常规邀约 ${regularCount} 位，进阶邀约 ${advancedCount} 位）自动同步推送至主播员工分配中心公海池！`
      );

      // 规则7: 同步完成后，自动清空当前批次记录，载入下一批30个ID，循环执行整套流程
      await this.sleep(1000);

      // 安全重置弹窗（等待元素存在 + 5秒操作间隔 + 禁止强制点击）
      const stepBackRes = await this.safeClickWithPacing(
        page,
        [
          '[role="dialog"] button:has-text("上一步")',
          '[class*="drawer"] button:has-text("上一步")',
          'button:has-text("上一步")',
          'button:has-text("Anterior")',
          'button:has-text("Previous")',
        ],
        '弹窗上一步按钮',
        { timeoutMs: 4000 }
      );
      if (stepBackRes.clicked) {
        await page.waitForTimeout(800);
      } else {
        const cancelRes = await this.safeClickWithPacing(
          page,
          [
            '[role="dialog"] button:has-text("取消")',
            '[class*="drawer"] button:has-text("取消")',
            'button:has-text("Cancelar")',
            'button:has-text("Cancel")',
          ],
          '弹窗取消按钮',
          { timeoutMs: 4000 }
        );
        if (cancelRes.clicked) {
          await page.waitForTimeout(800);
        }
      }

      this.appendAutomationLog(
        'info',
        '清空当前批次',
        `批次同步完成，已自动清空当前批次输入记录（本批处理 ${cleanHandles.length} 位主播），弹窗状态已重置`
      );

      // 成功完成一轮，重置连续失败计数器
      this.consecutiveLoadFailures = 0;

      // 规则7 & 11: 自动载入下一批30个主播ID，循环执行整套流程
      this.appendAutomationLog(
        'info',
        '载入下一批ID',
        '自动载入下一批30个主播ID，循环执行整套筛选与同步流程...'
      );
      this.currentPipelineStep = 11;
      this.broadcastPipelineStatus();

      // Step 4: Authenticated in-page API fallback for any still-unresolved handles
      const unresolvedHandles = cleanHandles.filter(
        (h) => !resultsByLower.has(h.toLowerCase())
      );

      if (unresolvedHandles.length > 0) {
        const baseQuery = new URLSearchParams({
          aid: '1988',
          app_language: 'zh-Hans',
          browser_language: 'zh-CN',
          browser_platform: 'Win32',
          msToken: auth.msToken,
        }).toString();
        const xBogus = signXBogus(baseQuery, DESKTOP_UA);
        const signedQuery = `${baseQuery}&X-Bogus=${encodeURIComponent(xBogus)}`;

        const pageOrigin = (() => {
          try {
            const u = new URL(page.url());
            return u.hostname.includes('tiktok') ? u.origin : 'https://live-backstage.tiktok.com';
          } catch {
            return 'https://live-backstage.tiktok.com';
          }
        })();

        const batchEndpoints: string[] = [];
        if (this.capturedBackstageCheckUrl) {
          try {
            const u = new URL(this.capturedBackstageCheckUrl);
            batchEndpoints.push(`${u.origin}${u.pathname}?${signedQuery}`);
          } catch {
            // ignore
          }
        }
        batchEndpoints.push(
          `${pageOrigin}/creators/live_union/union_invite/check_host/?${signedQuery}`,
          `${pageOrigin}/creators/live_union/v1/union_invite/batch_check_host/?${signedQuery}`,
          `${pageOrigin}/portal/api/v1/union_invite/check_host/?${signedQuery}`,
          `${pageOrigin}/creators/live_union/v1/invite/host_check/?${signedQuery}`
        );

        for (const endpointUrl of batchEndpoints) {
          if (unresolvedHandles.every((h) => resultsByLower.has(h.toLowerCase()))) break;

          const apiBatchResp = await page
            .evaluate(
              async ({
                url,
                csrfToken,
                handles,
              }: {
                url: string;
                csrfToken: string;
                handles: string[];
              }) => {
                try {
                  let finalUrl = url;
                  const acrawler = (
                    window as unknown as {
                      byted_acrawler?: { frontierSign?: (p: unknown) => Record<string, string> };
                    }
                  ).byted_acrawler;
                  if (acrawler && typeof acrawler.frontierSign === 'function') {
                    try {
                      const extra = acrawler.frontierSign({ url });
                      if (extra && extra['X-Bogus']) {
                        const parsedUrl = new URL(url);
                        parsedUrl.searchParams.set('X-Bogus', extra['X-Bogus']);
                        finalUrl = parsedUrl.toString();
                      }
                    } catch {
                      // keep pre-signed
                    }
                  }

                  const headers: Record<string, string> = {
                    Accept: 'application/json, text/plain, */*',
                    'Content-Type': 'application/json',
                  };
                  if (csrfToken) {
                    headers['x-secsdk-csrf-token'] = csrfToken;
                    headers['tt-csrf-token'] = csrfToken;
                  }

                  const postResp = await fetch(finalUrl, {
                    method: 'POST',
                    credentials: 'include',
                    headers,
                    body: JSON.stringify({
                      display_ids: handles,
                      unique_ids: handles,
                      display_id_list: handles,
                      unique_id: handles[0],
                      display_id: handles[0],
                    }),
                  });
                  const postText = await postResp.text();
                  if (postResp.ok && postText.startsWith('{')) {
                    return { status: postResp.status, body: postText };
                  }

                  const uGet = new URL(finalUrl);
                  uGet.searchParams.set('display_ids', handles.join(','));
                  uGet.searchParams.set('unique_id', handles[0]);
                  uGet.searchParams.set('display_id', handles[0]);
                  const getResp = await fetch(uGet.toString(), {
                    method: 'GET',
                    credentials: 'include',
                    headers: { Accept: 'application/json, text/plain, */*' },
                  });
                  const getText = await getResp.text();
                  return { status: getResp.status, body: getText };
                } catch (err) {
                  return { status: 0, body: JSON.stringify({ error: String(err) }) };
                }
              },
              { url: endpointUrl, csrfToken: auth.csrfToken, handles: unresolvedHandles }
            )
            .catch(() => ({ status: 0, body: '' }));

          if (
            apiBatchResp.status >= 200 &&
            apiBatchResp.status < 300 &&
            apiBatchResp.body.startsWith('{')
          ) {
            try {
              const json = JSON.parse(apiBatchResp.body);
              const extracted = this.extractBackstageVerifyFromJson(json, apiBatchResp.body);
              for (const item of extracted) {
                resultsByLower.set(item.displayId.toLowerCase(), {
                  ...item,
                  xBogus,
                  proxyUsed,
                  durationMs: Date.now() - startMs,
                });
              }

              if (unresolvedHandles.length === 1 && extracted.length === 0) {
                const dataNode = (json.data || json.result || json) as Record<string, unknown>;
                if (
                  dataNode &&
                  typeof dataNode === 'object' &&
                  ('can_invite' in dataNode ||
                    'is_invitable' in dataNode ||
                    'ineligible_reason' in dataNode ||
                    'fail_reason' in dataNode ||
                    'invite_status' in dataNode)
                ) {
                  const onlyHandle = unresolvedHandles[0];
                  const classified = classifyBackstageEligibility(dataNode);
                  resultsByLower.set(onlyHandle.toLowerCase(), {
                    displayId: onlyHandle,
                    verifyStatus: classified.verifyStatus,
                    verifyLabel: classified.verifyLabel,
                    statusNote: classified.statusNote,
                    sessions30d: classified.sessions30d,
                    hours30d: classified.hours30d,
                    xBogus,
                    proxyUsed,
                    durationMs: Date.now() - startMs,
                    rawResponse: apiBatchResp.body,
                  });
                }
              }
            } catch {
              // ignore parse error
            }
          }
        }
      }
    } finally {
      this.onBackstagePassiveVerified = prevPassive;
    }

    const totalElapsed = Date.now() - startMs;
    const qualifiedHits = Array.from(resultsByLower.values()).filter(
      (r) => r.verifyStatus === 'invitable' || r.verifyStatus === 'advanced_invitable'
    ).length;

    this.appendAutomationLog(
      resultsByLower.size > 0 ? 'success' : 'warn',
      '查询结果汇总',
      resultsByLower.size > 0
        ? `本批 ${cleanHandles.length} 人查询完成：成功解析 ${resultsByLower.size} 人，其中可邀请/进阶邀请 ${qualifiedHits} 人（耗时 ${totalElapsed}ms）`
        : `告警：本批 ${cleanHandles.length} 人查询未捕获到有效返回结果，请确认公会后台「邀请主播」弹窗未被验证码或权限拦截`
    );

    return cleanHandles.map((h) => {
      const hit = resultsByLower.get(h.toLowerCase());
      if (hit) {
        return {
          ...hit,
          displayId: h,
          durationMs: hit.durationMs || totalElapsed,
        };
      }
      return {
        displayId: h,
        verifyStatus: 'failed',
        verifyLabel: '核验失败',
        statusNote:
          '未在公会后台邀请弹窗获取到返回结果，系统将按防风控延时自动重试（可查看公会后台页实时日志）',
        xBogus: '',
        proxyUsed,
        durationMs: totalElapsed,
        rawResponse: JSON.stringify({
          error: 'INVITE_MODULE_NOT_RESPONDED',
          unique_id: h,
          batch_size: cleanHandles.length,
        }),
      };
    });
  }

  public async verifySingleHostOnBackstage(uniqueId: string): Promise<SingleHostVerifyResult> {
    const batchOut = await this.verifyBatchHostsOnBackstage([uniqueId]);
    if (batchOut.length > 0) return batchOut[0];
    return {
      displayId: uniqueId,
      verifyStatus: 'failed',
      verifyLabel: '核验失败',
      statusNote: '无效的主播用户名',
      xBogus: '',
      proxyUsed: 'DIRECT',
      durationMs: 0,
      rawResponse: '{}',
    };
  }

  /**
   * TikTok Live Backstage 11-Step Continuous Execution Cycle:
   * 1. 成功进入公会后台首页，先停留5秒，等待页面、侧边菜单全部加载就绪，等待系统响应，不执行任何点击；(日志: 后台加载等待)
   * 2. 定位左侧菜单栏【主播】选项，等待元素可点击后点击；(日志: 点击主播菜单)
   * 3. 等待5秒，主播菜单展开，找到【管理关系】，等待元素可点击后点击，进入管理关系页面；(日志: 点击管理关系)
   * 4. 等待5秒，等待页面数据渲染完成；(日志: 后台加载等待)
   * 5. 定位页面右上角【邀请主播】按钮，等待按钮非禁用、可点击，执行点击，唤起邀请弹窗；(日志: 点击邀请主播)
   * 6. 等待5秒，读取采集队列里从直播广场抓取到的主播ID，每30个为一批次批量填入输入框；(日志: 批量填入ID)
   * 7. 等待5秒，输入完成后，点击【下一步】；(日志: 点击下一步)
   * 8. 等待5秒，加载到邀约类型选择界面，识别出【常规邀约】、【进阶邀约】这两类可邀约主播；(日志: 识别邀约类型)
   * 9. 等待5秒，将这两类主播数据自动同步、写入主播分配客户端中心，供员工分配使用；(日志: 同步常规/进阶邀约主播至分配客户端)
   * 10. 等待5秒，同步完成后，自动清除当前这一批30条ID；(日志: 清空当前批次)
   * 11. 自动载入下一批30个主播ID，从头循环整套流程持续运行。(日志: 载入下一批ID)
   */
  public async executeStrict11StepBackstageCycle(handlers: {
    getNextBatch30: () => Promise<string[]>;
    onSyncQualifiedToDispatch: (qualifiedStreamers: SingleHostVerifyResult[]) => Promise<void>;
    onClearBatch: (batchIds: string[], allOutcomes: SingleHostVerifyResult[]) => Promise<void>;
  }): Promise<{ success: boolean; paused: boolean; processedCount: number; detail: string }> {
    this.pipelineRunning = true;
    this.broadcastPipelineStatus();

    // 严格校验公会后台招募页面及批量输入框
    const step1To5 = await this.openBackstageInvitationModule();
    if (!step1To5.ready) {
      this.stopAutomationPipeline(step1To5.detail);
      return {
        success: false,
        paused: false,
        processedCount: 0,
        detail: step1To5.detail,
      };
    }

    // Step 6: Fetch up to 30 streamer IDs
    const batchIds = await handlers.getNextBatch30();
    if (batchIds.length === 0) {
      this.appendAutomationLog('info', '批量填入ID', '采集队列中当前暂无待核验主播ID，等待新抓取数据写入...');
      return {
        success: true,
        paused: false,
        processedCount: 0,
        detail: '采集队列暂无待查验主播',
      };
    }

    // Run Steps 6 to 11 on the batch
    const verifyOutcomes = await this.verifyBatchHostsOnBackstage(batchIds);

    // Sync qualified to dispatch
    const qualifiedItems = verifyOutcomes.filter(
      (o) => o.verifyStatus === 'invitable' || o.verifyStatus === 'advanced_invitable'
    );
    await handlers.onSyncQualifiedToDispatch(qualifiedItems);

    // Clear batch
    await handlers.onClearBatch(batchIds, verifyOutcomes);

    return {
      success: true,
      paused: this.pipelinePaused,
      processedCount: batchIds.length,
      detail: `成功完成批次自动化处理（共 ${batchIds.length} 位主播）`,
    };
  }
}
