import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const args = ['electron-builder', '--win', 'nsis', '--x64', '--publish', 'never'];

const iconPath = path.resolve('resources', 'icon.ico');
if (fs.existsSync(iconPath)) {
  console.log('[dist:win] 检测到 resources/icon.ico，自动启用 EXE、快捷方式、安装/卸载图标。');
  args.push(
    '-c.win.icon=resources/icon.ico',
    '-c.nsis.installerIcon=resources/icon.ico',
    '-c.nsis.uninstallerIcon=resources/icon.ico'
  );
} else {
  console.log('[dist:win] 提示：未检测到 resources/icon.ico，将使用默认图标构建。');
}

const sidebarPath = path.resolve('resources', 'installer-sidebar.bmp');
if (fs.existsSync(sidebarPath)) {
  args.push('-c.nsis.installerSidebar=resources/installer-sidebar.bmp');
}

const headerPath = path.resolve('resources', 'installer-header.bmp');
if (fs.existsSync(headerPath)) {
  args.push('-c.nsis.installerHeader=resources/installer-header.bmp');
}

const res = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, {
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
