import { execFile } from 'child_process';
import net from 'net';
import http from 'http';
import https from 'https';
import tls from 'tls';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export type SystemProxySource =
  | 'windows_registry'
  | 'windows_winhttp'
  | 'macos_scutil'
  | 'env'
  | 'system_tun_or_direct';

export interface SystemProxyConfig {
  enabled: boolean;
  source: SystemProxySource;
  protocol: 'http' | 'https' | 'socks5' | 'direct';
  server: string; // e.g. 'http://127.0.0.1:7890' or 'socks5://127.0.0.1:7891' or ''
  host: string;
  port: number;
  bypass: string;
  displayLabel: string;
  checkedAtMs: number;
}

export interface SystemProxyConnectivityResult {
  proxyConfig: SystemProxyConfig;
  proxyReachable: boolean;
  externalReachable: boolean;
  latencyMs: number;
  egressIp: string;
  countryCode: string;
  cityLabel: string;
  statusLabel: string;
  detail: string;
  checkedAtMs: number;
}

function normalizeProxyEndpoint(raw: string, defaultScheme = 'http'): {
  server: string;
  protocol: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
} | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  try {
    const withScheme = /^[a-zA-Z0-9+.-]+:\/\//.test(trimmed)
      ? trimmed
      : `${defaultScheme}://${trimmed}`;
    const u = new URL(withScheme);
    const hostname = u.hostname;
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : u.protocol.startsWith('socks') ? 1080 : 80);
    if (!hostname || !Number.isFinite(port) || port <= 0) return null;

    let protocol: 'http' | 'https' | 'socks5' = 'http';
    if (u.protocol === 'https:') protocol = 'https';
    else if (u.protocol.startsWith('socks')) protocol = 'socks5';

    const authPrefix =
      u.username || u.password
        ? `${encodeURIComponent(decodeURIComponent(u.username))}:${encodeURIComponent(decodeURIComponent(u.password))}@`
        : '';

    return {
      server: `${protocol}://${authPrefix}${hostname}:${port}`,
      protocol,
      host: hostname,
      port,
    };
  } catch {
    return null;
  }
}

/**
 * Parses Windows `ProxyServer` string, which can look like:
 * - "127.0.0.1:7890"
 * - "http=127.0.0.1:7890;https=127.0.0.1:7890"
 * - "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891"
 * - "socks=127.0.0.1:10808"
 */
export function parseWindowsProxyServerValue(raw: string): ReturnType<typeof normalizeProxyEndpoint> {
  const cleaned = (raw || '').trim();
  if (!cleaned) return null;

  if (!cleaned.includes('=')) {
    return normalizeProxyEndpoint(cleaned, 'http');
  }

  const kv = new Map<string, string>();
  for (const part of cleaned.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      if (k && v) kv.set(k, v);
    }
  }

  if (kv.has('https')) {
    return normalizeProxyEndpoint(kv.get('https')!, 'http');
  }
  if (kv.has('http')) {
    return normalizeProxyEndpoint(kv.get('http')!, 'http');
  }
  if (kv.has('socks')) {
    return normalizeProxyEndpoint(kv.get('socks')!, 'socks5');
  }
  const firstVal = Array.from(kv.values())[0];
  return firstVal ? normalizeProxyEndpoint(firstVal, 'http') : null;
}

function normalizeWindowsBypass(raw: string): string {
  if (!raw) return 'localhost,127.0.0.1';
  return raw
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.toLowerCase() === '<local>' ? 'localhost,127.0.0.1' : p))
    .join(',');
}

/**
 * STRICTLY READ-ONLY system proxy configuration reader.
 * Never modifies OS registry, WinHTTP, macOS network preferences, or environment variables.
 */
