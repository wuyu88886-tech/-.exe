import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type { Request, Response } from 'express';
import type {
  InstallerCatalogResponse,
  InstallerEdition,
  InstallerPackageInfo,
} from '../src/types.ts';
import { buildWindowsSfxExe } from './windowsPeSfxBuilder.ts';

// Precomputed IEEE 802.3 CRC-32 lookup table (fallback if zlib.crc32 is unavailable on older Node)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  const nativeCrc = (zlib as unknown as { crc32?: (data: Buffer) => number }).crc32;
  if (typeof nativeCrc === 'function') {
    return nativeCrc(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface RawZipEntryInput {
  name: string;
  data: Buffer;
  executable?: boolean;
}

/**
 * Pure, deterministic, zero-dependency PKZIP 2.0 archive builder using Node built-in `zlib.deflateRawSync`.
 * Compatible with WinRAR, Windows 10/11 Explorer, 7-Zip, .NET ZipFile, macOS Archive Utility, and Python zipfile.
 * Uses General Purpose Bit 11 (0x0800 EFS UTF-8) so Chinese filenames never garble on Windows.
 */
function buildPkZipBuffer(entries: RawZipEntryInput[], compressionLevel = 6): Buffer {
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const year = Math.max(1980, now.getFullYear());
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const item of entries) {
    const cleanName = item.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = Buffer.from(cleanName, 'utf8');
    const rawData = item.data;
    const uncompressedSize = rawData.length;
    const crc = computeCrc32(rawData);

    let compressedData = rawData;
    let method = 0; // 0 = STORE, 8 = DEFLATE
    if (uncompressedSize > 32) {
      const deflated = zlib.deflateRawSync(rawData, { level: compressionLevel });
      if (deflated.length < uncompressedSize) {
        compressedData = deflated;
        method = 8;
      }
    }
    const compressedSize = compressedData.length;
    const flags = 0x0800; // UTF-8 filename encoding (EFS)

    // Local File Header (30 + nameBytes.length)
    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedSize, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length
    nameBytes.copy(localHeader, 30);

    localParts.push(localHeader, compressedData);

    // Central Directory File Header (46 + nameBytes.length)
    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
    centralHeader.writeUInt16LE(item.executable ? 0x0314 : 0x0014, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed (2.0)
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedSize, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE(item.executable ? ((0o100755 << 16) >>> 0) : 0x20, 38); // External attrs
    centralHeader.writeUInt32LE(localOffset >>> 0, 42); // Relative offset of local header
    nameBytes.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    localOffset += localHeader.length + compressedSize;
  }

  const centralDirBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Central dir start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length >>> 0, 12);
  eocd.writeUInt32LE(localOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}

function collectDirectoryFilesRecursive(
  absDir: string,
  zipPrefix: string,
  out: RawZipEntryInput[],
  ignoreRelPrefixes: string[] = []
): void {
  if (!fs.existsSync(absDir)) return;

  const walk = (currentAbs: string, relFromRoot: string) => {
    const dirEntries = fs.readdirSync(currentAbs, { withFileTypes: true });
    for (const entry of dirEntries) {
      const nextRel = relFromRoot ? `${relFromRoot}/${entry.name}` : entry.name;
      if (ignoreRelPrefixes.some((ig) => nextRel === ig || nextRel.startsWith(`${ig}/`))) {
        continue;
      }
      const fullPath = path.join(currentAbs, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, nextRel);
      } else if (entry.isFile()) {
        out.push({
          name: `${zipPrefix}/${nextRel}`,
          data: fs.readFileSync(fullPath),
        });
      }
    }
  };

  walk(absDir, '');
}

export function getEditionPackageInfo(
  rootDir: string,
  version: string,
  edition: InstallerEdition
): InstallerPackageInfo {
  const safeVer = (version || '61011.5.0').trim();
  const distReady = fs.existsSync(path.join(rootDir, 'dist', 'index.html'));
  const platforms = ['Windows 10 / 11 (x64 原生 .exe 自解压安装程序 + 免安装双模式)'];

  if (edition === 'collector') {
    return {
      edition: 'collector',
      format: 'exe',
      packageName: '金狮采集器 · 独立采集核验安装程序 (.exe)',
      subtitle:
        '金狮集团 · 优选传媒 独立挂机采集与公会后台核验端（双击 .exe 自动释放桌面快捷方式并启动 · 免登录密码 · 默认端口 3010 · 同机双开自动推送合格主播）',
      version: safeVer,
      defaultPort: 3010,
      filename: `GoldenLion_Collector_Setup_v${safeVer}.exe`,
      chineseFilename: `金狮采集器_独立采集核验版安装程序_v${safeVer}.exe`,
      downloadUrl: `/api/installer/download?edition=collector&format=exe`,
      precompiledFrontendReady: distReady,
      supportedPlatforms: platforms,
      includedModules: [
        '原生 Windows x64 PE32+ 自解压安装引导器 (自动创建桌面快捷方式并拉起服务)',
        '内置双实例谷歌/Chromium 浏览器内核 (TikTok 直播广场采集 + Live Backstage 公会后台)',
        '公会账号 Cookie 复用 + X-Bogus 签名 + 30 人批量防风控核验队列',
        '常规邀约 / 进阶邀约筛选 + CSV 报表导出 + 自动推送本机金狮总客户端公共池',
        '预编译前端资源 + 纯轻量本地存储 (无需 C++ 编译环境，双击开箱即用)',
      ],
    };
  }

  return {
    edition: 'master',
    format: 'exe',
    packageName: '金狮总客户端 · 主播分配总管理后台安装程序 (.exe)',
    subtitle:
      '金狮集团 · 优选传媒 管理员总控台 + 员工手机移动端服务（双击 .exe 自动释放桌面快捷方式并启动 · 含 SQLite 四表数据库 · 双层权限 · 默认端口 3000）',
    version: safeVer,
    defaultPort: 3000,
    filename: `GoldenLion_MasterClient_Setup_v${safeVer}.exe`,
    chineseFilename: `金狮总客户端_主播分配总管理后台安装程序_v${safeVer}.exe`,
    downloadUrl: `/api/installer/download?edition=master&format=exe`,
    precompiledFrontendReady: distReady,
    supportedPlatforms: platforms,
    includedModules: [
      '原生 Windows x64 PE32+ 自解压安装引导器 (自动创建桌面快捷方式并打印局域网员工端地址)',
      'SQLite 核心四表数据库 (直连 Node 22.5+ 内置 node:sqlite，零 C++ 编译报错)',
      '总公共主播池 + 手动勾选分配 + 自动轮询均分 + 员工名下主播收回重分配',
      '员工账号管理 (新增 / 禁用即时下线 / 重置密码) + 员工邀约业绩看板',
      '内置员工手机网页端服务 (/staff 手机浏览器独立登录跟进) + 全套内置采集核验模块',
    ],
  };
}

export function getInstallerCatalog(
  rootDir: string,
  version: string
): InstallerCatalogResponse {
  const safeVer = (version || '61011.5.0').trim();
  const distReady = fs.existsSync(path.join(rootDir, 'dist', 'index.html'));
  return {
    version: safeVer,
    precompiledFrontendReady: distReady,
    packages: {
      collector: getEditionPackageInfo(rootDir, safeVer, 'collector'),
      master: getEditionPackageInfo(rootDir, safeVer, 'master'),
    },
  };
}

function buildWindowsBatScript(version: string, edition: InstallerEdition): string {
  const isCollector = edition === 'collector';
  const port = isCollector ? 3010 : 3000;
  const appTitle = isCollector
    ? `金狮采集器 - 独立采集核验端 v${version}`
    : `金狮总控台 - 主播分配总管理后台 v${version}`;

  const psOpenBrowser = `Start-Sleep -Seconds 3; $u='http://127.0.0.1:${port}'; $pf86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)'); $pf=$env:ProgramFiles; $lad=$env:LOCALAPPDATA; $cands=@(); if($pf){$cands+=(Join-Path $pf 'Google\\Chrome\\Application\\chrome.exe'); $cands+=(Join-Path $pf 'Microsoft\\Edge\\Application\\msedge.exe')}; if($pf86){$cands+=(Join-Path $pf86 'Google\\Chrome\\Application\\chrome.exe'); $cands+=(Join-Path $pf86 'Microsoft\\Edge\\Application\\msedge.exe')}; if($lad){$cands+=(Join-Path $lad 'Google\\Chrome\\Application\\chrome.exe'); $cands+=(Join-Path $lad 'Microsoft\\Edge\\Application\\msedge.exe')}; foreach($b in $cands){ if($b -and (Test-Path $b)){ Start-Process -FilePath $b -ArgumentList ('--app='+$u); exit 0 } }; Start-Process $u`;
  const psOpenBase64 = Buffer.from(psOpenBrowser, 'utf16le').toString('base64');

  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    'chcp 65001 >nul',
    `title ${appTitle}`,
    'cd /d "%~dp0"',
    'echo ====================================================================',
    `echo   ${appTitle}`,
    'echo ====================================================================',
    'echo.',
    'where node >nul 2>nul',
    'if errorlevel 1 goto NO_NODE',
    'where npm >nul 2>nul',
    'if errorlevel 1 goto NO_NODE',
    '',
    'set "NODE_VER_CHECK="',
    'for /f "delims=" %%i in (\'node -p "(() => { const [maj, min] = process.versions.node.split(\'.\').map(Number); return (maj > 22 || (maj === 22 && min >= 5)) ? \'OK\' : process.versions.node; })()" 2^>nul\') do set "NODE_VER_CHECK=%%i"',
    'if not "%NODE_VER_CHECK%"=="OK" goto LOW_NODE',
    '',
    'set "NEED_INSTALL=0"',
    'if not exist "node_modules\\express\\package.json" set "NEED_INSTALL=1"',
    'if not exist "node_modules\\tsx\\dist\\cli.mjs" set "NEED_INSTALL=1"',
    'if not exist "node_modules\\ws\\package.json" set "NEED_INSTALL=1"',
    'if not exist "node_modules\\playwright-core\\package.json" set "NEED_INSTALL=1"',
    'if not exist "node_modules\\dotenv\\package.json" set "NEED_INSTALL=1"',
    'if "%NEED_INSTALL%"=="0" goto CHECK_BROWSER',
    '',
    'echo [1/4] 首次运行正在高速安装精简生产组件（免 C++ 编译，约 15-40 秒，仅首次需要）...',
    'set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1',
    'call npm install --omit=dev --omit=optional --registry=https://registry.npmmirror.com --no-audit --no-fund',
    'if exist "node_modules\\express\\package.json" if exist "node_modules\\tsx\\dist\\cli.mjs" goto CHECK_BROWSER',
    'echo [提示] 镜像源重试中，正在切换 npm 官方源安装...',
    'call npm install --omit=dev --omit=optional --registry=https://registry.npmjs.org --no-audit --no-fund',
    'if not exist "node_modules\\express\\package.json" goto INSTALL_FAIL',
    'if not exist "node_modules\\tsx\\dist\\cli.mjs" goto INSTALL_FAIL',
    '',
    ':CHECK_BROWSER',
    'set "HAS_BROWSER=0"',
    'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "HAS_BROWSER=1"',
    'if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "HAS_BROWSER=1"',
    'if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" set "HAS_BROWSER=1"',
    'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "HAS_BROWSER=1"',
    'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "HAS_BROWSER=1"',
    'if exist "%LocalAppData%\\Microsoft\\Edge\\Application\\msedge.exe" set "HAS_BROWSER=1"',
    'if exist "%LocalAppData%\\ms-playwright" set "HAS_BROWSER=1"',
    'if "%HAS_BROWSER%"=="1" goto CHECK_DIST',
    'echo [2/4] 未检测到本机 Chrome/Edge，正在自动补充 Chromium 稳定内核（仅首次需要）...',
    'if exist "node_modules\\playwright-core\\cli.js" node ".\\node_modules\\playwright-core\\cli.js" install chromium',
    '',
    ':CHECK_DIST',
    'if exist "dist\\index.html" goto START_APP',
    'echo [错误] 缺少预编译前端资源 dist\\index.html，请重新下载完整独立安装包。',
    'pause',
    'exit /b 1',
    '',
    ':START_APP',
    `echo [3/4] 正在启动本地服务 (端口: ${port} · Node 22 原生 SQLite 免编译引擎)...`,
    ...(isCollector
      ? [
          'echo [联动提示] 同机同时开启总客户端(端口3000)时，核验合格主播将自动同步至公共主播池！',
        ]
      : [
          'echo [默认总管理员账号] yxcm    [固定初始密码] yxcm88888',
          'echo [员工手机端入口] 启动成功后下方将打印局域网 /staff 手机端登录网址。',
        ]),
    'echo [说明] 3秒后将自动弹出客户端窗口；运行期间请最小化保留本后台窗口。',
    'echo.',
    `start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${psOpenBase64}`,
    'set "NODE_ENV=production"',
    `set "APP_EDITION=${edition}"`,
    `set "PORT=${port}"`,
    ...(isCollector ? ['set "MASTER_SYNC_URL=http://127.0.0.1:3000"'] : []),
    'node --no-warnings ".\\node_modules\\tsx\\dist\\cli.mjs" server.ts',
    'echo.',
    'echo [提示] 服务已停止，如需重新运行请再次双击本启动器。',
    'pause',
    'exit /b 0',
    '',
    ':NO_NODE',
    'echo [环境提示] 检测到当前电脑尚未安装 Node.js 运行环境（需 Node.js 22.5+ LTS 版本）。',
    'echo 正在自动为您打开 Node.js 中文官方下载页，下载安装（一路下一步）后重新双击即可！',
    'start "" https://nodejs.org/zh-cn/download',
    'pause',
    'exit /b 1',
    '',
    ':LOW_NODE',
    'if "%NODE_VER_CHECK%"=="" set "NODE_VER_CHECK=未知旧版本"',
    'echo [版本不兼容] 检测到当前电脑 Node.js 版本为 v%NODE_VER_CHECK%，低于最低要求 v22.5.0。',
    'echo 本客户端使用 Node.js 22 内置 SQLite 数据库以实现免 C++ 编译运行，请升级至 Node.js 22 LTS！',
    'echo 正在为您打开 Node.js 中文官方下载页，覆盖安装（一路下一步）后重新双击本启动器即可。',
    'start "" https://nodejs.org/zh-cn/download',
    'pause',
    'exit /b 1',
    '',
    ':INSTALL_FAIL',
    'echo [异常] 精简运行组件下载失败，请检查网络连接或代理设置后重新双击运行。',
    'pause',
    'exit /b 1',
  ];
  return lines.join('\r\n') + '\r\n';
}

