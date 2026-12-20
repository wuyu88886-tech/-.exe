import type { DispatchStatusCode, DispatchActionType } from './dispatchTypes';

export const ADMIN_TOKEN_KEY = 'xj_admin_auth_token_v1';
export const STAFF_TOKEN_KEY = 'xj_staff_auth_token_v1';
export const TENANT_TOKEN_KEY = 'xj_tenant_auth_token_v1';
export const SAVED_ADMIN_LOGINS_KEY = 'xj_saved_admin_logins_v1';
export const SAVED_STAFF_LOGINS_KEY = 'xj_saved_staff_logins_v1';

export interface SavedLoginProfile {
  username: string;
  password: string;
  displayName?: string;
  role: 'admin' | 'staff' | 'tenant';
  lastUsedAtMs: number;
}

function readSavedLogins(storageKey: string): SavedLoginProfile[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedLoginProfile =>
          Boolean(item && typeof item.username === 'string' && item.username.trim())
      )
      .sort((a, b) => (b.lastUsedAtMs || 0) - (a.lastUsedAtMs || 0));
  } catch {
    return [];
  }
}

function upsertSavedLogin(
  storageKey: string,
  profile: Omit<SavedLoginProfile, 'lastUsedAtMs'>
): SavedLoginProfile[] {
  const cleanUser = (profile.username || '').trim();
  if (!cleanUser) return readSavedLogins(storageKey);
  const existing = readSavedLogins(storageKey).filter(
    (p) => p.username.toLowerCase() !== cleanUser.toLowerCase()
  );
  const next: SavedLoginProfile[] = [
    {
      username: cleanUser,
      password: profile.password || '',
      displayName: profile.displayName || cleanUser,
      role: profile.role,
      lastUsedAtMs: Date.now(),
    },
    ...existing,
  ];
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function getSavedAdminLogins(): SavedLoginProfile[] {
  return readSavedLogins(SAVED_ADMIN_LOGINS_KEY);
}

export function saveAdminLoginProfile(
  profile: Omit<SavedLoginProfile, 'lastUsedAtMs' | 'role'>
): SavedLoginProfile[] {
  return upsertSavedLogin(SAVED_ADMIN_LOGINS_KEY, { ...profile, role: 'admin' });
}

export function saveUnifiedLoginProfile(
  profile: Omit<SavedLoginProfile, 'lastUsedAtMs'>
): SavedLoginProfile[] {
  return upsertSavedLogin(SAVED_ADMIN_LOGINS_KEY, profile);
}

export function getSavedStaffLogins(): SavedLoginProfile[] {
  return readSavedLogins(SAVED_STAFF_LOGINS_KEY);
}

export function saveStaffLoginProfile(
  profile: Omit<SavedLoginProfile, 'lastUsedAtMs' | 'role'>
): SavedLoginProfile[] {
  return upsertSavedLogin(SAVED_STAFF_LOGINS_KEY, { ...profile, role: 'staff' });
}

export function getAdminToken(): string {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token: string): void {
  try {
    if (token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getStaffToken(): string {
  try {
    return localStorage.getItem(STAFF_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setStaffToken(token: string): void {
  try {
    if (token) {
      localStorage.setItem(STAFF_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(STAFF_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

let inMemoryTenantToken = '';

export function getTenantToken(): string {
  if (inMemoryTenantToken) return inMemoryTenantToken;
  try {
    const stored = localStorage.getItem(TENANT_TOKEN_KEY) || '';
    inMemoryTenantToken = stored;
    return stored;
  } catch {
    return inMemoryTenantToken;
  }
}

export function setTenantToken(token: string): void {
  inMemoryTenantToken = token || '';
  try {
    if (token) {
      localStorage.setItem(TENANT_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TENANT_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export async function tenantApiFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );
  const tenantToken = getTenantToken();
  if (tenantToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${tenantToken}`);
  }
  const res = await nativeFetch(input, { ...init, headers });
  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('xj-tenant-unauthorized'));
  }
  return res;
}

/**
 * Authenticated fetch wrapper that attaches Admin or Staff Bearer tokens to `/api/*` requests
 * without mutating `window.fetch` (which is getter-only in sandboxed preview environments).
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const nativeFetch = globalThis.fetch.bind(globalThis);

  let urlStr = '';
  if (typeof input === 'string') {
    urlStr = input;
  } else if (input instanceof URL) {
    urlStr = input.toString();
  } else if (input instanceof Request) {
    urlStr = input.url;
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const isRelativeApi = urlStr.startsWith('/api/');
  const isSameOriginApi =
    !isRelativeApi && Boolean(origin) && urlStr.startsWith(`${origin}/api/`);

  if (isRelativeApi || isSameOriginApi) {
    const apiPath = isRelativeApi ? urlStr : urlStr.slice(origin.length);
    const headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );

    if (!headers.has('Authorization')) {
      if (apiPath.startsWith('/api/staff/')) {
        const staffToken = getStaffToken();
        if (staffToken) {
          headers.set('Authorization', `Bearer ${staffToken}`);
        }
      } else if (
        !apiPath.startsWith('/api/auth/login') &&
        !apiPath.startsWith('/api/auth/setup-hint')
      ) {
        const adminToken = getAdminToken();
        if (adminToken) {
          headers.set('Authorization', `Bearer ${adminToken}`);
        }
      }
    }

    const res = await nativeFetch(input, {
      ...init,
      headers,
    });

    if (res.status === 401 && typeof window !== 'undefined') {
      if (apiPath.startsWith('/api/staff/')) {
        window.dispatchEvent(new CustomEvent('xj-staff-unauthorized'));
      } else if (!apiPath.startsWith('/api/auth/')) {
        window.dispatchEvent(new CustomEvent('xj-admin-unauthorized'));
      }
    }

    return res;
  }

  return nativeFetch(input, init);
}

export function getDispatchStatusMeta(status: DispatchStatusCode): {
  label: string;
  textColorClass: string;
} {
  switch (status) {
    case 'pending_assign':
      return { label: '待分配', textColorClass: 'text-slate-700' };
    case 'assigned':
      return { label: '已分配', textColorClass: 'text-blue-700' };
    case 'inviting':
      return { label: '已建联 · 跟进中', textColorClass: 'text-emerald-700' };
    case 'invite_success':
      return { label: '邀约成功', textColorClass: 'text-emerald-700' };
    case 'invite_failed':
      return { label: '邀约失败', textColorClass: 'text-rose-700' };
    case 'recycled':
      return { label: '回收重分配', textColorClass: 'text-violet-700' };
    default:
      return { label: status, textColorClass: 'text-slate-700' };
  }
}

export function getDispatchActionLabel(action: DispatchActionType): string {
  switch (action) {
    case 'manual_assign':
      return '手动分配';
    case 'round_robin_assign':
      return '自动轮询分配';
    case 'recycle':
      return '回收重分配';
    default:
      return action;
  }
}

export function renderInviteScript(
  template: string,
  streamer: { streamerUid: string; nickname?: string }
): string {
  const uid = streamer.streamerUid.replace(/^@/, '');
  const nick = streamer.nickname || uid;
  return (template || '')
    .replace(/\{unique_id\}/gi, uid)
    .replace(/\{nickname\}/gi, nick);
}
