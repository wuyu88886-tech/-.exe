const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('glDesktop', {
  isDesktopApp: true,
  getConfig: () => ipcRenderer.invoke('gl:get-config'),
  saveConfig: (patch) => ipcRenderer.invoke('gl:save-config', patch),
  detectBrowser: () => ipcRenderer.invoke('gl:detect-browser'),
  selectBrowserFile: () => ipcRenderer.invoke('gl:select-browser-file'),
  openUserDataDir: () => ipcRenderer.invoke('gl:open-user-data-dir'),
  exportDiagnostics: () => ipcRenderer.invoke('gl:export-diagnostics'),
  getLicenseSnapshot: () => ipcRenderer.invoke('gl:get-license-snapshot'),
  syncLicenseNow: () => ipcRenderer.invoke('gl:sync-license-now'),
  exportUserscript: () => ipcRenderer.invoke('gl:export-userscript'),
  openExternalUrl: (url) => ipcRenderer.invoke('gl:open-external-url', url),
});