function buildMacLinuxCommandScript(version: string, edition: InstallerEdition): string {
  const isCollector = edition === 'collector';
  const port = isCollector ? 3010 : 3000;
  const appTitle = isCollector
    ? `金狮采集器(纯净采集核验端) v${version}`
    : `金狮总控台(主播分配总管理后台 + 员工手机端服务) v${version}`;

  const lines = [
    '#!/usr/bin/env bash',
    'set -e',
    'cd "$(dirname "$0")"',
    'echo "===================================================================="',
    `echo "  ${appTitle}"`,
    'echo "===================================================================="',
    '',
    'if ! command -v node >/dev/null 2>&1 || ! node -e "const [a,b]=process.versions.node.split(\'.\').map(Number);process.exit((a>22||(a===22&&b>=5))?0:1)" 2>/dev/null; then',
    '  echo "[提示] 未检测到 Node.js 22.5+ 运行环境，请前往 https://nodejs.org/zh-cn/download 安装 Node.js 22 LTS 版本。"',
    '  read -p "按回车键退出..."',
    '  exit 1',
    'fi',
    '',
    'if [ ! -f "node_modules/express/package.json" ] || [ ! -f "node_modules/tsx/dist/cli.mjs" ]; then',
    '  echo "[1/3] 首次运行正在安装精简生产依赖（免 C++ 编译）..."',
    '  export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1',
    '  npm install --omit=dev --omit=optional --registry=https://registry.npmmirror.com --no-audit --no-fund || npm install --omit=dev --omit=optional --no-audit --no-fund',
    'fi',
    '',
    'if [ ! -d "/Applications/Google Chrome.app" ] && ! command -v google-chrome >/dev/null 2>&1 && ! command -v chromium >/dev/null 2>&1 && [ ! -d "$HOME/.cache/ms-playwright" ]; then',
    '  echo "[2/3] 未检测到本机 Chrome，正在补充安装 Chromium 内核..."',
    '  node ./node_modules/playwright-core/cli.js install chromium || true',
    'fi',
    '',
    'if [ ! -f "dist/index.html" ]; then',
    '  echo "[错误] 缺少预编译前端资源 dist/index.html，请重新下载完整安装包。"',
    '  exit 1',
    'fi',
    '',
    `echo "[3/3] 正在启动服务: http://127.0.0.1:${port}"`,
    `(sleep 2 && (open -a "Google Chrome" --args --app="http://127.0.0.1:${port}" 2>/dev/null || open "http://127.0.0.1:${port}" 2>/dev/null || xdg-open "http://127.0.0.1:${port}" 2>/dev/null || true)) &`,
    isCollector
      ? `NODE_ENV=production APP_EDITION=collector PORT=${port} MASTER_SYNC_URL=http://127.0.0.1:3000 node --no-warnings ./node_modules/tsx/dist/cli.mjs server.ts`
      : `NODE_ENV=production APP_EDITION=master PORT=${port} node --no-warnings ./node_modules/tsx/dist/cli.mjs server.ts`,
  ];
  return lines.join('\n') + '\n';
}

