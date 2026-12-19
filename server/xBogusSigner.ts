import crypto from 'crypto';

const XBOGUS_ALPHABET =
  'Dkdpgh4ZKsQB80/Mfvw36XI1R25-WUAlEi7NLboqYTOPuzmFjJnryx9HVGcaStCe';

function md5Bytes(input: Buffer | string): Buffer {
  return crypto.createHash('md5').update(input).digest();
}

function rc4Transform(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }

  const out = Buffer.alloc(data.length);
  let iIdx = 0;
  let jIdx = 0;
  for (let k = 0; k < data.length; k++) {
    iIdx = (iIdx + 1) & 0xff;
    jIdx = (jIdx + s[iIdx]) & 0xff;
    const tmp = s[iIdx];
    s[iIdx] = s[jIdx];
    s[jIdx] = tmp;
    const rnd = s[(s[iIdx] + s[jIdx]) & 0xff];
    out[k] = data[k] ^ rnd;
  }
  return out;
}

function customEncode28(buf21: Buffer): string {
  let result = '';
  for (let i = 0; i < 21; i += 3) {
    const n = (buf21[i] << 16) | (buf21[i + 1] << 8) | buf21[i + 2];
    result += XBOGUS_ALPHABET[(n >> 18) & 0x3f];
    result += XBOGUS_ALPHABET[(n >> 12) & 0x3f];
    result += XBOGUS_ALPHABET[(n >> 6) & 0x3f];
    result += XBOGUS_ALPHABET[n & 0x3f];
  }
  return result;
}

/**
 * Generates TikTok Web / Live Backstage X-Bogus 28-character query signature
 * from URL query parameters and User-Agent.
 */
export function signXBogus(queryString: string, userAgent: string): string {
  const cleanQuery = queryString.replace(/^\?/, '');
  const queryMd5Double = md5Bytes(md5Bytes(Buffer.from(cleanQuery, 'utf-8')));
  const uaRc4 = rc4Transform(Buffer.from([0x00, 0x01, 0x0e]), Buffer.from(userAgent, 'utf-8'));
  const uaBase64Md5 = md5Bytes(Buffer.from(uaRc4.toString('base64'), 'utf-8'));
  const bodyMd5Double = md5Bytes(md5Bytes(Buffer.alloc(0)));

  const ts = Math.floor(Date.now() / 1000) >>> 0;
  const canvasSeed = 0x203952dc;

  const payload19 = Buffer.alloc(19);
  payload19[0] = 0x40;
  payload19[1] = 0x00;
  payload19[2] = 0x01;
  payload19[3] = 0x0e;
  payload19[4] = queryMd5Double[14];
  payload19[5] = queryMd5Double[15];
  payload19[6] = bodyMd5Double[14];
  payload19[7] = bodyMd5Double[15];
  payload19[8] = uaBase64Md5[14];
  payload19[9] = uaBase64Md5[15];
  payload19[10] = (ts >>> 24) & 0xff;
  payload19[11] = (ts >>> 16) & 0xff;
  payload19[12] = (ts >>> 8) & 0xff;
  payload19[13] = ts & 0xff;
  payload19[14] = (canvasSeed >>> 24) & 0xff;
  payload19[15] = (canvasSeed >>> 16) & 0xff;
  payload19[16] = (canvasSeed >>> 8) & 0xff;
  payload19[17] = canvasSeed & 0xff;

  let xorChecksum = 0;
  for (let i = 0; i < 18; i++) {
    xorChecksum ^= payload19[i];
  }
  payload19[18] = xorChecksum;

  const encrypted19 = rc4Transform(Buffer.from([0xff]), payload19);
  const frame21 = Buffer.concat([Buffer.from([0x02, 0xff]), encrypted19]);
  return `DFSzsw${customEncode28(frame21).slice(6)}`;
}

export interface CookieEntryLike {
  name: string;
  value: string;
  domain?: string;
}

const GUILD_AUTH_EXACT_COOKIES = new Set([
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

export function extractAuthTokensFromCookies(cookies: CookieEntryLike[]): {
  cookieHeader: string;
  msToken: string;
  csrfToken: string;
  hasGuildSession: boolean;
} {
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const msTokenCookie = cookies.find((c) => c.name === 'msToken' && c.value);
  const csrfCookie = cookies.find(
    (c) =>
      (c.name === 'tt_csrf_token' ||
        c.name === 'passport_csrf_token' ||
        c.name === 'passport_csrf_token_default' ||
        c.name === 'csrf_session_id' ||
        c.name === 'secsdk_csrf_token') &&
      c.value
  );
  const hasGuildSession = cookies.some(
    (c) =>
      Boolean(c.value) &&
      (GUILD_AUTH_EXACT_COOKIES.has(c.name) ||
        /sessionid|backstage.*token|union.*session|agency.*session|sso.*token/i.test(c.name))
  );

  return {
    cookieHeader,
    msToken: msTokenCookie?.value || crypto.randomBytes(48).toString('base64url'),
    csrfToken: csrfCookie?.value || '',
    hasGuildSession,
  };
}

export function parseProxyUrl(rawProxy: string): {
  server: string;
  username?: string;
  password?: string;
  maskedLabel: string;
} | null {
  const trimmed = (rawProxy || '').trim();
  if (!trimmed) return null;

  // Support raw "ip:port:user:pass" notation commonly exported by residential proxy providers
  const parts = trimmed.split(':');
  if (parts.length === 4 && !trimmed.includes('@') && !trimmed.includes('//')) {
    const [host, port, user, pass] = parts;
    const server = `http://${host}:${port}`;
    const username = user;
    const password = pass;
    const maskedLabel = `http://${user}:***@${host}:${port}`;
    return { server, username, password, maskedLabel };
  }

  try {
    const withScheme = /^[a-zA-Z0-9+.-]+:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    const u = new URL(withScheme);
    const server = `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
    const username = u.username ? decodeURIComponent(u.username) : undefined;
    const password = u.password ? decodeURIComponent(u.password) : undefined;
    const maskedLabel = `${u.protocol}//${username ? `${username}:***@` : ''}${u.hostname}${
      u.port ? `:${u.port}` : ''
    }`;
    return { server, username, password, maskedLabel };
  } catch {
    return null;
  }
}
