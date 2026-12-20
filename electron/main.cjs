const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const {
  loadDesktopConfig,
  saveDesktopConfig,
  detectBrowserExecutable,
  chooseBrowserExecutable,
} = require('./browserLocator.cjs');
const { DesktopLicenseGuard } = require('./licenseGuard.cjs');

const APP_VERSION = app.getVersion() || '1.0.0';
const APP_TITLE = '金狮TikTok采集系统';

let mainWindow = null;
let serverProc = null;
let logStream = null;
let currentConfig = null;
let licenseGuard = null;
let isQuitting = false;
let lastHealthCheck = { ok: false, checkedAt: null, status: null, detail: '尚未执行健康检查' };
let lastErrorStack = '';
let backendExitInfo = '';
let currentLoadUrl = '';
let logFilePath = '';

function getAppRootDir() {
  return path.resolve(__dirname, '..');
}

function getResourcesDir() {
  return app.isPackaged ? process.resourcesPath : path.join(getAppRootDir(), 'resources');
}

function getWritableDirs() {
  const userDataDir = app.getPath('userData');
  const dataDir = path.join(userDataDir, 'data');
  const logsDir = path.join(userDataDir, 'logs');
  const browserCacheDir = path.join(userDataDir, 'browser-cache');
  const exportsDir = path.join(dataDir, 'exports');

  for (const dir of [userDataDir, dataDir, logsDir, browserCacheDir, exportsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return { userDataDir, dataDir, logsDir, browserCacheDir, exportsDir };
}

function redactSensitive(text) {
  return String(text || '')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/("(?:password|token|accessToken|agentToken|secret|cookie)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/((?:password|token|accessToken|agentToken|secret)=)[^&\s]+/gi, '$1[REDACTED]');
}

function initLogger(logsDir) {
  const dateTag = new Date().toISOString().slice(0, 10);
  logFilePath = path.join(logsDir, `desktop-${dateTag}.log`);
  try {
    logStream = fs.createWriteStream(logFilePath, { flags: 'a' });
    logStream.on('error', (err) => {
      try {
        process.stderr.write(`[logger:error] ${String(err)}\n`);
      } catch {
        // ignore stderr failures
      }
      logStream = null;
    });
  } catch (err) {
    process.stderr.write(`[logger:init-error] ${String(err)}\n`);
    logStream = null;
  }
  writeLog(`=== 启动 ${APP_TITLE} v${APP_VERSION} ===`);
  writeLog(`平台: ${process.platform} ${process.arch} | 数据目录: ${path.dirname(logsDir)}`);
}

function writeLog(message) {
  const line = `[${new Date().toISOString()}] ${redactSensitive(message)}\n`;
  if (logStream && !logStream.destroyed) {
    try {
      logStream.write(line);
    } catch {
      // ignore stream write failures
    }
  }
  try {
    process.stdout.write(line);
  } catch {
    // ignore stdout failures
  }
}

function safeOpenExternal(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(value)) return Promise.resolve(false);
  return shell.openExternal(value).then(
    () => true,
    (err) => {
      writeLog(`[external:error] 打开外部链接失败: ${err?.message || String(err)}`);
      return false;
    }
  );
}

function getSafeParentWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
}

function getAllowedLocalOrigin() {
  const port = Number(currentConfig?.port) || 3000;
  return `http://127.0.0.1:${port}`;
}

function isAllowedNavigationUrl(rawUrl) {
  const val = String(rawUrl || '');
  if (val.startsWith('data:text/html')) return true;
  try {
    const u = new URL(val);
    return u.origin === getAllowedLocalOrigin();
  } catch {
    return false;
  }
}

function isAllowedIpcSender(event, channel) {
  const senderUrl = String(event?.senderFrame?.url || event?.sender?.getURL?.() || '');
  const ok = isAllowedNavigationUrl(senderUrl);
  if (!ok) {
    writeLog(`[ipc-invalid] channel=${channel} origin=${senderUrl || '(empty)'}`);
  }
  return ok;
}

function assertIpcSender(event, channel) {
  if (!isAllowedIpcSender(event, channel)) {
    throw new Error('非受信任的窗口来源，已拒绝 IPC 请求');
  }
}

const EDITABLE_CONFIG_KEYS = new Set([
  'browserPath',
  'autoOpenUi',
  'licenseServerUrl',
  'agentToken',
  'lastKnownBrowser',
]);

function buildFallbackErrorDataUrl(title, message, detail) {
  const esc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;padding:24px;box-sizing:border-box;}
  .card{max-width:640px;width:100%;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.45);}
  h1{margin:0 0 10px;font-size:20px;color:#fbbf24;}
  p{margin:0 0 12px;font-size:13px;line-height:1.6;color:#e2e8f0;}
  pre{background:#0b1120;border:1px solid #334155;border-radius:10px;padding:12px;font-size:12px;color:#94a3b8;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;margin:0 0 18px;}
  .actions{display:flex;gap:10px;flex-wrap:wrap;}
  button{border:0;border-radius:8px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer;}
  .primary{background:#fbbf24;color:#0f172a;}
  .secondary{background:#334155;color:#f8fafc;}
</style>
</head>
<body>
  <div class="card">
    <h1>${esc(title)}</h1>
    <p>${esc(message)}</p>
    <pre>${esc(detail)}</pre>
    <div class="actions">
      <button class="primary" onclick="location.href='${esc(currentLoadUrl || 'http://127.0.0.1:3000')}'">重试加载界面</button>
      <button class="secondary" onclick="window.glDesktop && window.glDesktop.openUserDataDir && window.glDesktop.openUserDataDir()">打开日志目录</button>
      <button class="secondary" onclick="window.glDesktop && window.glDesktop.exportDiagnostics && window.glDesktop.exportDiagnostics()">导出诊断日志</button>
    </div>
    <p style="margin-top:14px;font-size:12px;color:#94a3b8;">也可通过顶部菜单「帮助 → 导出诊断日志」或「帮助 → 打开开发者工具」进一步排查。</p>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function exportDiagnosticsWithDialog(parentWindow, dirs) {
  const payload = {
    appTitle: APP_TITLE,
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    platform: `${process.platform} ${process.arch}`,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    installDir: getAppRootDir(),
    resourcesDir: getResourcesDir(),
    userDataDir: dirs?.userDataDir || app.getPath('userData'),
    logsDir: dirs?.logsDir || '',
    logFilePath,
    frontendUrl: currentLoadUrl,
    backendPort: currentConfig?.port || null,
    backendRunning: Boolean(serverProc && !serverProc.killed),
    backendExitInfo,
    lastHealthCheck,
    lastErrorStack,
    distIndexExists: fs.existsSync(path.join(getAppRootDir(), 'dist', 'index.html')),
    serverBundleExists: fs.existsSync(path.join(getAppRootDir(), 'dist-server', 'server.mjs')),
    recentLogTail: '',
  };
  if (logFilePath && fs.existsSync(logFilePath)) {
    try {
      const content = fs.readFileSync(logFilePath, 'utf8');
      payload.recentLogTail = content.slice(-24000);
    } catch (e) {
      payload.recentLogTail = `读取日志失败: ${String(e)}`;
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const res = await dialog.showSaveDialog(getSafeParentWindow(), {
    title: '导出诊断日志',
    defaultPath: `goldenlion-diagnostics-${stamp}.json`,
    filters: [{ name: 'JSON 诊断报告 (*.json)', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    fs.writeFileSync(res.filePath, redactSensitive(JSON.stringify(payload, null, 2)), 'utf8');
    return { ok: true, path: res.filePath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeLog(`[diagnostics:error] 写入诊断报告失败: ${msg}`);
    return { ok: false, error: `写入诊断日志失败: ${msg}` };
  }
}

function waitForServerReady(port, timeoutMs = 25000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const checkPath = (probePath, onFail) => {
      const req = http.get(
        { host: '127.0.0.1', port, path: probePath, timeout: 2000 },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (body.length < 2000) body += chunk;
          });
          res.on('end', () => {
            lastHealthCheck = {
              ok: Boolean(res.statusCode && res.statusCode < 500),
              checkedAt: new Date().toISOString(),
              status: res.statusCode,
              detail: `${probePath} -> ${res.statusCode} ${body.slice(0, 300)}`,
            };
            if (res.statusCode && res.statusCode < 500) {
              resolve(true);
            } else {
              onFail();
            }
          });
        }
      );
      req.on('error', (err) => {
        lastHealthCheck = {
          ok: false,
          checkedAt: new Date().toISOString(),
          status: null,
          detail: `${probePath} -> ${String(err)}`,
        };
        onFail();
      });
      req.on('timeout', () => {
        req.destroy();
        onFail();
      });
    };

    const ping = () => {
      checkPath('/api/health', () => checkPath('/api/edition', retry));
    };

    const retry = () => {
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`本地后端服务在 ${timeoutMs / 1000} 秒内未就绪（端口 ${port}）`));
        return;
      }
      setTimeout(ping, 400);
    };

    ping();
  });
}

function startBackendServer(dirs, cfg, detectedBrowser) {
  stopBackendServer();

  const rootDir = getAppRootDir();
  const bundledServerEntry = path.join(rootDir, 'dist-server', 'server.mjs');
  const devServerEntry = path.join(rootDir, 'server.ts');

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    ELECTRON_RUN_AS_NODE: '1',
    GL_DESKTOP_PACKAGED: '1',
    GL_ROOT_DIR: rootDir,
    GL_DATA_DIR: dirs.dataDir,
    GL_BROWSER_CACHE_DIR: dirs.browserCacheDir,
    PORT: String(cfg.port),
    APP_EDITION: cfg.edition,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || dirs.browserCacheDir,
  };

  if (detectedBrowser && detectedBrowser.found && detectedBrowser.path) {
    env.CHROME_PATH = detectedBrowser.path;
  }

  let entryScript = bundledServerEntry;
  let spawnArgs = [entryScript];

  if (!fs.existsSync(bundledServerEntry)) {
    writeLog(`未找到预编译后端 ${bundledServerEntry}，请先运行 npm run build:server`);
    entryScript = devServerEntry;
    spawnArgs = ['--experimental-strip-types', entryScript];
  }

  writeLog(`启动本地后端: port=${cfg.port}, edition=${cfg.edition}, browser=${env.CHROME_PATH || 'auto'}`);

  try {
    serverProc = spawn(process.execPath, spawnArgs, {
      cwd: dirs.userDataDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (err) {
    backendExitInfo = `spawn_error=${err?.message || String(err)} at ${new Date().toISOString()}`;
    writeLog(`[backend:spawn-error] ${backendExitInfo}`);
    serverProc = null;
    return;
  }

  serverProc.on('error', (err) => {
    backendExitInfo = `proc_error=${err?.message || String(err)} at ${new Date().toISOString()}`;
    writeLog(`[backend:error] ${backendExitInfo}`);
  });
  serverProc.stdout?.on('data', (chunk) => {
    writeLog(`[backend] ${String(chunk).trimEnd()}`);
  });
  serverProc.stderr?.on('data', (chunk) => {
    writeLog(`[backend:err] ${String(chunk).trimEnd()}`);
  });
  serverProc.on('exit', (code, signal) => {
    backendExitInfo = `code=${code} signal=${signal} at ${new Date().toISOString()}`;
    writeLog(`[backend] 已退出 ${backendExitInfo}`);
    serverProc = null;
  });
}

function stopBackendServer() {
  if (!serverProc) return;
  try {
    serverProc.kill('SIGTERM');
  } catch {
    // ignore kill errors
  }
  serverProc = null;
}

function getUserscriptSourcePath() {
  const candidates = [
    path.join(getResourcesDir(), 'goldenlion-bridge.user.js'),
    path.join(getAppRootDir(), 'dist-server', 'goldenlion-bridge.user.js'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

async function exportUserscriptWithDialog(parentWindow) {
  const src = getUserscriptSourcePath();
  const safeWin = getSafeParentWindow();
  if (!src) {
    if (safeWin) {
      dialog.showMessageBox(safeWin, {
        type: 'warning',
        title: '未找到油猴脚本',
        message: '未找到随包附带的 goldenlion-bridge.user.js 文件。',
      }).catch(() => {});
    }
    return { ok: false, error: 'userscript not found' };
  }
  const result = await dialog.showSaveDialog(safeWin, {
    title: '导出 Tampermonkey 油猴桥接脚本',
    defaultPath: 'goldenlion-bridge.user.js',
    filters: [{ name: 'Userscript (*.user.js)', extensions: ['js'] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    fs.copyFileSync(src, result.filePath);
    return { ok: true, path: result.filePath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeLog(`[userscript:error] 导出油猴脚本失败: ${msg}`);
    return { ok: false, error: `导出油猴脚本失败: ${msg}` };
  }
}

function buildAppMenu(dirs) {
  const template = [
    {
      label: '系统',
      submenu: [
        {
          label: '打开管理界面',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.loadURL(getAllowedLocalOrigin());
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.focus();
            }
          },
        },
        {
          label: '重新加载页面',
          role: 'reload',
        },
        { type: 'separator' },
        {
          label: '打开数据与日志目录',
          click: () => shell.openPath(dirs.userDataDir),
        },
        {
          label: '退出系统',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: '浏览器与脚本',
      submenu: [
        {
          label: '检测本机 Chromium / Chrome / Edge',
          click: () => {
            const info = detectBrowserExecutable(currentConfig.browserPath, getResourcesDir());
            dialog.showMessageBox(getSafeParentWindow(), {
              type: info.found ? 'info' : 'warning',
              title: '浏览器检测结果',
              message: info.found
                ? `已检测到可用浏览器：${info.label}\n路径：${info.path}`
                : '未检测到 Chrome / Edge / Chromium，请点击「手动选择浏览器可执行文件」或安装 Google Chrome。',
            }).catch(() => {});
          },
        },
        {
          label: '手动选择浏览器可执行文件...',
          click: async () => {
            const pick = await chooseBrowserExecutable(getSafeParentWindow());
            if (!pick.canceled && pick.path) {
              currentConfig = saveDesktopConfig(dirs.userDataDir, {
                ...currentConfig,
                browserPath: pick.path,
                lastKnownBrowser: pick.path,
              });
              const choice = await dialog.showMessageBox(getSafeParentWindow(), {
                type: 'question',
                buttons: ['立即重启后端生效', '稍后手动重启'],
                defaultId: 0,
                title: '已保存浏览器路径',
                message: `浏览器路径已更新为：\n${pick.path}\n是否立即重启本地后端以生效？`,
              });
              if (choice.response === 0) {
                const detected = detectBrowserExecutable(currentConfig.browserPath, getResourcesDir());
                startBackendServer(dirs, currentConfig, detected);
                await waitForServerReady(currentConfig.port).catch(() => {});
                if (mainWindow && !mainWindow.isDestroyed()) {
                  mainWindow.reload();
                }
              }
            }
          },
        },
        { type: 'separator' },
        {
          label: '导出油猴脚本 (goldenlion-bridge.user.js)...',
          click: () => exportUserscriptWithDialog(getSafeParentWindow()),
        },
      ],
    },
    {
      label: '授权状态',
      submenu: [
        {
          label: '查看当前授权与设备信息',
          click: () => {
            const snap = licenseGuard.getSnapshot();
            dialog.showMessageBox(getSafeParentWindow(), {
              type: snap.authorized ? 'info' : 'warning',
              title: '授权与设备绑定状态',
              message: [
                `状态：${snap.reasonLabel}`,
                `设备 ID：${currentConfig.deviceId}`,
                `说明：${snap.message}`,
                snap.configured
                  ? `今日采集：${snap.todayCollected} / ${snap.dailyLimit || '不限'}`
                  : '如需接入 SaaS 总后台计费授权，请在数据目录 desktop-config.json 中填写 licenseServerUrl 和 agentToken 后重启。',
              ].join('\n'),
            }).catch(() => {});
          },
        },
        {
          label: '立即同步授权心跳',
          click: async () => {
            const snap = await licenseGuard.sendHeartbeat();
            dialog.showMessageBox(getSafeParentWindow(), {
              type: snap.authorized ? 'info' : 'warning',
              title: '心跳同步结果',
              message: `${snap.reasonLabel}：${snap.message}`,
            }).catch(() => {});
          },
        },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '打开开发者工具',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.openDevTools({ mode: 'detach' });
            }
          },
        },
        {
          label: '导出诊断日志...',
          click: () => exportDiagnosticsWithDialog(getSafeParentWindow(), dirs),
        },
        {
          label: '查看中文安装说明',
          click: () => {
            const docPath = path.join(getResourcesDir(), 'WINDOWS_INSTALLER_GUIDE.md');
            if (fs.existsSync(docPath)) {
              shell.openPath(docPath);
            } else {
              dialog.showMessageBox(getSafeParentWindow(), {
                type: 'info',
                title: '关于本程序',
                message: `${APP_TITLE} v${APP_VERSION}\n数据目录：${dirs.userDataDir}`,
              }).catch(() => {});
            }
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers(dirs) {
  ipcMain.handle('gl:get-config', (event) => {
    assertIpcSender(event, 'gl:get-config');
    return {
      ...currentConfig,
      userDataDir: dirs.userDataDir,
      logsDir: dirs.logsDir,
      browserCacheDir: dirs.browserCacheDir,
      // 不向前端暴露完整 token 明文，仅告知是否已配置
      agentToken: currentConfig.agentToken ? '********' : '',
      agentTokenConfigured: Boolean(currentConfig.agentToken),
    };
  });

  ipcMain.handle('gl:save-config', async (event, patch) => {
    assertIpcSender(event, 'gl:save-config');
    const safePatch = {};
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      for (const [k, v] of Object.entries(patch)) {
        if (!EDITABLE_CONFIG_KEYS.has(k)) {
          writeLog(`[ipc-invalid] gl:save-config 忽略非白名单字段: ${k}`);
          continue;
        }
        safePatch[k] = v;
      }
    }
    const merged = {
      ...currentConfig,
      ...safePatch,
    };
    if (safePatch.agentToken === '********') {
      merged.agentToken = currentConfig.agentToken;
    }
    currentConfig = saveDesktopConfig(dirs.userDataDir, merged);
    licenseGuard.configure(currentConfig);
    licenseGuard.start(45000);
    return {
      ok: true,
      config: { ...currentConfig, agentToken: currentConfig.agentToken ? '********' : '' },
    };
  });

  ipcMain.handle('gl:detect-browser', (event) => {
    assertIpcSender(event, 'gl:detect-browser');
    return detectBrowserExecutable(currentConfig.browserPath, getResourcesDir());
  });

  ipcMain.handle('gl:select-browser-file', async (event) => {
    assertIpcSender(event, 'gl:select-browser-file');
    const pick = await chooseBrowserExecutable(getSafeParentWindow());
    if (!pick.canceled && pick.path) {
      currentConfig = saveDesktopConfig(dirs.userDataDir, {
        ...currentConfig,
        browserPath: pick.path,
        lastKnownBrowser: pick.path,
      });
    }
    return pick;
  });

  ipcMain.handle('gl:open-user-data-dir', (event) => {
    assertIpcSender(event, 'gl:open-user-data-dir');
    return shell.openPath(dirs.userDataDir);
  });
  ipcMain.handle('gl:export-diagnostics', (event) => {
    assertIpcSender(event, 'gl:export-diagnostics');
    return exportDiagnosticsWithDialog(getSafeParentWindow(), dirs);
  });
  ipcMain.handle('gl:get-license-snapshot', (event) => {
    assertIpcSender(event, 'gl:get-license-snapshot');
    return licenseGuard.getSnapshot();
  });
  ipcMain.handle('gl:sync-license-now', (event) => {
    assertIpcSender(event, 'gl:sync-license-now');
    return licenseGuard.sendHeartbeat();
  });
  ipcMain.handle('gl:export-userscript', (event) => {
    assertIpcSender(event, 'gl:export-userscript');
    return exportUserscriptWithDialog(getSafeParentWindow());
  });
  ipcMain.handle('gl:open-external-url', (event, rawUrl) => {
    assertIpcSender(event, 'gl:open-external-url');
    return safeOpenExternal(rawUrl);
  });
}

function attachWindowGuards(win, label) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    void safeOpenExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, navUrl) => {
    if (isAllowedNavigationUrl(navUrl)) return;
    event.preventDefault();
    writeLog(`[navigation-failed] ${label} 阻止跳转到非受信任地址: ${navUrl}`);
    void safeOpenExternal(navUrl);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    const detail = `reason=${details?.reason} exitCode=${details?.exitCode}\n${lastErrorStack}`;
    lastErrorStack = detail;
    writeLog(`[renderer-crashed] ${label} ${detail}`);
    if (!win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      win.loadURL(
        buildFallbackErrorDataUrl(
          '界面渲染进程异常退出',
          '检测到渲染进程意外终止，已自动显示恢复页。',
          detail
        )
      );
    }
  });

  win.on('unresponsive', () => {
    writeLog(`[renderer-unresponsive] ${label} 窗口暂时无响应`);
  });

  win.on('closed', () => {
    writeLog(`[window-closed] ${label}`);
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
}

function createMainWindow(port) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  const iconCandidate = path.join(getResourcesDir(), 'icon.ico');
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: `${APP_TITLE} v${APP_VERSION}`,
    backgroundColor: '#f7f8fa',
    ...(fs.existsSync(iconCandidate) ? { icon: iconCandidate } : {}),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  writeLog(`[window-created] main port=${port}`);

  let shown = false;
  const ensureShown = () => {
    if (!shown && !win.isDestroyed()) {
      shown = true;
      win.show();
    }
  };
  const showFallbackTimer = setTimeout(ensureShown, 5000);

  win.once('ready-to-show', () => {
    clearTimeout(showFallbackTimer);
    ensureShown();
  });

  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      const entry = `[renderer:${level}] ${message} (${sourceId}:${line})`;
      writeLog(entry);
      if (level >= 3) lastErrorStack = `${entry}\n${lastErrorStack}`.slice(0, 4000);
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    const detail = `URL: ${validatedURL}\n错误码: ${errorCode}\n说明: ${errorDescription}\n后端状态: ${backendExitInfo || '运行中'}\n健康检查: ${JSON.stringify(lastHealthCheck)}`;
    lastErrorStack = detail;
    writeLog(`[navigation-failed] ${detail}`);
    ensureShown();
    if (!validatedURL.startsWith('data:text/html') && !win.isDestroyed()) {
      win.loadURL(
        buildFallbackErrorDataUrl(
          '页面加载失败（已阻止白屏）',
          '金狮TikTok采集系统界面未能正常加载，请重试或导出诊断日志排查。',
          detail
        )
      );
    }
  });

  attachWindowGuards(win, 'main');

  win.on('closed', () => {
    clearTimeout(showFallbackTimer);
  });

  const safePort = Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535 ? Number(port) : 3000;
  currentLoadUrl = `http://127.0.0.1:${safePort}`;
  win.loadURL(currentLoadUrl);
  return win;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dirs = getWritableDirs();
    initLogger(dirs.logsDir);
    currentConfig = loadDesktopConfig(dirs.userDataDir);

    licenseGuard = new DesktopLicenseGuard({
      appVersion: APP_VERSION,
      onStateChange: (snap) => {
        writeLog(`[license] ${snap.reasonLabel} (${snap.code}): ${snap.message}`);
      },
      onForceStop: (code, msg) => {
        writeLog(`[license:stop] code=${code} msg=${msg}`);
        stopBackendServer();
        if (mainWindow) {
          dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: '授权已失效或被远程停用',
            message: `${msg}\n\n错误代码：${code}\n本地采集服务已自动停止。请联系管理员续费或重新绑定设备。`,
          });
        }
      },
    });
    licenseGuard.configure(currentConfig);

    registerIpcHandlers(dirs);
    buildAppMenu(dirs);

    const detectedBrowser = detectBrowserExecutable(currentConfig.browserPath, getResourcesDir());
    writeLog(
      detectedBrowser.found
        ? `检测到浏览器 [${detectedBrowser.label}]: ${detectedBrowser.path}`
        : '未检测到本地浏览器，启动后可在菜单中手动选择浏览器可执行文件'
    );

    startBackendServer(dirs, currentConfig, detectedBrowser);

    try {
      await waitForServerReady(currentConfig.port, 30000);
      writeLog(`后端服务已就绪: http://127.0.0.1:${currentConfig.port}`);
      createMainWindow(currentConfig.port);
      licenseGuard.start(45000);
    } catch (err) {
      lastErrorStack = err instanceof Error ? err.stack || err.message : String(err);
      writeLog(`启动失败: ${lastErrorStack}`);
      const iconCandidate = path.join(getResourcesDir(), 'icon.ico');
      const fallbackWin = new BrowserWindow({
        width: 900,
        height: 600,
        title: `${APP_TITLE} · 启动诊断`,
        backgroundColor: '#0f172a',
        ...(fs.existsSync(iconCandidate) ? { icon: iconCandidate } : {}),
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      mainWindow = fallbackWin;
      writeLog('[window-created] startup-diagnostics');
      attachWindowGuards(fallbackWin, 'startup-diagnostics');
      const detail = [
        `错误: ${String(err)}`,
        `安装目录: ${getAppRootDir()}`,
        `资源目录: ${getResourcesDir()}`,
        `端口: ${currentConfig.port}`,
        `后端退出信息: ${backendExitInfo || '未退出'}`,
        `最后健康检查: ${JSON.stringify(lastHealthCheck)}`,
        `日志目录: ${dirs.logsDir}`,
      ].join('\n');
      fallbackWin.loadURL(
        buildFallbackErrorDataUrl(
          '金狮采集系统启动失败',
          '本地后端服务未能成功启动，可能是端口被占用、数据库初始化异常或杀毒软件拦截。',
          detail
        )
      );
    }
  });

  process.on('uncaughtException', (err) => {
    const stack = err instanceof Error ? err.stack || err.message : String(err);
    lastErrorStack = redactSensitive(stack).slice(0, 4000);
    writeLog(`[main:uncaughtException] ${lastErrorStack}`);
  });

  process.on('unhandledRejection', (reason) => {
    const stack = reason instanceof Error ? reason.stack || reason.message : String(reason);
    lastErrorStack = redactSensitive(stack).slice(0, 4000);
    writeLog(`[main:unhandledRejection] ${lastErrorStack}`);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    licenseGuard?.stop();
    stopBackendServer();
    if (logStream) {
      logStream.end();
      logStream = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || isQuitting) {
      app.quit();
    }
  });
}