function buildReadmeText(version: string, edition: InstallerEdition): string {
  if (edition === 'collector') {
    return [
      `金狮采集器（独立采集核验版）v${version} - Windows 10/11 安装与使用说明`,
      '====================================================================',
      '',
      '【版本定位】',
      '本软件为「纯净采集与公会核验端」（默认运行端口 3010，免管理员密码直接进入采集工作台）：',
      '- 专用于挂机采集 TikTok 直播广场主播、调用公会后台 Cookie + X-Bogus 独立限速核验、导出 CSV 报表。',
      '- 已预编译前端界面并精简为纯 JS 运行时依赖，无需任何 C++ 编译环境，开箱即用。',
      '- 网络通道：已关闭内置代理与自动IP切换，统一读取电脑本机外部系统代理运行（切换节点请在代理软件内手动操作）。',
      '- 若同一台电脑同时启动了「金狮总控台（端口 3000）」，本采集器核验通过 (invitable) 的合格主播会自动实时推送至总控台公共主播池！',
      '',
      '一、环境要求',
      '1. 系统：Windows 10 / 11 (64位)',
      '2. 浏览器：已安装 Microsoft Edge 或 Google Chrome（自动检测调用本机内核，免下载几百MB浏览器包）',
      '3. 运行时：Node.js 22.5+ LTS（https://nodejs.org/zh-cn/download ，启动器会自动校验版本）',
      '',
      '二、两种安装启动方式（任选其一）',
      '- 方式 A（.exe 自解压安装）：直接双击 `.exe` 安装程序（若 Windows 弹出保护提示，点击「更多信息 -> 仍要运行」），自动解压、生成桌面快捷方式并启动。',
      '- 方式 B（绿色免安装启动）：右键解压 `.zip` 压缩包到任意文件夹，双击文件夹内的 `一键安装并启动_采集器独立版_Windows.bat` 即可直接启动！',
      '',
      '三、本地数据目录',
      '- 登录会话与 Cookie：data/sessions/',
      '- 导出 CSV 报表：data/exports/',
      '',
    ].join('\r\n');
  }

  return [
    `金狮总控台（主播分配总管理后台 + 员工手机端服务）v${version} - Windows 10/11 安装与使用说明`,
    '====================================================================',
    '',
    '【版本定位】',
    '本软件为管理员使用的「总客户端管理后台」（默认运行端口 3000）：',
    '- 内置 SQLite 四表数据库（data/dispatch-system.sqlite）：直连 Node.js 22.5+ 原生内置 node:sqlite 引擎，100% 无需安装 C++ 编译工具或 Python！',
    '- 支持员工账号新增/禁用/重置密码、公共主播池、手动分配、自动轮询均分、员工名下主播收回重分配、员工业绩看板。',
    '- 内置员工手机网页端服务（/staff）：同一局域网或内网穿透下，员工用手机浏览器访问 http://<电脑IP>:3000/staff 即可独立登录跟进自己名下的主播。',
    '- 同时完整保留内置双浏览器采集、公会后台核验与 CSV 导出全模块。',
    '',
    '一、默认总管理员登录账号',
    '- 管理员账号：yxcm',
    '- 登录密码：yxcm88888（登录后可在「主播分配管理 -> 改密」修改）',
    '',
    '二、两种安装启动方式（任选其一）',
    '1. 先确保电脑已安装 Node.js 22.5+ LTS（https://nodejs.org/zh-cn/download ，启动器会自动校验版本）以及 Edge 或 Chrome 浏览器。',
    '2. 方式 A（.exe 自解压安装）：双击 `.exe` 安装程序（若弹出保护提示，点击「更多信息 -> 仍要运行」），自动解压、生成桌面快捷方式并启动后台。',
    '3. 方式 B（绿色免安装启动）：右键解压 `.zip` 压缩包后，双击 `一键安装并启动_总客户端管理后台_Windows.bat` 直接启动。',
    '',
  ].join('\r\n');
}

