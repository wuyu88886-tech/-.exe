const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { dialog } = require('electron');

const DEFAULT_CONFIG = {
  port: 3000,
  edition: 'master',
  browserPath: '',
  autoOpenUi: true,
  licenseServerUrl: '',
  agentToken: '',
  deviceId: '',
  lastKnownBrowser: '',
};

function getConfigPath(userDataDir) {
  return path.join(userDataDir, 'desktop-config.json');
}

function generateDeviceId() {
  const hostHash = crypto
    .createHash('sha256')
    .update(`${os.hostname()}|${os.platform()}|${os.arch()}|${crypto.randomUUID()}`)
    .digest('hex')
    .slice(0, 16);
  return `GLWIN-${hostHash.toUpperCase()}`;
}

function loadDesktopConfig(userDataDir) {
  const cfgPath = getConfigPath(userDataDir);
  let parsed = {};
  try {
    if (fs.existsSync(cfgPath)) {
      parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {
    parsed = {};
  }
  const merged = {
    ...DEFAULT_CONFIG,
    ...parsed,
  };
  if (!merged.deviceId || typeof merged.deviceId !== 'string') {
    merged.deviceId = generateDeviceId();
    saveDesktopConfig(userDataDir, merged);
  }
  const portNum = Number(merged.port);
  merged.port = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 3000;
  merged.edition = merged.edition === 'collector' ? 'collector' : 'master';
  return merged;
}

function saveDesktopConfig(userDataDir, nextConfig) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const cfgPath = getConfigPath(userDataDir);
  const safe = {
    port:
      Number.isInteger(Number(nextConfig.port)) &&
      Number(nextConfig.port) >= 1024 &&
      Number(nextConfig.port) <= 65535
        ? Number(nextConfig.port)
        : 3000,
    edition: nextConfig.edition === 'collector' ? 'collector' : 'master',
    browserPath: typeof nextConfig.browserPath === 'string' ? nextConfig.browserPath.trim() : '',
    autoOpenUi: nextConfig.autoOpenUi !== false,
    licenseServerUrl:
      typeof nextConfig.licenseServerUrl === 'string'
        ? nextConfig.licenseServerUrl.trim().replace(/\/+$/, '')
        : '',
    agentToken: typeof nextConfig.agentToken === 'string' ? nextConfig.agentToken.trim() : '',
    deviceId:
      typeof nextConfig.deviceId === 'string' && nextConfig.deviceId.trim()
        ? nextConfig.deviceId.trim()
        : generateDeviceId(),
    lastKnownBrowser:
      typeof nextConfig.lastKnownBrowser === 'string' ? nextConfig.lastKnownBrowser.trim() : '',
  };
  fs.writeFileSync(cfgPath, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

function findPlaywrightChromium(baseDir) {
  const candidates = [];
  if (!baseDir || !fs.existsSync(baseDir)) return candidates;
  try {
    const entries = fs.readdirSync(baseDir);
    for (const entry of entries) {
      if (!entry.startsWith('chromium-')) continue;
      const winBin = path.join(baseDir, entry, 'chrome-win', 'chrome.exe');
      const winBin64 = path.join(baseDir, entry, 'chrome-win64', 'chrome.exe');
      const macBin = path.join(
        baseDir,
        entry,
        'chrome-mac',
        'Chromium.app',
        'Contents',
        'MacOS',
        'Chromium'
      );
      const linuxBin = path.join(baseDir, entry, 'chrome-linux', 'chrome');
      candidates.push(winBin, winBin64, macBin, linuxBin);
    }
  } catch {
    // ignore scan errors
  }
  return candidates;
}

/**
 * 自动检测浏览器优先级：
 * 1. 用户手动指定的路径
 * 2. 安装包内置 Chromium（resources/chromium/chrome.exe）
 * 3. 本机 Google Chrome
 * 4. 本机 Playwright 缓存 Chromium
 * 5. 本机 Brave / Microsoft Edge
 */
function detectBrowserExecutable(customPath, resourcesDir) {
  const candidates = [];

  if (customPath && customPath.trim()) {
    candidates.push({ source: 'manual', label: '手动选择浏览器', path: customPath.trim() });
  }

  if (resourcesDir) {
    candidates.push(
      {
        source: 'bundled',
        label: '安装包内置 Chromium',
        path: path.join(resourcesDir, 'chromium', 'chrome.exe'),
      },
      {
        source: 'bundled',
        label: '安装包内置 Chromium',
        path: path.join(resourcesDir, 'chromium', 'chrome-win', 'chrome.exe'),
      }
    );
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';

    candidates.push(
      { source: 'chrome', label: 'Google Chrome', path: path.join(pf, 'Google\\Chrome\\Application\\chrome.exe') },
      { source: 'chrome', label: 'Google Chrome (x86)', path: path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe') },
      { source: 'chrome', label: 'Google Chrome (用户目录)', path: localAppData ? path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe') : '' }
    );

    if (localAppData) {
      for (const p of findPlaywrightChromium(path.join(localAppData, 'ms-playwright'))) {
        candidates.push({ source: 'playwright', label: 'Playwright Chromium', path: p });
      }
    }

    candidates.push(
      { source: 'brave', label: 'Brave 浏览器', path: path.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe') },
      { source: 'edge', label: 'Microsoft Edge', path: path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe') },
      { source: 'edge', label: 'Microsoft Edge (x86)', path: path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe') }
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      { source: 'chrome', label: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { source: 'edge', label: 'Microsoft Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' }
    );
    for (const p of findPlaywrightChromium(path.join(os.homedir(), 'Library/Caches/ms-playwright'))) {
      candidates.push({ source: 'playwright', label: 'Playwright Chromium', path: p });
    }
  } else {
    candidates.push(
      { source: 'chrome', label: 'Google Chrome', path: '/usr/bin/google-chrome' },
      { source: 'chromium', label: 'Chromium', path: '/usr/bin/chromium' },
      { source: 'chromium', label: 'Chromium', path: '/usr/bin/chromium-browser' }
    );
    for (const p of findPlaywrightChromium(path.join(os.homedir(), '.cache/ms-playwright'))) {
      candidates.push({ source: 'playwright', label: 'Playwright Chromium', path: p });
    }
  }

  for (const cand of candidates) {
    if (cand.path && fs.existsSync(cand.path)) {
      return { found: true, ...cand };
    }
  }
  return { found: false, source: 'none', label: '未检测到可用浏览器', path: '' };
}

async function chooseBrowserExecutable(parentWindow) {
  const filters =
    process.platform === 'win32'
      ? [{ name: '浏览器可执行文件 (*.exe)', extensions: ['exe'] }]
      : [{ name: '所有文件', extensions: ['*'] }];

  const result = await dialog.showOpenDialog(parentWindow || undefined, {
    title: '选择 Chrome / Chromium / Edge 浏览器可执行文件',
    properties: ['openFile'],
    filters,
  });

  if (result.canceled || !result.filePaths || !result.filePaths.length) {
    return { canceled: true, path: '' };
  }
  return { canceled: false, path: result.filePaths[0] };
}

module.exports = {
  loadDesktopConfig,
  saveDesktopConfig,
  detectBrowserExecutable,
  chooseBrowserExecutable,
};
