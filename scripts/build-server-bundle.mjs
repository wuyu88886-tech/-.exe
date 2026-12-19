import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'dist-server');

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('[build-server] Bundling server.ts -> dist-server/server.mjs ...');
  await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'server.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: path.join(OUT_DIR, 'server.mjs'),
    sourcemap: false,
    minify: false,
    external: [
      'better-sqlite3',
      'playwright-core',
      'vite',
      '@vitejs/plugin-react',
      '@tailwindcss/vite',
      'esbuild',
      'electron',
      'node:sqlite',
      'fsevents',
    ],
    banner: {
      js: [
        `import { createRequire as __glCreateRequire } from 'module';`,
        `const require = __glCreateRequire(import.meta.url);`,
      ].join('\n'),
    },
    logLevel: 'info',
  });

  // 拷贝 SQLite SaaS 授权表结构脚本
  const sqlSrc = path.join(ROOT_DIR, 'sql', 'saas_licensing_schema.sql');
  if (fs.existsSync(sqlSrc)) {
    const sqlDestDir = path.join(OUT_DIR, 'sql');
    fs.mkdirSync(sqlDestDir, { recursive: true });
    fs.copyFileSync(sqlSrc, path.join(sqlDestDir, 'saas_licensing_schema.sql'));
    console.log('[build-server] Copied sql/saas_licensing_schema.sql');
  }

  // 编译并导出最新的油猴桥接脚本供安装程序随包携带
  const bridgeTmp = path.join(OUT_DIR, '_bridge_helper.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'server', 'externalBrowserBridge.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: bridgeTmp,
    logLevel: 'warning',
  });
  const bridgeMod = await import(pathToFileURL(bridgeTmp).href);
  const userscript = bridgeMod.buildExternalBrowserBridgeScript('http://127.0.0.1:3000');
  fs.writeFileSync(path.join(OUT_DIR, 'goldenlion-bridge.user.js'), userscript, 'utf8');
  fs.rmSync(bridgeTmp, { force: true });
  console.log('[build-server] Exported dist-server/goldenlion-bridge.user.js');

  const stat = fs.statSync(path.join(OUT_DIR, 'server.mjs'));
  console.log(
    `[build-server] Done! dist-server/server.mjs (${Math.round(stat.size / 1024)} KB)`
  );
}

main().catch((err) => {
  console.error('[build-server] FAILED:', err);
  process.exit(1);
});