export async function readSystemProxyConfig(): Promise<SystemProxyConfig> {
  const checkedAtMs = Date.now();

  // 1. Windows Registry (HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings)
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'reg.exe',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { timeout: 2500, windowsHide: true }
      );
      const enableMatch = stdout.match(/ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/i);
      const serverMatch = stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
      const overrideMatch = stdout.match(/ProxyOverride\s+REG_SZ\s+([^\r\n]+)/i);

      const proxyEnabled =
        Boolean(enableMatch) &&
        (enableMatch![1].toLowerCase() === '0x1' || Number(enableMatch![1]) === 1);

      if (proxyEnabled && serverMatch?.[1]) {
        const parsed = parseWindowsProxyServerValue(serverMatch[1]);
        if (parsed) {
          return {
            enabled: true,
            source: 'windows_registry',
            protocol: parsed.protocol,
            server: parsed.server,
            host: parsed.host,
            port: parsed.port,
            bypass: normalizeWindowsBypass(overrideMatch?.[1] || ''),
            displayLabel: `本机Windows系统代理 (${parsed.server}) · 无内置IP`,
            checkedAtMs,
          };
        }
      }
    } catch {
      // ignore and fall back to WinHTTP / env
    }

    // 1b. Read-only fallback: netsh winhttp show proxy
    try {
      const { stdout } = await execFileAsync('netsh.exe', ['winhttp', 'show', 'proxy'], {
        timeout: 2500,
        windowsHide: true,
      });
      if (!/Direct access|直接访问/i.test(stdout)) {
        const serverLine = stdout.match(/(?:Proxy Server\(s\)|代理服务器)\s*:\s*([^\r\n]+)/i);
        if (serverLine?.[1]) {
          const parsed = parseWindowsProxyServerValue(serverLine[1]);
          if (parsed) {
            return {
              enabled: true,
              source: 'windows_winhttp',
              protocol: parsed.protocol,
              server: parsed.server,
              host: parsed.host,
              port: parsed.port,
              bypass: 'localhost,127.0.0.1',
              displayLabel: `本机WinHTTP系统代理 (${parsed.server}) · 无内置IP`,
              checkedAtMs,
            };
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 2. macOS scutil --proxy (read-only)
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2500 });
      const httpsEnabled = /HTTPSEnable\s*:\s*1/.test(stdout);
      const httpEnabled = /HTTPEnable\s*:\s*1/.test(stdout);
      const socksEnabled = /SOCKSEnable\s*:\s*1/.test(stdout);

      let candidate = '';
      let defaultScheme = 'http';
      if (httpsEnabled) {
        const h = stdout.match(/HTTPSProxy\s*:\s*([^\s\r\n]+)/)?.[1];
        const p = stdout.match(/HTTPSPort\s*:\s*(\d+)/)?.[1];
        if (h && p) candidate = `${h}:${p}`;
      } else if (httpEnabled) {
        const h = stdout.match(/HTTPProxy\s*:\s*([^\s\r\n]+)/)?.[1];
        const p = stdout.match(/HTTPPort\s*:\s*(\d+)/)?.[1];
        if (h && p) candidate = `${h}:${p}`;
      } else if (socksEnabled) {
        const h = stdout.match(/SOCKSProxy\s*:\s*([^\s\r\n]+)/)?.[1];
        const p = stdout.match(/SOCKSPort\s*:\s*(\d+)/)?.[1];
        if (h && p) {
          candidate = `${h}:${p}`;
          defaultScheme = 'socks5';
        }
      }
      if (candidate) {
        const parsed = normalizeProxyEndpoint(candidate, defaultScheme);
        if (parsed) {
          return {
            enabled: true,
            source: 'macos_scutil',
            protocol: parsed.protocol,
            server: parsed.server,
            host: parsed.host,
            port: parsed.port,
            bypass: 'localhost,127.0.0.1',
            displayLabel: `本机macOS系统代理 (${parsed.server}) · 无内置IP`,
            checkedAtMs,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Process environment proxy vars (read-only)
  const envCandidates = [
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.HTTP_PROXY,
    process.env.http_proxy,
    process.env.ALL_PROXY,
    process.env.all_proxy,
  ];
  for (const cand of envCandidates) {
    if (cand && cand.trim()) {
      const parsed = normalizeProxyEndpoint(cand.trim(), 'http');
      if (parsed) {
        return {
          enabled: true,
          source: 'env',
          protocol: parsed.protocol,
          server: parsed.server,
          host: parsed.host,
          port: parsed.port,
          bypass: process.env.NO_PROXY || process.env.no_proxy || 'localhost,127.0.0.1',
          displayLabel: `本机系统环境代理 (${parsed.server}) · 无内置IP`,
          checkedAtMs,
        };
      }
    }
  }

  // 4. Direct / TUN mode (no explicit HTTP/SOCKS server configured — uses OS network stack directly)
  return {
    enabled: false,
    source: 'system_tun_or_direct',
    protocol: 'direct',
    server: '',
    host: '',
    port: 0,
    bypass: '',
    displayLabel: '本机系统代理/TUN透明网络 (无内置IP)',
    checkedAtMs,
  };
}

function testTcpPort(host: string, port: number, timeoutMs = 2800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function openSocks5Tunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: proxyHost, port: proxyPort });
    let stage: 'greeting' | 'connect' = 'greeting';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('SOCKS5 代理连接超时'));
    }, timeoutMs);

    const cleanupError = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };

    socket.once('error', (err) => cleanupError(err));
    socket.once('connect', () => {
      // Greeting: VER=5, NMETHODS=1, METHOD=0 (No auth)
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });

    socket.on('data', (chunk) => {
      if (stage === 'greeting') {
        if (chunk.length < 2 || chunk[0] !== 0x05 || chunk[1] !== 0x00) {
          cleanupError(new Error('SOCKS5 握手被拒绝'));
          return;
        }
        stage = 'connect';
        const hostBuf = Buffer.from(targetHost, 'utf8');
        const reqBuf = Buffer.alloc(7 + hostBuf.length);
        reqBuf[0] = 0x05; // VER
        reqBuf[1] = 0x01; // CMD CONNECT
        reqBuf[2] = 0x00; // RSV
        reqBuf[3] = 0x03; // ATYP DOMAINNAME
        reqBuf[4] = hostBuf.length;
        hostBuf.copy(reqBuf, 5);
        reqBuf.writeUInt16BE(targetPort, 5 + hostBuf.length);
        socket.write(reqBuf);
      } else if (stage === 'connect') {
        if (chunk.length < 2 || chunk[0] !== 0x05 || chunk[1] !== 0x00) {
          cleanupError(new Error(`SOCKS5 CONNECT 失败 (code=${chunk[1] ?? -1})`));
          return;
        }
        clearTimeout(timer);
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');
        resolve(socket);
      }
    });
  });
}