function buildStandalonePackageJson(version: string, edition: InstallerEdition): string {
  // Strictly lean server-runtime-only dependencies (frontend dist/ is precompiled, DB uses Node 22.5+ built-in node:sqlite)
  // Zero native C++ addons (no better-sqlite3 / node-gyp) and zero frontend devDependencies.
  const dependencies: Record<string, string> = {
    dotenv: '^17.2.3',
    express: '^4.21.2',
    'playwright-core': '^1.64.1',
    tsx: '^4.21.0',
    ws: '^8.22.1',
  };

  const standalonePkg = {
    name:
      edition === 'collector'
        ? 'xunjie-tiktok-collector-standalone'
        : 'xunjie-tiktok-master-admin-client',
    private: true,
    version: version || '61011.5.0',
    description:
      edition === 'collector'
        ? '金狮采集器 - 独立采集与公会核验端 (Windows 10/11 免编译生产版)'
        : '金狮总控台 - 主播分配总管理系统与员工手机端后台 (Windows 10/11 免编译生产版)',
    type: 'module',
    engines: {
      node: '>=22.5.0',
    },
    scripts: {
      start: 'node --no-warnings ./node_modules/tsx/dist/cli.mjs server.ts',
    },
    dependencies,
  };
  return JSON.stringify(standalonePkg, null, 2) + '\n';
}

