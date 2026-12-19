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

function initLogger(logsDir) {
  const dateTag = new Date().toISOString().slice(0, 10);
  const logFile = path.join(logsDir, `desktop-${dateTag}.log`);
  logStream = fs.createWriteStream(logFile, { flags: 'a' });
  writeLog(`=== 启动 ${APP_TITLE} v${APP_VERSION} ===`);
  writeLog(`平台: ${process.platform} ${process.arch} | 数据目录: ${path.dirname(logsDir)}`);
}

function writeLog(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  if (logStream) {
    logStream.write(line);
  }
  process.stdout.write(line);
}

function waitForServerReady(port, timeoutMs = 25000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/edition', timeout: 2000 },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            resolve(true);
          } else {
            retry();
          }
        }
      );
      req.on('error', retry);
      req.on('timeout', () => {
        req.destroy();
        retry();
      });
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

  serverProc = spawn(process.execPath, spawnArgs, {
    cwd: dirs.userDataDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  serverProc.stdout.on('data', (chunk) => {
    writeLog(`[backend] ${String(chunk).trimEnd()}`);
  });
  serverProc.stderr.on('data', (chunk) => {
    writeLog(`[backend:err] ${String(chunk).trimEnd()}`);
  });
  serverProc.on('exit', (code, signal) => {
    writeLog(`[backend] 已退出 code=${code} signal=${signal}`);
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
  if (!src) {
    dialog.showMessageBox(parentWindow, {
      type: 'warning',
      title: '未找到油猴脚本',
      message: '未找到随包附带的 goldenlion-bridge.user.js 文件。',
    });
    return { ok: false, error: 'userscript not found' };
  }
  const result = await dialog.showSaveDialog(parentWindow, {
    title: '导出 Tampermonkey 油猴桥接脚本',
    defaultPath: 'goldenlion-bridge.user.js',
    filters: [{ name: 'Userscript (*.user.js)', extensions: ['js'] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  fs.copyFileSync(src, result.filePath);
  return { ok: true, path: result.filePath };
}

function buildAppMenu(dirs) {
  const template = [
    {
      label: '系统',
      submenu: [
        {
          label: '打开管理界面',
          click: () => {
            if (mainWindow) {
              mainWindow.loadURL(`http://127.0.0.1:${currentConfig.port}`);
              mainWindow.focus();
              主窗口.webContents.openDevTools({ mode: 'detach' });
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
            dialog.showMessageBox(mainWindow, {
              type: info.found ? 'info' : 'warning',
              title: '浏览器检测结果',
              message: info.found
                ? `已检测到可用浏览器：${info.label}\n路径：${info.path}`
                : '未检测到 Chrome / Edge / Chromium，请点击「手动选择浏览器可执行文件」或安装 Google Chrome。',
            });
          },
        },
        {
          label: '手动选择浏览器可执行文件...',
          click: async () => {
            const pick = await chooseBrowserExecutable(mainWindow);
            if (!pick.canceled && pick.path) {
              currentConfig = saveDesktopConfig(dirs.userDataDir, {
                ...currentConfig,
                browserPath: pick.path,
                lastKnownBrowser: pick.path,
              });
              const choice = await dialog.showMessageBox(mainWindow, {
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
                mainWindow?.reload();
              }
            }
          },
        },
        { type: 'separator' },
        {
          label: '导出油猴脚本 (goldenlion-bridge.user.js)...',
          click: () => exportUserscriptWithDialog(mainWindow),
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
            dialog.showMessageBox(mainWindow, {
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
            });
          },
        },
        {
          label: '立即同步授权心跳',
          click: async () => {
            const snap = await licenseGuard.sendHeartbeat();
            dialog.showMessageBox(mainWindow, {
              type: snap.authorized ? 'info' : 'warning',
              title: '心跳同步结果',
              message: `${snap.reasonLabel}：${snap.message}`,
            });
          },
        },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '打开开发者工具',
          click: () => mainWindow?.webContents.openDevTools({ mode: 'detach' }),
        },
        {
          label: '查看中文安装说明',
          click: () => {
            const docPath = path.join(getResourcesDir(), 'WINDOWS_INSTALLER_GUIDE.md');
            if (fs.existsSync(docPath)) {
              shell.openPath(docPath);
            } else {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: '关于本程序',
                message: `${APP_TITLE} v${APP_VERSION}\n数据目录：${dirs.userDataDir}`,
              });
            }
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers(dirs) {
  ipcMain.handle('gl:get-config', () => ({
    ...currentConfig,
    userDataDir: dirs.userDataDir,
    logsDir: dirs.logsDir,
    browserCacheDir: dirs.browserCacheDir,
    // 不向前端暴露完整 token 明文，仅告知是否已配置
    agentToken: currentConfig.agentToken ? '********' : '',
    agentTokenConfigured: Boolean(currentConfig.agentToken),
  }));

  ipcMain.handle('gl:save-config', async (_event, patch) => {
    const merged = {
      ...currentConfig,
      ...(patch && typeof patch === 'object' ? patch : {}),
    };
    if (patch && patch.agentToken === '********') {
      merged.agentToken = currentConfig.agentToken;
    }
    currentConfig = saveDesktopConfig(dirs.userDataDir, merged);
    licenseGuard.configure(currentConfig);
    licenseGuard.start(45000);
    return { ok: true, config: { ...currentConfig, agentToken: currentConfig.agentToken ? '********' : '' } };
  });

  ipcMain.handle('gl:detect-browser', () =>
    detectBrowserExecutable(currentConfig.browserPath, getResourcesDir())
  );

  ipcMain.handle('gl:select-browser-file', async () => {
    const pick = await chooseBrowserExecutable(mainWindow);
    if (!pick.canceled && pick.path) {
      currentConfig = saveDesktopConfig(dirs.userDataDir, {
        ...currentConfig,
        browserPath: pick.path,
        lastKnownBrowser: pick.path,
      });
    }
    return pick;
  });

  ipcMain.handle('gl:open-user-data-dir', () => shell.openPath(dirs.userDataDir));
  ipcMain.handle('gl:get-license-snapshot', () => licenseGuard.getSnapshot());
  ipcMain.handle('gl:sync-license-now', () => licenseGuard.sendHeartbeat());
  ipcMain.handle('gl:export-userscript', () => exportUserscriptWithDialog(mainWindow));
  ipcMain.handle('gl:open-external-url', (_event, rawUrl) => {
    const value = String(rawUrl || '').trim();
    if (/^https?:\/\//i.test(value)) {
      return shell.openExternal(value);
    }
    return false;
  });
}

function createMainWindow(port) {
  const iconCandidate = path.join(getResourcesDir(), 'icon.ico');
  mainWindow = new BrowserWindow({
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

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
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
      writeLog(`启动失败: ${String(err)}`);
      dialog.showErrorBox(
        '金狮采集系统启动失败',
        `${String(err)}\n\n请检查端口 ${currentConfig.port} 是否被占用，或打开日志目录查看详情：\n${dirs.logsDir}`
      );
      shell.openPath(dirs.logsDir);
      app.quit();
    }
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
