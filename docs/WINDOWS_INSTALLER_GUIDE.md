# 金狮 TikTok 主播采集与分配系统 — Windows 正式安装程序说明与常见报错处理

## 一、最终安装包文件名与版本

- 正式 NSIS 安装程序（Electron 独立桌面版，**用户无需安装 Node.js / Python**）：
  - `release/GoldenLion-TikTok-Collector-Setup-61011.5.0.exe`
- 双端便携自解压引导包（已生成在 `data/installers/`，适合已安装 Node.js 22+ 的电脑快速部署）：
  - `GoldenLion_MasterClient_Setup_v61011.5.0.exe`（总管理后台 + SaaS 授权 + 员工移动端）
  - `GoldenLion_Collector_Setup_v61011.5.0.exe`（独立采集端）

> **说明**：由于当前云端构建容器是 Linux 沙箱且未预装 `wine`/`makensis`，无法直接在容器内生成最终的 Electron NSIS 二进制 `.exe`。本项目已完成全部 Electron 桌面壳、授权守护、后端预编译包、NSIS 打包配置与 GitHub Actions Windows 云端构建流程；在任意 Windows 10/11 电脑（或触发 GitHub Actions 工作流）执行下方构建命令即可直接产出正式 EXE。

---

## 二、Windows 正式 EXE 打包构建步骤

### 方式 A：在本地 Windows 10/11 电脑构建（推荐）

1. 在构建机（**仅打包者需要，最终用户不需要**）安装 Node.js 22 LTS。
2. 在项目根目录依次执行：

```powershell
# 1. 安装依赖与打包工具
npm install
npm install -D electron electron-builder

# 2. （可选）将 Chromium 内置到安装包（不执行则安装后自动检测用户本机 Chrome/Edge/Chromium）
mkdir -Force resources\chromium
npx playwright-core install chromium
$src = Get-ChildItem "$env:LOCALAPPDATA\ms-playwright" -Directory -Filter "chromium-*" | Sort-Object Name -Descending | Select-Object -First 1
Copy-Item "$($src.FullName)\chrome-win\*" "resources\chromium" -Recurse -Force

# 3. 打包前端 + 后端 + 导出油猴脚本
npm run build:desktop

# 4. 生成 Windows NSIS 双击安装程序
npm run dist:win
```

3. 构建完成后，在 `release\` 目录得到正式安装程序：
   - **`GoldenLion-TikTok-Collector-Setup-61011.5.0.exe`**

> 若不内置 Chromium，请在执行 `npm run dist:win` 前先创建空目录 `resources\chromium`（以免 `extraResources` 提示路径不存在）。

### 方式 B：使用 GitHub Actions 云端一键打包（无需本地 Windows 开发环境）

1. 将代码推送到 GitHub 仓库。
2. 打开仓库的 **Actions** -> 选择 **Build Windows NSIS Installer EXE** -> 点击 **Run workflow**。
3. 可勾选是否将 Playwright Chromium 直接内置到安装包。
4. 构建结束后，在 **Artifacts** 中下载 `GoldenLion-TikTok-Collector-Windows-EXE`。

---

## 三、用户安装与使用说明（零命令行）

1. 双击运行 `GoldenLion-TikTok-Collector-Setup-61011.5.0.exe`。
2. 选择安装目录（可自定义路径），勾选完成安装。
3. 安装程序会自动创建：
   - **桌面快捷方式**：`金狮TikTok采集与分配系统`
   - **开始菜单快捷方式**：`金狮TikTok采集与分配系统`
   - **控制面板 / 设置 -> 应用 -> 卸载入口**（卸载默认保留用户数据目录，防止误删数据库）
4. 双击桌面图标启动后，程序会自动启动内置本地后端并打开管理界面（默认 `http://127.0.0.1:3000`）。

### 数据、日志与浏览器缓存可写目录

程序安装目录保持只读安全，所有运行时文件自动保存在用户可写目录：

