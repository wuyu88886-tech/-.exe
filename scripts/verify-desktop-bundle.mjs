import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawn } from 'child_process';

function assert(cond, msg) {
  if (!cond) {
    console.error(`[VERIFY FAIL] ${msg}`);
    process.exit(1);
  }
}

async function main() {
  console.log('[verify] 1/5 检查 package.json 与 package-lock.json 同步及原生模块...');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert(pkg.name === 'goldenlion-tiktok-collector', 'package.json name 不正确');
  assert(pkg.productName === '金狮TikTok采集系统', 'package.json productName 不正确');
  assert(pkg.version === '1.0.0', 'package.json version 不正确');
  assert(pkg.main === 'electron/main.cjs', 'package.json main 入口不正确');
  assert(
    !pkg.dependencies?.['better-sqlite3'] && !pkg.devDependencies?.['better-sqlite3'],
    'package.json 仍包含原生依赖 better-sqlite3'
  );
  assert(fs.existsSync('package-lock.json'), '缺少 package-lock.json');
  const lockText = fs.readFileSync('package-lock.json', 'utf8');
  assert(!lockText.includes('"better-sqlite3"'), 'package-lock.json 仍残留 better-sqlite3');
  const lock = JSON.parse(lockText);
  assert(
    lock.version === pkg.version,
    `package-lock.json version (${lock.version}) 与 package.json (${pkg.version}) 不一致`
  );

  console.log('[verify] 2/5 检查前端、后端、SQL、油猴脚本、图标与资源路径...');
  const requiredFiles = [
    'dist/index.html',
    'dist-server/server.mjs',
    'dist-server/sql/saas_licensing_schema.sql',
    'dist-server/goldenlion-bridge.user.js',
    'sql/saas_licensing_schema.sql',
    'docs/WINDOWS_INSTALLER_GUIDE.md',
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/browserLocator.cjs',
    'electron/licenseGuard.cjs',
    'electron-builder.yml',
  ];
  for (const rel of requiredFiles) {
    assert(fs.existsSync(rel) && fs.statSync(rel).size > 0, `缺少或为空的打包文件: ${rel}`);
  }
  assert(fs.existsSync('resources/chromium'), '缺少 resources/chromium 目录（占位目录必须存在）');

  const icoPath = 'resources/icon.ico';
  assert(fs.existsSync(icoPath), '缺少 resources/icon.ico');
  const icoBuf = fs.readFileSync(icoPath);
  assert(
    icoBuf.length > 64 &&
      icoBuf.readUInt16LE(0) === 0 &&
      icoBuf.readUInt16LE(2) === 1 &&
      icoBuf.readUInt16LE(4) >= 6,
    'resources/icon.ico 不是有效的多尺寸 ICO 文件（至少需要 6 个尺寸）'
  );
  console.log(`[verify]    -> resources/icon.ico 包含 ${icoBuf.readUInt16LE(4)} 个尺寸`);

  const distHtml = fs.readFileSync('dist/index.html', 'utf8');
  const assetMatches = Array.from(
    distHtml.matchAll(/(?:src|href)=["'](\.?\/assets\/[^"']+)["']/g)
  ).map((m) => m[1]);
  assert(assetMatches.length > 0, 'dist/index.html 未引用任何构建后的 assets 资源');
  for (const assetRef of assetMatches) {
    assert(
      assetRef.startsWith('./assets/'),
      `dist/index.html 引用了非相对路径资源: ${assetRef}（请确认 vite.config.ts 已设置 base: "./"）`
    );
    const localAsset = path.join('dist', assetRef.replace(/^\.\//, ''));
    assert(fs.existsSync(localAsset), `dist/index.html 引用的资源不存在: ${localAsset}`);
  }
  console.log(`[verify]    -> dist/index.html 资源校验通过 (${assetMatches.length} 个相对路径资源)`);

  console.log('[verify] 3/5 校验 Electron 主进程与脚本语法...');
  for (const f of [
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/browserLocator.cjs',
    'electron/licenseGuard.cjs',
    'scripts/dist-win.mjs',
  ]) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
  }

  console.log('[verify] 4/5 校验 node:sqlite 数据库初始化与持久化...');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-ci-verify-'));
  const testPort = 3096;
  const startServer = () =>
    spawn(process.execPath, ['dist-server/server.mjs'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        GL_DESKTOP_PACKAGED: '1',
        GL_ROOT_DIR: process.cwd(),
        GL_DATA_DIR: tmpData,
        PORT: String(testPort),
        APP_EDITION: 'master',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitReady = async () => {
    for (let i = 0; i < 30; i++) {
      await wait(400);
      try {
        const res = await fetch(`http://127.0.0.1:${testPort}/api/edition`);
        if (res.ok) return true;
      } catch {
        // retry
      }
    }
    return false;
  };

  let proc = startServer();
  let stderrLog = '';
  proc.stderr.on('data', (d) => (stderrLog += String(d)));

  try {
    assert(await waitReady(), `dist-server/server.mjs 启动超时。stderr=${stderrLog}`);
    const loginRes = await fetch(`http://127.0.0.1:${testPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'yxcm', password: 'yxcm88888', expectedRole: 'admin' }),
    });
    const loginData = await loginRes.json();
    assert(loginRes.ok && loginData.token, '默认管理员登录校验失败');

    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${loginData.token}`,
    };
    const patchRes = await fetch(`http://127.0.0.1:${testPort}/api/auth/me/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ displayName: 'CI校验管理员' }),
    }).then((r) => r.json());
    assert(patchRes.ok && patchRes.user?.displayName === 'CI校验管理员', '昵称写入失败');

    const pngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const upRes = await fetch(`http://127.0.0.1:${testPort}/api/auth/me/avatar`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ filename: 'ci.png', dataUrl: `data:image/png;base64,${pngB64}` }),
    }).then((r) => r.json());
    assert(upRes.ok && upRes.avatarUrl, '头像上传失败');

    // 重启验证持久化
    proc.kill('SIGTERM');
    await wait(600);
    proc = startServer();
    assert(await waitReady(), '重启后后端服务未能就绪');

    const me = await fetch(`http://127.0.0.1:${testPort}/api/auth/me/profile`, { headers }).then(
      (r) => r.json()
    );
    assert(me.user?.displayName === 'CI校验管理员', '重启后昵称未持久化');
    assert(me.user?.avatarUrl === upRes.avatarUrl, '重启后头像路径未持久化');
    const avRes = await fetch(`http://127.0.0.1:${testPort}${upRes.avatarUrl}`);
    assert(avRes.status === 200, '重启后头像静态文件无法读取');

    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(tmpData, 'dispatch-system.sqlite'));
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
      .all()
      .map((r) => r.name);
    db.close();
    assert(tables.length >= 18, `SQLite 数据表数量异常: ${tables.length}`);
    console.log(`[verify]    -> SQLite 数据表数量: ${tables.length}，重启持久化校验通过`);
  } finally {
    proc.kill('SIGTERM');
    await wait(400);
    fs.rmSync(tmpData, { recursive: true, force: true });
  }

  console.log('[verify] 5/5 校验完成：所有桌面端打包前置条件 100% 就绪！');
}

main().catch((err) => {
  console.error('[VERIFY ERROR]', err);
  process.exit(1);
});