function openHttpConnectTunnel(
  proxyConfig: SystemProxyConfig,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket =
      proxyConfig.protocol === 'https'
        ? tls.connect({ host: proxyConfig.host, port: proxyConfig.port, servername: proxyConfig.host })
        : net.createConnection({ host: proxyConfig.host, port: proxyConfig.port });

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('系统代理 HTTP CONNECT 隧道超时'));
    }, timeoutMs);

    const onError = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };

    socket.once('error', onError);
    socket.once(proxyConfig.protocol === 'https' ? 'secureConnect' : 'connect', () => {
      const connectReq =
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
        `Host: ${targetHost}:${targetPort}\r\n` +
        `Proxy-Connection: keep-alive\r\n\r\n`;
      socket.write(connectReq);
    });

    let headerBuf = '';
    const onData = (chunk: Buffer) => {
      headerBuf += chunk.toString('latin1');
      const idx = headerBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      socket.off('data', onData);
      socket.off('error', onError);
      clearTimeout(timer);

      const statusLine = headerBuf.slice(0, headerBuf.indexOf('\r\n'));
      const m = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
      const code = m ? Number(m[1]) : 0;
      if (code < 200 || code >= 300) {
        socket.destroy();
        reject(new Error(`系统代理返回异常状态: ${statusLine}`));
        return;
      }
      resolve(socket);
    };
    socket.on('data', onData);
  });
}

/**
 * Executes an HTTP/HTTPS GET request routed strictly through the OS System Proxy (if configured)
 * or direct OS networking / TUN tunnel (when no explicit HTTP/SOCKS server is set).
 */