- `%APPDATA%\金狮TikTok采集与分配系统\`（或系统对应的 Electron `userData` 目录）
  - `data\dispatch-system.sqlite`：主播、分配、员工与 SaaS 授权 SQLite 数据库
  - `data\collector-store-v3.json`：采集任务与筛选配置
  - `data\exports\`：CSV 导出报表
  - `logs\desktop-YYYY-MM-DD.log`：桌面启动、后端运行与授权心跳日志
  - `browser-cache\`：浏览器缓存与会话数据
  - `desktop-config.json`：端口、运行模式、浏览器路径与授权中心配置

---

## 四、浏览器自动检测与手动选择

系统按以下优先级自动查找可用浏览器：
1. 你手动指定的浏览器路径（保存在 `desktop-config.json`）
2. 安装包内置 Chromium（`resources\chromium\chrome.exe`）
3. 本机已安装的 Google Chrome
4. 本机 Playwright Chromium 缓存
5. 本机已安装的 Brave 或 Microsoft Edge

如需切换浏览器：点击桌面窗口顶部菜单 **「浏览器与脚本」 -> 「手动选择浏览器可执行文件...」**，选中 `chrome.exe` 或 `msedge.exe` 后按提示重启后端即可生效。

---

## 五、油猴脚本导入说明

1. 点击顶部菜单 **「浏览器与脚本」 -> 「导出油猴脚本 (goldenlion-bridge.user.js)...」**。
2. 在用于登录 TikTok / TikLeap / 公会后台的浏览器中安装 **Tampermonkey（篡改猴）** 扩展。
3. 打开 Tampermonkey 管理面板 -> **实用工具 -> 从文件导入**，选择刚导出的 `goldenlion-bridge.user.js` 并启用。

---

## 六、授权校验与设备绑定说明

桌面端已内置授权守护（对接 `/api/agent/register`、`/api/agent/heartbeat`、`/api/agent/command-result`）：

- 若以 **单机独立模式** 使用，无需填写 `agentToken`，可直接运行。
- 若接入 **SaaS 总后台计费授权**，可在 `%APPDATA%\...\desktop-config.json` 中填写（切勿在安装包里硬编码任何服务端密钥）：
  - `licenseServerUrl`：授权总后台地址（例如 `https://your-admin-domain.com`）
  - `agentToken`：租户子后台签发的采集令牌
- 绑定后程序会自动生成唯一设备 ID（`GLWIN-...`），启动时向总后台注册设备，每 45 秒发送一次心跳并同步状态：
  - 若账号到期、被禁用、设备超限、凭证清零或收到远程停止指令，程序会自动停止本地采集服务并弹窗提示具体原因。
  - 若短暂断网，仅在总后台配置的离线宽限期内允许短时运行；超时或按服务器时间判断到期即停。
- 点击顶部菜单 **「授权状态」** 可随时查看当前授权状态、设备 ID 并手动触发心跳同步。

---

## 七、常见报错与处理方法

| 报错现象 | 常见原因 | 解决方法 |
| --- | --- | --- |
| 提示「端口 3000 已被占用」 | 上一次程序未完全退出，或其他软件占用了 3000 端口 | 在任务管理器结束残留进程，或修改 `desktop-config.json` 中的 `port`（如改为 `3005`）后重启 |
| 启动后提示「未检测到可用浏览器」 | 电脑未安装 Chrome/Edge，且打包时未内置 Chromium | 安装 Google Chrome，或通过菜单「手动选择浏览器可执行文件...」指定浏览器路径 |
| Windows Defender / 杀软提示拦截或误报 | 未进行 EV 代码签名的新生成 EXE 常见提醒 | 点击「更多信息 -> 仍要运行」；正式对外商用分发建议申请代码签名证书并在打包时签名 |
| 弹窗「授权已失效 / 账号到期 / 设备超限」 | 租户套餐过期、管理员停用、或绑定设备数达到上限 | 打开菜单「授权状态」查看具体错误码与设备 ID，联系管理员续费或在总后台解绑旧设备 |
| 弹窗「网络异常（超宽限期）」 | 本机网络断开或无法访问 `licenseServerUrl` | 检查网络/代理是否放行授权服务器域名，恢复网络后重新启动程序 |
| 采集时提示「代理出口与地区不一致」 | 浏览器代理 IP 所属国家与采集配置地区不匹配 | 核对电脑代理节点国家，或在前端采集配置中调整允许地区 |
| 重装或升级后历史数据是否会丢失？ | — | 默认不会。卸载配置已开启 `deleteAppDataOnUninstall: false`，数据库保留在 `userData` 目录 |
| 需要彻底清除数据重装怎么办？ | — | 卸载后手动删除 `%APPDATA%\金狮TikTok采集与分配系统\` 目录即可 |

---

## 八、涉及的核心打包文件清单

- `electron/main.cjs`：Electron 主进程（单实例锁、无 Node 依赖拉起后端、自动开管理页、中文菜单、退出回收）
- `electron/preload.cjs`：安全预加载桥接层（`window.glDesktop`）
- `electron/browserLocator.cjs`：Chromium/Chrome/Edge 自动探测、手动选择对话框、`desktop-config.json` 读写
- `electron/licenseGuard.cjs`：授权注册、设备绑定、心跳上报、到期停用与远程指令守护
- `scripts/build-server-bundle.mjs`：`esbuild` 后端打包脚本（产出 `dist-server/server.mjs`、SQL 脚本、油猴脚本）
- `electron-builder.yml`：Windows x64 NSIS 正式安装程序配置
- `.github/workflows/build-windows-exe.yml`：GitHub Actions Windows 自动打包工作流