function getEditionPackagingLayout(version: string, edition: InstallerEdition) {
  const safeVer = (version || '61011.5.0').trim();
  const folderPrefix =
    edition === 'collector'
      ? `GoldenLionCollector_Standalone_v${safeVer}`
      : `GoldenLionMasterClient_Admin_v${safeVer}`;
  const batName =
    edition === 'collector'
      ? '一键安装并启动_采集器独立版_Windows.bat'
      : '一键安装并启动_总客户端管理后台_Windows.bat';
  const cmdName =
    edition === 'collector'
      ? '一键安装并启动_采集器独立版_Mac_Linux.command'
      : '一键安装并启动_总客户端管理后台_Mac_Linux.command';
  const appTitle =
    edition === 'collector'
      ? `金狮采集器独立版 v${safeVer}`
      : `金狮总控台管理后台 v${safeVer}`;
  const shortcutName =
    edition === 'collector' ? '金狮采集器 (独立采集端)' : '金狮总控台 (管理后台)';

  return { safeVer, folderPrefix, batName, cmdName, appTitle, shortcutName };
}

function collectEditionZipEntries(
  rootDir: string,
  safeVer: string,
  edition: InstallerEdition,
  targetPrefix: string
): RawZipEntryInput[] {
  const { batName, cmdName } = getEditionPackagingLayout(safeVer, edition);
  const entries: RawZipEntryInput[] = [];

  // 1. Edition-specific Launcher scripts & README
  entries.push({
    name: `${targetPrefix}/${batName}`,
    data: Buffer.from(buildWindowsBatScript(safeVer, edition), 'utf8'),
  });
  entries.push({
    name: `${targetPrefix}/${cmdName}`,
    data: Buffer.from(buildMacLinuxCommandScript(safeVer, edition), 'utf8'),
    executable: true,
  });
  entries.push({
    name: `${targetPrefix}/安装与使用说明_README.txt`,
    data: Buffer.from(buildReadmeText(safeVer, edition), 'utf8'),
  });

  // 2. Edition-specific public-npm-compatible package.json & root config files
  entries.push({
    name: `${targetPrefix}/package.json`,
    data: Buffer.from(buildStandalonePackageJson(safeVer, edition), 'utf8'),
  });

  const rootFiles = [
    'server.ts',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
    '.env.example',
    'electron-builder.yml',
  ];
  for (const file of rootFiles) {
    const full = path.join(rootDir, file);
    if (fs.existsSync(full)) {
      entries.push({
        name: `${targetPrefix}/${file}`,
        data: fs.readFileSync(full),
      });
    }
  }

  // 3. Server & Frontend source directories
  const serverDir = path.join(rootDir, 'server');
  if (fs.existsSync(serverDir)) {
    const serverEntries = fs.readdirSync(serverDir, { withFileTypes: true });
    for (const entry of serverEntries) {
      if (!entry.isFile()) continue;
      if (
        edition === 'collector' &&
        (entry.name === 'dispatchDb.ts' ||
          entry.name === 'dispatchRoutes.ts' ||
          entry.name === 'saasDb.ts' ||
          entry.name === 'saasRoutes.ts')
      ) {
        continue;
      }
      entries.push({
        name: `${targetPrefix}/server/${entry.name}`,
        data: fs.readFileSync(path.join(serverDir, entry.name)),
      });
    }
  }

  const srcDir = path.join(rootDir, 'src');
  collectDirectoryFilesRecursive(srcDir, `${targetPrefix}/src`, entries);

  // 3b. SQL schema, Electron desktop shell, build scripts, and Chinese docs
  collectDirectoryFilesRecursive(path.join(rootDir, 'sql'), `${targetPrefix}/sql`, entries);
  collectDirectoryFilesRecursive(
    path.join(rootDir, 'electron'),
    `${targetPrefix}/electron`,
    entries
  );
  collectDirectoryFilesRecursive(
    path.join(rootDir, 'scripts'),
    `${targetPrefix}/scripts`,
    entries
  );
  collectDirectoryFilesRecursive(path.join(rootDir, 'docs'), `${targetPrefix}/docs`, entries);
  collectDirectoryFilesRecursive(
    path.join(rootDir, '.github'),
    `${targetPrefix}/.github`,
    entries
  );

  // 4. Public PWA icon assets (excluding user chat uploads under public/assets/)
  const publicDir = path.join(rootDir, 'public');
  if (fs.existsSync(publicDir)) {
    const pubEntries = fs.readdirSync(publicDir, { withFileTypes: true });
    for (const entry of pubEntries) {
      if (entry.isFile()) {
        entries.push({
          name: `${targetPrefix}/public/${entry.name}`,
          data: fs.readFileSync(path.join(publicDir, entry.name)),
        });
      }
    }
  }

  // 5. Pre-built dist/ frontend bundle (excluding user chat uploads and any downloads dir)
  const distDir = path.join(rootDir, 'dist');
  collectDirectoryFilesRecursive(distDir, `${targetPrefix}/dist`, entries, ['assets/aistudio', 'downloads']);

  // 6. Exported Tampermonkey script snapshot (if built)
  const bridgeUserJs = path.join(rootDir, 'dist-server', 'goldenlion-bridge.user.js');
  if (fs.existsSync(bridgeUserJs)) {
    entries.push({
      name: `${targetPrefix}/goldenlion-bridge.user.js`,
      data: fs.readFileSync(bridgeUserJs),
    });
  }

  return entries;
}

