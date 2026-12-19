# 员工手机端 HTTPS 部署与 Nginx 反向代理指南

本文档提供 **金狮TikTok采集系统**（员工手机端 `/mobile`、`/staff`、子后台 `/tenant`、总后台 `/`）的完整 HTTPS Nginx 部署配置、权限边界说明与上线验收清单。

---

## 一、访问入口一览

| 角色 / 端 | 访问路径 | 说明 |
| --- | --- | --- |
| 平台总后台 | `https://your-domain.com/` | 超级管理员专用，保留授权订阅、套餐、卡密、续费、租户管理、设备管理、全局参数配置 |
| 子后台（业务工作台） | `https://your-domain.com/tenant` | 租户业务操作、采集任务、本账号主播数据、通知与个人资料（严禁访问订阅/套餐/卡密/续费/平台配置） |
| 员工手机端（推荐） | `https://your-domain.com/mobile` | 竖屏卡片式移动端工作台，适配 Android/iPhone Chrome、Edge、Safari、微信内置浏览器与添加到桌面 PWA |
| 员工手机端（兼容旧链接） | `https://your-domain.com/staff` | 自动加载同一套员工手机端工作台 |
| 公开安装包下载页 | `https://your-domain.com/installer` | 免登录下载页 |

---

## 二、角色与接口权限矩阵

### 1. 角色能力对照

| 功能模块 | 总后台 (`admin`) | 子后台 (`tenant`) | 员工手机端 (`staff`) |
| --- | :---: | :---: | :---: |
| 采集任务管理（仅限授权范围） | 允许 | 允许（本账号） | 禁止 |
| 主播数据查看 | 全部 | 允许（本账号） | 允许（仅名下分配） |
| 主播状态更新 / 复制话术 / 建联 | 允许 | — | 允许（仅名下分配） |
| 操作历史 / 通知 | 全部 | 允许（本账号通知） | 允许（仅本人操作记录） |
| 个人资料（昵称 + 头像上传） | 允许 | 允许 | 允许 |
| 授权订阅 / 套餐 / 卡密 / 续费 / 订单 | 允许 | **隐藏 + 403 禁止** | **隐藏 + 403 禁止** |
| 租户开通 / 停用 / 跨租户查看 | 允许 | **隐藏 + 403 禁止** | **隐藏 + 403 禁止** |
| 平台全局参数 / 设备解绑管理 | 允许 | **隐藏 + 403 禁止** | **隐藏 + 403 禁止** |

### 2. 后端强制拦截清单

子后台及非总管理员直接请求以下接口，服务端一律返回 **`403 Forbidden`**（`code: ERR_FORBIDDEN`）：

- `/api/admin/*`（所有平台管理接口）
- `/api/tenant/subscription/status`、`/api/subscription/status`
- `/api/tenant/subscription/usage`、`/api/subscription/usage`
- `/api/tenant/plans`、`/api/tenant/plans/:id`
- `/api/tenant/orders`、`/api/tenant/orders/:id`
- `/api/tenant/card-keys`
- `/api/tenant/tenants`
- `/api/tenant/config`、`/api/tenant/settings`
- `/api/tenant/devices`、`/api/tenant/devices/:deviceId/revoke`

> 底层授权验证、到期停用、设备绑定、心跳与用量上报（`/api/agent/*`、`/api/tenant/tasks/authorization`、`/api/tenant/tasks/heartbeat`、`/api/tenant/tasks/report`）完整保留，不受影响。

### 3. 新增接口说明

- `PATCH /api/tenant/auth/profile`：修改子后台账号昵称（1~32 字符，持久化到 `DATA_DIR/tenant-profiles.json`）
- `POST /api/tenant/auth/avatar`：上传子后台头像（PNG/JPG/WEBP/GIF，文件头魔数校验，≤2MB，随机文件名保存于 `DATA_DIR/uploads/avatars`）
- `GET /api/tenant/avatars/:filename`：安全读取子后台头像（含 `X-Content-Type-Options: nosniff`）
- `GET /api/staff/logs?limit=50`：员工查询**本人**操作记录（服务端强制按 `employeeId = staffUser.id` 过滤）

---

## 三、Nginx 完整 HTTPS 反向代理配置

将 `your-domain.com` 与证书路径替换为你的实际域名和 SSL 证书路径（Node 服务默认监听 `127.0.0.1:3000`）：

```nginx
# HTTP 自动跳转到 HTTPS，防止混用 HTTP 导致混合内容报错
server {
    listen 80;
    listen [::]:80;
    server_name your-domain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name your-domain.com;

    # SSL 证书（示例为 Let's Encrypt）
    ssl_certificate     /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers on;

    # 头像与文件上传体积限制
    client_max_body_size 10m;

    # 基础安全响应头
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    add_header X-Frame-Options SAMEORIGIN always;

    # 静态构建产物（如由 Nginx 直接托管前端 dist/）
    # 如全部交由 Node 服务托管，可删除 root/try_files 并直接 proxy_pass 到 127.0.0.1:3000
    root /var/www/goldenlion/dist;
    index index.html;

    # 1. API 反向代理（确保携带真实协议头 X-Forwarded-Proto https）
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 60s;
    }

    # 2. WebSocket 反向代理
    location /ws/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 3600s;
    }

    # 3. 头像资源缓存与防 MIME 嗅探
    location ~ ^/api/(profile|tenant)/avatars/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        add_header X-Content-Type-Options nosniff always;
        add_header Cache-Control "public, max-age=86400";
    }

    # 4. SPA 前端路由刷新回退（支持 /mobile /staff /tenant /installer 直接打开与刷新）
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

> **如希望 Nginx 直接转发全部请求给 Node 服务（推荐，最省心）：**
> 仅保留 `location /api/`、`location /ws/`，并将 `location /` 改为 `proxy_pass http://127.0.0.1:3000;`（本服务 `server.ts` 已内置 SPA `index.html` 回退）。

重载 Nginx：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## 四、上线验收清单

1. **手机端体验验证**
   - 用 iPhone Safari、Android Chrome / Edge、微信内置浏览器打开 `https://your-domain.com/mobile`（以及 `/staff`）。
   - 刷新页面应正常停留在工作台，无 `404`。
   - 检查页面无横向滚动、按钮高度 ≥44px、底部导航不被手机手势条遮挡。
   - 在浏览器菜单点击「添加到主屏幕」，确认图标和名称显示为 **金狮采集**，打开后直达 `/mobile`。
2. **权限隔离验证**
   - 使用子后台账号登录 `/tenant`：菜单中不应出现授权订阅、套餐、卡密、续费、租户管理、平台配置或返回总后台按钮。
   - 直接访问 `/tenant/saas`、`/tenant/plans`、`/tenant/orders`、`/tenant/subscription` 应显示「无权限访问」。
   - 使用子后台 Token 请求 `GET /api/tenant/plans`、`POST /api/tenant/orders`、`GET /api/tenant/subscription/status`、`GET /api/admin/tenants` 应全部返回 `403`。
   - 使用员工账号登录 `/mobile`：仅可查看名下主播和自己的操作记录，调用 `/api/admin/dispatch/overview` 或 `/api/admin/tenants` 返回 `403`。
   - 使用总后台账号登录 `/`：仍可正常访问所有租户、套餐、订单、设备和全局配置。
3. **头像与昵称持久化**
   - 在子后台与员工手机端分别修改昵称并上传 PNG/JPG 头像，重启服务后数据应完整保留。
