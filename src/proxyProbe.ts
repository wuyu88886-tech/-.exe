export interface BrowserProxyProbeResult {
  ip: string;
  countryCode: string;
  city: string;
  timezone: string;
  language: string;
  provider: string;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4200): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes the real PC browser egress IP & country directly from the user's browser
 * (through their local PC proxy / VPN / TUN), never falling back to cloud server IP.
 */
export async function probeBrowserProxyLocation(): Promise<BrowserProxyProbeResult> {
  const browserTimezone =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || '' : '';
  const browserLanguage = typeof navigator !== 'undefined' ? navigator.language || '' : '';

  // 0. If Tampermonkey console bridge is active on this tab, use its GM_xmlhttpRequest probe too if needed
  const tmProbe =
    typeof window !== 'undefined'
      ? (window as unknown as {
          __GL_TM_PROBE_GEO__?: () => Promise<{
            ip?: string;
            country?: string;
            city?: string;
            provider?: string;
          } | null>;
        }).__GL_TM_PROBE_GEO__
      : undefined;

  // 1. ipwho.is
  const ipwho = await fetchJsonWithTimeout('https://ipwho.is/');
  if (ipwho && ipwho.ip && (ipwho.country_code || ipwho.country)) {
    const cc = String(ipwho.country_code || ipwho.country || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    if (/^[A-Z]{2}$/.test(cc)) {
      const tzObj = ipwho.timezone as Record<string, unknown> | undefined;
      return {
        ip: String(ipwho.ip).trim(),
        countryCode: cc,
        city: String(ipwho.city || ipwho.region || '').trim(),
        timezone: String(tzObj?.id || browserTimezone),
        language: browserLanguage,
        provider: 'ipwho.is',
      };
    }
  }

  // 2. api.country.is
  const countryIs = await fetchJsonWithTimeout('https://api.country.is/');
  if (countryIs && countryIs.ip && countryIs.country) {
    const cc = String(countryIs.country || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    if (/^[A-Z]{2}$/.test(cc)) {
      return {
        ip: String(countryIs.ip).trim(),
        countryCode: cc,
        city: '',
        timezone: browserTimezone,
        language: browserLanguage,
        provider: 'api.country.is',
      };
    }
  }

  // 3. get.geojs.io
  const geojs = await fetchJsonWithTimeout('https://get.geojs.io/v1/ip/geo.json');
  if (geojs && geojs.ip && geojs.country_code) {
    const cc = String(geojs.country_code || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    if (/^[A-Z]{2}$/.test(cc)) {
      return {
        ip: String(geojs.ip).trim(),
        countryCode: cc,
        city: String(geojs.city || geojs.region || '').trim(),
        timezone: String(geojs.timezone || browserTimezone),
        language: browserLanguage,
        provider: 'geojs.io',
      };
    }
  }

  // 4. ipapi.co
  const ipapi = await fetchJsonWithTimeout('https://ipapi.co/json/');
  if (ipapi && ipapi.ip && (ipapi.country_code || ipapi.country)) {
    const cc = String(ipapi.country_code || ipapi.country || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    if (/^[A-Z]{2}$/.test(cc)) {
      return {
        ip: String(ipapi.ip).trim(),
        countryCode: cc,
        city: String(ipapi.city || ipapi.region || '').trim(),
        timezone: String(ipapi.timezone || browserTimezone),
        language: browserLanguage,
        provider: 'ipapi.co',
      };
    }
  }

  // 5. ipinfo.io
  const ipinfo = await fetchJsonWithTimeout('https://ipinfo.io/json');
  if (ipinfo && ipinfo.ip && ipinfo.country) {
    const cc = String(ipinfo.country || '')
      .trim()
      .toUpperCase()
      .slice(0, 2);
    if (/^[A-Z]{2}$/.test(cc)) {
      return {
        ip: String(ipinfo.ip).trim(),
        countryCode: cc,
        city: String(ipinfo.city || ipinfo.region || '').trim(),
        timezone: String(ipinfo.timezone || browserTimezone),
        language: browserLanguage,
        provider: 'ipinfo.io',
      };
    }
  }

  // 6. Tampermonkey GM_xmlhttpRequest fallback if page fetch was blocked
  if (typeof tmProbe === 'function') {
    const tmRes = await tmProbe().catch(() => null);
    if (tmRes && tmRes.ip && tmRes.country && /^[A-Z]{2}$/.test(tmRes.country)) {
      return {
        ip: tmRes.ip,
        countryCode: tmRes.country,
        city: tmRes.city || '',
        timezone: browserTimezone,
        language: browserLanguage,
        provider: tmRes.provider || 'tampermonkey-gm',
      };
    }
  }

  throw new Error('未能通过浏览器直连读取到电脑真实代理出口 IP，请检查本地代理连接后重试');
}