interface CachedEditionArtifacts {
  stamp: string;
  collectorZip: Buffer;
  masterZip: Buffer;
  collectorExe: Buffer;
  collectorSha256: string;
  masterExe: Buffer;
  masterSha256: string;
  bundleZip: Buffer;
}

let cachedArtifacts: CachedEditionArtifacts | null = null;

function getInstallerSourceStampFiles(rootDir: string): string[] {
  const files: string[] = [
    path.join(rootDir, 'dist', 'index.html'),
    path.join(rootDir, 'server.ts'),
    path.join(rootDir, 'index.html'),
    path.join(rootDir, 'src', 'types.ts'),
    path.join(rootDir, 'electron-builder.yml'),
    path.join(rootDir, 'electron', 'main.cjs'),
    path.join(rootDir, 'electron', 'licenseGuard.cjs'),
    path.join(rootDir, 'electron', 'browserLocator.cjs'),
    path.join(rootDir, 'docs', 'WINDOWS_INSTALLER_GUIDE.md'),
    path.join(rootDir, 'sql', 'saas_licensing_schema.sql'),
  ];
  const serverDir = path.join(rootDir, 'server');
  try {
    if (fs.existsSync(serverDir)) {
      for (const entry of fs.readdirSync(serverDir, { withFileTypes: true })) {
        if (entry.isFile()) {
          files.push(path.join(serverDir, entry.name));
        }
      }
    }
  } catch {
    // ignore scan errors
  }
  return files;
}