export async function proxiedHttpGet(
  targetUrl: string,
  systemProxy: SystemProxyConfig,
  opts?: { timeoutMs?: number; headers?: Record<string, string> }
): Promise<{ ok: boolean; status: number; body: string }> {
  const timeoutMs = opts?.timeoutMs ?? 4500;
  const parsedTarget = new URL(targetUrl);
  const reqHeaders: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ...(opts?.headers || {}),
  };

  // Direct / TUN mode
  if (!systemProxy.enabled || !systemProxy.server) {
    const resp = await fetch(targetUrl, {
      headers: reqHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await resp.text();
    return { ok: resp.ok, status: resp.status, body };
  }

  const targetPort = Number(parsedTarget.port) || (parsedTarget.protocol === 'https:' ? 443 : 80);

  if (parsedTarget.protocol === 'http:' && (systemProxy.protocol === 'http' || systemProxy.protocol === 'https')) {
    // Plain HTTP via HTTP proxy uses absolute URI
    return await new Promise((resolve, reject) => {
      const client = systemProxy.protocol === 'https' ? https : http;
      const req = client.request(
        {
          host: systemProxy.host,
          port: systemProxy.port,
          path: targetUrl,
          method: 'GET',
          headers: { ...reqHeaders, Host: parsedTarget.host },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.from(c)));
          res.on('end', () => {
            const status = res.statusCode || 0;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('系统代理 HTTP 请求超时'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  // Establish tunnel (HTTP CONNECT or SOCKS5) then issue HTTP/HTTPS request over tunnel socket
  const tunnelSocket =
    systemProxy.protocol === 'socks5'
      ? await openSocks5Tunnel(systemProxy.host, systemProxy.port, parsedTarget.hostname, targetPort, timeoutMs)
      : await openHttpConnectTunnel(systemProxy, parsedTarget.hostname, targetPort, timeoutMs);

  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, resVal?: { ok: boolean; status: number; body: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        tunnelSocket.destroy();
        reject(err);
      } else {
        resolve(resVal!);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error('系统代理隧道请求超时'));
    }, timeoutMs);

    const requestOptions: https.RequestOptions = {
      host: parsedTarget.hostname,
      port: targetPort,
      path: `${parsedTarget.pathname}${parsedTarget.search}`,
      method: 'GET',
      headers: { ...reqHeaders, Host: parsedTarget.host, Connection: 'close' },
      createConnection: () => tunnelSocket,
    };

    if (parsedTarget.protocol === 'https:') {
      const tlsSocket = tls.connect({
        socket: tunnelSocket,
        servername: parsedTarget.hostname,
      });
      const req = https.request(
        {
          ...requestOptions,
          createConnection: () => tlsSocket,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.from(c)));
          res.on('end', () => {
            const status = res.statusCode || 0;
            finish(null, {
              ok: status >= 200 && status < 300,
              status,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      req.on('error', (err) => finish(err));
      req.end();
    } else {
      const req = http.request(requestOptions, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          const status = res.statusCode || 0;
          finish(null, {
            ok: status >= 200 && status < 300,
            status,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      });
      req.on('error', (err) => finish(err));
      req.end();
    }
  });
}

export async function checkSystemProxyConnectivity(
  existingConfig?: SystemProxyConfig
): Promise<SystemProxyConnectivityResult> {
  const proxyConfig = existingConfig || (await readSystemProxyConfig());
  const startMs = Date.now();

  let proxyReachable = true;
  if (proxyConfig.enabled && proxyConfig.host && proxyConfig.port > 0) {
    proxyReachable = await testTcpPort(proxyConfig.host, proxyConfig.port, 2500);
    if (!proxyReachable) {
      return {
        proxyConfig,
        proxyReachable: false,
        externalReachable: false,
        latencyMs: Date.now() - startMs,
        egressIp: '',
        countryCode: '',
        cityLabel: '',
        statusLabel: '本地系统代理端口未连通',
        detail: `检测到本机系统代理配置为 ${proxyConfig.server}，但端口未响应，请检查电脑外部代理软件是否已启动`,
        checkedAtMs: Date.now(),
      };
    }
  }

  let egressIp = '';
  let countryCode = '';
  let cityLabel = '';
  let externalReachable = false;

  const geoUrls = ['https://ipwho.is/', 'https://api.country.is/', 'https://ipinfo.io/json'];
  for (const url of geoUrls) {
    try {
      const r = await proxiedHttpGet(url, proxyConfig, { timeoutMs: 3800 });
      if (!r.ok || !r.body) continue;
      const data = JSON.parse(r.body) as Record<string, unknown>;
      egressIp = String(data.ip || '').trim();
      countryCode = String(data.country_code || data.country || '').trim().toUpperCase();
      const city = String(data.city || data.region || '').trim();
      cityLabel = city && countryCode ? `${city}, ${countryCode}` : countryCode || '';
      externalReachable = Boolean(egressIp || countryCode);
      if (externalReachable) break;
    } catch {
      // try next geo endpoint
    }
  }

  // Secondary check against TikTok Backstage over system proxy if geo endpoints failed/blocked
  if (!externalReachable) {
    try {
      const probe = await proxiedHttpGet('https://live-backstage.tiktok.com/login/', proxyConfig, {
        timeoutMs: 4500,
      });
      if (probe.status > 0 && probe.status < 500) {
        externalReachable = true;
      }
    } catch {
      // ignore
    }
  }

  const latencyMs = Date.now() - startMs;
  const statusLabel = externalReachable
    ? '连通正常'
    : proxyConfig.enabled
    ? '代理端口已连但外网探测超时'
    : '本机直连/TUN外网探测超时';

  const detail = externalReachable
    ? `当前使用本机系统代理（${proxyConfig.displayLabel}），无内置IP | 连通状态: 连通正常 (${latencyMs}ms)${
        egressIp ? ` | 出口IP: ${egressIp}` : ''
      }${cityLabel ? ` (${cityLabel})` : ''}`
    : `当前使用本机系统代理（${proxyConfig.displayLabel}），无内置IP | 连通状态: ${statusLabel} (${latencyMs}ms)`;

  return {
    proxyConfig,
    proxyReachable,
    externalReachable,
    latencyMs,
    egressIp,
    countryCode,
    cityLabel,
    statusLabel,
    detail,
    checkedAtMs: Date.now(),
  };
}