export function getOrBuildAllArtifacts(rootDir: string, version: string): CachedEditionArtifacts {
  const safeVer = (version || '61011.5.0').trim();
  const stampFiles = getInstallerSourceStampFiles(rootDir);
  const mtimes = stampFiles.map((fp) => {
    try {
      return fs.existsSync(fp) ? Math.round(fs.statSync(fp).mtimeMs) : 0;
    } catch {
      return 0;
    }
  });
  const stamp = `${safeVer}:${mtimes.join(':')}`;
  if (cachedArtifacts && cachedArtifacts.stamp === stamp) {
    return cachedArtifacts;
  }

  const collectorMeta = getEditionPackageInfo(rootDir, safeVer, 'collector');
  const masterMeta = getEditionPackageInfo(rootDir, safeVer, 'master');
  const collectorLayout = getEditionPackagingLayout(safeVer, 'collector');
  const masterLayout = getEditionPackagingLayout(safeVer, 'master');

  const collectorZip = buildPkZipBuffer(
    collectEditionZipEntries(rootDir, safeVer, 'collector', collectorLayout.folderPrefix),
    6
  );
  const masterZip = buildPkZipBuffer(
    collectEditionZipEntries(rootDir, safeVer, 'master', masterLayout.folderPrefix),
    6
  );

  const collectorSfx = buildWindowsSfxExe(collectorZip, {
    folderPrefix: collectorLayout.folderPrefix,
    batName: collectorLayout.batName,
    appTitle: collectorLayout.appTitle,
    shortcutName: collectorLayout.shortcutName,
  });

  const masterSfx = buildWindowsSfxExe(masterZip, {
    folderPrefix: masterLayout.folderPrefix,
    batName: masterLayout.batName,
    appTitle: masterLayout.appTitle,
    shortcutName: masterLayout.shortcutName,
  });

  const prefix = `金狮全套安装包_双端合集_v${safeVer}`;
  const bundleEntries: RawZipEntryInput[] = [
    {
      name: `${prefix}/01_${collectorMeta.chineseFilename}`,
      data: collectorSfx.exeBuffer,
    },
    {
      name: `${prefix}/02_${masterMeta.chineseFilename}`,
      data: masterSfx.exeBuffer,
    },
    {
      name: `${prefix}/双击直接启动_01_采集器独立版.bat`,
      data: Buffer.from(
        [
          '@echo off',
          'chcp 65001 >nul',
          `cd /d "%~dp0${collectorLayout.folderPrefix}"`,
          `call "${collectorLayout.batName}"`,
        ].join('\r\n') + '\r\n',
        'utf8'
      ),
    },
    {
      name: `${prefix}/双击直接启动_02_总客户端管理后台.bat`,
      data: Buffer.from(
        [
          '@echo off',
          'chcp 65001 >nul',
          `cd /d "%~dp0${masterLayout.folderPrefix}"`,
          `call "${masterLayout.batName}"`,
        ].join('\r\n') + '\r\n',
        'utf8'
      ),
    },
    {
      name: `${prefix}/00_必看_双端安装与启动说明.txt`,
      data: Buffer.from(
        [
          `金狮全套双端合集包 v${safeVer} - 安装与启动说明（必看）`,
          '==============================================================',
          '',
          '一、前置要求（仅首次需要）',
          '1. 电脑系统：Windows 10 / 11 (64位)',
          '2. 已安装 Node.js 22 LTS 或以上版本（官网下载：https://nodejs.org/zh-cn/download ，一路点击 Next 安装即可）',
          '3. 已安装 Microsoft Edge 或 Google Chrome 浏览器',
          '',
          '二、最稳妥启动步骤（推荐！）',
          '1. 请先右键本压缩包 -> 选择「解压到当前文件夹」（不要在 WinRAR 窗口内未解压就直接双击 .bat）。',
          '2. 打开解压后的文件夹，任选以下方式启动：',
          '   - 双击 `双击直接启动_01_采集器独立版.bat`（或 `01_...exe`） -> 启动纯净采集核验端（端口 3010，免登录密码）',
          '   - 双击 `双击直接启动_02_总客户端管理后台.bat`（或 `02_...exe`） -> 启动总客户端管理后台 + 员工手机端服务（端口 3000）',
          '',
          '三、总客户端默认管理员账号',
          '- 管理员账号：yxcm',
          '- 登录密码：yxcm88888',
          '- 员工手机端登录地址：总客户端启动后黑窗口会自动显示 `http://您的局域网IP:3000/staff`',
          '',
          '四、同机双开自动联动',
          '- 采集器独立版(端口3010)与总客户端(端口3000)可在同一台电脑同时运行，采集器核验合格(invitable)主播将自动实时推送进入总客户端公共主播池！',
          '',
        ].join('\r\n'),
        'utf8'
      ),
    },
    ...collectEditionZipEntries(
      rootDir,
      safeVer,
      'collector',
      `${prefix}/${collectorLayout.folderPrefix}`
    ),
    ...collectEditionZipEntries(
      rootDir,
      safeVer,
      'master',
      `${prefix}/${masterLayout.folderPrefix}`
    ),
  ];

  cachedArtifacts = {
    stamp,
    collectorZip,
    masterZip,
    collectorExe: collectorSfx.exeBuffer,
    collectorSha256: collectorSfx.sha256,
    masterExe: masterSfx.exeBuffer,
    masterSha256: masterSfx.sha256,
    bundleZip: buildPkZipBuffer(bundleEntries, 6),
  };
  return cachedArtifacts;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function streamInstallerPackage(
  rootDir: string,
  version: string,
  edition: InstallerEdition,
  req: Request,
  res: Response,
  formatOverride?: 'exe' | 'zip'
): Promise<void> {
  try {
    const meta = getEditionPackageInfo(rootDir, version, edition);
    const rawFormat = String(formatOverride || req.query.format || 'exe')
      .trim()
      .toLowerCase();
    const isZipFallback = rawFormat === 'zip';
    const smoothProgress = String(req.query.stream || '') === 'smooth';

    const artifacts = getOrBuildAllArtifacts(rootDir, meta.version);

    let payloadBuffer: Buffer;
    let sha256Hex = '';
    let asciiName = meta.filename;
    let utf8Name = meta.chineseFilename;
    let contentType = 'application/vnd.microsoft.portable-executable';

    if (isZipFallback) {
      payloadBuffer = edition === 'collector' ? artifacts.collectorZip : artifacts.masterZip;
      asciiName = meta.filename.replace(/\.exe$/i, '.zip');
      utf8Name = meta.chineseFilename.replace(/\.exe$/i, '.zip');
      contentType = 'application/zip';
    } else {
      payloadBuffer = edition === 'collector' ? artifacts.collectorExe : artifacts.masterExe;
      sha256Hex = edition === 'collector' ? artifacts.collectorSha256 : artifacts.masterSha256;
    }

    let aborted = false;
    req.on('close', () => {
      aborted = true;
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(payloadBuffer.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
    );
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Installer-Edition', edition);
    res.setHeader('X-Installer-Version', meta.version);
    if (sha256Hex) {
      res.setHeader('X-Installer-Sha256', sha256Hex);
    }

    if (!smoothProgress) {
      res.end(payloadBuffer);
      return;
    }

    // Stream in 16 paced chunks (~40ms cadence) so browser ReadableStream renders smooth real-time progress & supports instant cancellation
    const totalLen = payloadBuffer.length;
    const sliceCount = 16;
    const chunkSize = Math.max(4096, Math.ceil(totalLen / sliceCount));

    for (let offset = 0; offset < totalLen; offset += chunkSize) {
      if (aborted || res.writableEnded || res.destroyed) {
        return;
      }
      const end = Math.min(totalLen, offset + chunkSize);
      res.write(payloadBuffer.subarray(offset, end));
      if (end < totalLen) {
        await sleepMs(42);
      }
    }

    if (!aborted && !res.writableEnded) {
      res.end();
    }
  } catch (err) {
    console.error('[InstallerBuilder] Package build error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: '构建 Windows 安装程序失败' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function streamInstallerZip(
  rootDir: string,
  version: string,
  edition: InstallerEdition,
  res: Response
): Promise<void> {
  const fakeReq = { query: { format: 'exe' }, on: () => {} } as unknown as Request;
  await streamInstallerPackage(rootDir, version, edition, fakeReq, res, 'exe');
}

export async function streamAllInOneBundleZip(
  rootDir: string,
  version: string,
  res: Response
): Promise<void> {
  try {
    const safeVer = (version || '61011.5.0').trim();
    const bundleBuf = getOrBuildAllArtifacts(rootDir, safeVer).bundleZip;

    const asciiBundle = `GoldenLion_All_In_One_Dual_Bundle_v${safeVer}.zip`;
    const utf8Bundle = `金狮全套安装包_采集器与总客户端双端合集_v${safeVer}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(bundleBuf.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiBundle}"; filename*=UTF-8''${encodeURIComponent(utf8Bundle)}`
    );
    res.setHeader('Cache-Control', 'no-cache');
    res.end(bundleBuf);
  } catch (err) {
    console.error('[InstallerBuilder] Bundle build error:', err);
    if (!res.headersSent) {
      res.status(500).send('合集安装包构建失败');
    }
  }
}

export function syncInstallersToDisk(rootDir: string, version: string): void {
  try {
    const safeVer = (version || '61011.5.0').trim();
    const downloadsDir = path.join(rootDir, 'data', 'installers');
    if (!fs.existsSync(downloadsDir)) {
      fs.mkdirSync(downloadsDir, { recursive: true });
    }

    const expectedNames = [
      `GoldenLion_MasterClient_Setup_v${safeVer}.exe`,
      `GoldenLion_Collector_Setup_v${safeVer}.exe`,
      `GoldenLion_MasterClient_v${safeVer}.zip`,
      `GoldenLion_Collector_v${safeVer}.zip`,
      `GoldenLion_All_In_One_Dual_Bundle_v${safeVer}.zip`,
      'master.zip',
      'collector.zip',
      'master.exe',
      'collector.exe',
      'all-in-one.zip',
    ];

    const stampFiles = getInstallerSourceStampFiles(rootDir);
    const latestSourceMtime = stampFiles.reduce((max, fp) => {
      try {
        return fs.existsSync(fp) ? Math.max(max, fs.statSync(fp).mtimeMs) : max;
      } catch {
        return max;
      }
    }, 0);

    const allFilesPresent = expectedNames.every((name) => {
      const p = path.join(downloadsDir, name);
      return fs.existsSync(p) && fs.statSync(p).size > 1024;
    });

    if (allFilesPresent) {
      const bundleMtime = fs.statSync(path.join(downloadsDir, 'all-in-one.zip')).mtimeMs;
      if (bundleMtime >= latestSourceMtime) {
        console.log(
          `[InstallerBuilder] Prebuilt installers in ${downloadsDir} are already up-to-date, skipping startup rebuild.`
        );
        return;
      }
    }

    const artifacts = getOrBuildAllArtifacts(rootDir, safeVer);

    const filesToSave: [string, Buffer][] = [
      [`GoldenLion_MasterClient_Setup_v${safeVer}.exe`, artifacts.masterExe],
      [`GoldenLion_Collector_Setup_v${safeVer}.exe`, artifacts.collectorExe],
      [`GoldenLion_MasterClient_v${safeVer}.zip`, artifacts.masterZip],
      [`GoldenLion_Collector_v${safeVer}.zip`, artifacts.collectorZip],
      [`GoldenLion_All_In_One_Dual_Bundle_v${safeVer}.zip`, artifacts.bundleZip],
      ['master.zip', artifacts.masterZip],
      ['collector.zip', artifacts.collectorZip],
      ['master.exe', artifacts.masterExe],
      ['collector.exe', artifacts.collectorExe],
      ['all-in-one.zip', artifacts.bundleZip],
    ];

    for (const [filename, buf] of filesToSave) {
      const targetPath = path.join(downloadsDir, filename);
      fs.writeFileSync(targetPath, buf);
    }
    console.log(`[InstallerBuilder] Prebuilt installer packages synchronized to ${downloadsDir}`);
  } catch (err) {
    console.error('[InstallerBuilder] Failed to sync installers to disk:', err);
  }
}

export const INSTALLER_JSON_CHUNK_SIZE = 512 * 1024;

export function getInstallerTargetPayload(
  rootDir: string,
  version: string,
  target: string
): {
  filename: string;
  buffer: Buffer;
  mimeType: string;
  sha256: string;
  chunkCount: number;
  chunkSize: number;
} {
  const safeVer = (version || '61011.5.0').trim();
  const artifacts = getOrBuildAllArtifacts(rootDir, safeVer);
  const collectorMeta = getEditionPackageInfo(rootDir, safeVer, 'collector');
  const masterMeta = getEditionPackageInfo(rootDir, safeVer, 'master');

  let buffer: Buffer;
  let filename: string;
  let mimeType = 'application/zip';
  let sha256 = '';

  switch (target) {
    case 'collector-exe':
      buffer = artifacts.collectorExe;
      filename = collectorMeta.chineseFilename;
      mimeType = 'application/vnd.microsoft.portable-executable';
      sha256 = artifacts.collectorSha256;
      break;
    case 'master-exe':
      buffer = artifacts.masterExe;
      filename = masterMeta.chineseFilename;
      mimeType = 'application/vnd.microsoft.portable-executable';
      sha256 = artifacts.masterSha256;
      break;
    case 'collector-zip':
      buffer = artifacts.collectorZip;
      filename = collectorMeta.chineseFilename.replace(/\.exe$/i, '.zip');
      break;
    case 'master-zip':
      buffer = artifacts.masterZip;
      filename = masterMeta.chineseFilename.replace(/\.exe$/i, '.zip');
      break;
    case 'bundle':
    default:
      buffer = artifacts.bundleZip;
      filename = `金狮集团_优选传媒_全套安装包_双端合集_v${safeVer}.zip`;
      break;
  }

  const chunkCount = Math.max(1, Math.ceil(buffer.length / INSTALLER_JSON_CHUNK_SIZE));
  return {
    filename,
    buffer,
    mimeType,
    sha256,
    chunkCount,
    chunkSize: INSTALLER_JSON_CHUNK_SIZE,
  };
}
