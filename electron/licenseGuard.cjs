const os = require('os');

const STATUS_LABELS = {
  OK: '授权有效',
  ERR_TENANT_EXPIRED: '账号到期',
  ERR_TENANT_DISABLED: '账号停用',
  ERR_TENANT_SUSPENDED: '账号停用',
  ERR_CREDENTIAL_CLEARED: '凭证已清零',
  ERR_DEVICE_LIMIT_EXCEEDED: '设备超限',
  ERR_DEVICE_REVOKED: '设备已解绑',
  ERR_TOKEN_INVALID: '令牌失效',
  ERR_UNAUTHORIZED: '未授权',
  ERR_DAILY_LIMIT_EXCEEDED: '今日额度已满',
  ERR_MONTHLY_LIMIT_EXCEEDED: '本月额度已满',
  ERR_OUTSIDE_ALLOWED_HOURS: '非允许时段',
  ERR_REMOTE_PAUSED: '远程暂停',
  ERR_NETWORK_GRACE_EXCEEDED: '网络异常（超宽限期）',
};

function labelForCode(code) {
  return STATUS_LABELS[code] || '授权异常';
}

/**
 * 桌面端授权守护：
 * 对接现有 /api/agent/register、/api/agent/heartbeat、/api/agent/command-result 接口
 * 实现设备绑定、到期停用、心跳上报与远程指令接收。
 */
class DesktopLicenseGuard {
  constructor(options) {
    this.appVersion = options.appVersion || '61011.5.0';
    this.onStateChange = options.onStateChange || (() => {});
    this.onForceStop = options.onForceStop || (() => {});
    this.serverUrl = '';
    this.agentToken = '';
    this.deviceId = '';
    this.timer = null;
    this.snapshot = {
      configured: false,
      authorized: true,
      code: 'LOCAL_MODE',
      reasonLabel: '本地单机模式',
      message: '未配置云端授权令牌，当前按本机独立模式运行',
      lastServerSyncAt: 0,
      lastServerTimeMs: 0,
      expireAt: null,
      remainingDays: 0,
      offlineGraceMinutes: 15,
      inGracePeriod: false,
      todayCollected: 0,
      dailyLimit: 0,
      monthCollected: 0,
      monthlyLimit: 0,
    };
  }

  configure(cfg) {
    this.serverUrl = (cfg.licenseServerUrl || '').trim().replace(/\/+$/, '');
    this.agentToken = (cfg.agentToken || '').trim();
    this.deviceId = (cfg.deviceId || '').trim();
    this.stop();

    if (!this.serverUrl || !this.agentToken) {
      this.snapshot = {
        ...this.snapshot,
        configured: false,
        authorized: true,
        code: 'LOCAL_MODE',
        reasonLabel: '本地单机模式',
        message: '未配置云端授权服务器与令牌，可在菜单中绑定租户授权',
        inGracePeriod: false,
      };
      this.onStateChange(this.getSnapshot());
      return;
    }

    this.snapshot = {
      ...this.snapshot,
      configured: true,
      authorized: false,
      code: 'ERR_UNAUTHORIZED',
      reasonLabel: '待校验',
      message: '正在向授权中心注册本机设备...',
    };
    this.onStateChange(this.getSnapshot());
  }

  getSnapshot() {
    return { ...this.snapshot };
  }

  _headers() {
    return {
      'Content-Type': 'application/json',
      'X-Agent-Token': this.agentToken,
      'X-Device-Id': this.deviceId,
    };
  }

  async _fetchJson(endpoint, method, body) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${this.serverUrl}${endpoint}`, {
        method,
        headers: this._headers(),
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    } finally {
      clearTimeout(t);
    }
  }

  async registerDevice() {
    if (!this.serverUrl || !this.agentToken) return this.getSnapshot();
    try {
      const { res, data } = await this._fetchJson('/api/agent/register', 'POST', {
        deviceId: this.deviceId,
        deviceName: os.hostname(),
        os: `${os.platform()} ${os.release()}`,
        appVersion: this.appVersion,
      });
      if (!res.ok || !data.authorization) {
        this._applyDenied(data.code || 'ERR_UNAUTHORIZED', data.error || '设备绑定失败');
        return this.getSnapshot();
      }
      this._applyAuth(data.authorization);
      return this.getSnapshot();
    } catch {
      return this._handleNetworkError();
    }
  }

  async sendHeartbeat(usage = { collectedDelta: 0, failedDelta: 0, status: 'idle' }) {
    if (!this.serverUrl || !this.agentToken) return this.getSnapshot();
    try {
      const { res, data } = await this._fetchJson('/api/agent/heartbeat', 'POST', {
        deviceId: this.deviceId,
        appVersion: this.appVersion,
        currentTask: 'desktop-shell',
        status: usage.status || 'idle',
        lastError: '',
        collectedDelta: Number(usage.collectedDelta) || 0,
        failedDelta: Number(usage.failedDelta) || 0,
      });

      if (res.status === 401 || (!data.authorization && data.code)) {
        this._applyDenied(data.code || 'ERR_TOKEN_INVALID', data.error || '授权令牌已失效');
        return this.getSnapshot();
      }

      if (data.authorization) {
        this._applyAuth(data.authorization);
      }

      if (Array.isArray(data.commands) && data.commands.length > 0) {
        for (const cmd of data.commands) {
          await this._handleCommand(cmd);
        }
      }
      return this.getSnapshot();
    } catch {
      return this._handleNetworkError();
    }
  }

  async _handleCommand(cmd) {
    let status = 'executed';
    let message = '桌面端已接收指令';
    try {
      const action = String(cmd.commandType || cmd.type || '').toLowerCase();
      if (action.includes('stop') || action.includes('revoke') || action.includes('clear')) {
        this.onForceStop(action, cmd.reason || '总后台已下发远程停止指令');
        message = '已停止桌面采集服务';
      }
    } catch (err) {
      status = 'failed';
      message = String(err);
    }

    try {
      await this._fetchJson('/api/agent/command-result', 'POST', {
        commandId: cmd.id,
        status,
        message,
      });
    } catch {
      // ignore ack errors on transient disconnect
    }
  }

  _applyAuth(auth) {
    this.snapshot = {
      configured: true,
      authorized: Boolean(auth.allowed),
      code: auth.code || 'OK',
      reasonLabel: labelForCode(auth.code || 'OK'),
      message: auth.message || (auth.allowed ? '授权有效' : '授权已拒绝'),
      lastServerSyncAt: Date.now(),
      lastServerTimeMs: Number(auth.serverTimeMs) || Date.now(),
      expireAt: auth.expireAt ?? null,
      remainingDays: Number(auth.remainingDays) || 0,
      offlineGraceMinutes: Number(auth.offlineGraceMinutes) || 15,
      inGracePeriod: false,
      todayCollected: Number(auth.todayCollected) || 0,
      dailyLimit: Number(auth.dailyLimit) || 0,
      monthCollected: Number(auth.monthCollected) || 0,
      monthlyLimit: Number(auth.monthlyLimit) || 0,
    };
    this.onStateChange(this.getSnapshot());
    if (!auth.allowed) {
      this.onForceStop(auth.code || 'ERR_UNAUTHORIZED', auth.message || '授权已停用或到期');
    }
  }

  _applyDenied(code, message) {
    this.snapshot = {
      ...this.snapshot,
      configured: true,
      authorized: false,
      code,
      reasonLabel: labelForCode(code),
      message,
      inGracePeriod: false,
    };
    this.onStateChange(this.getSnapshot());
    this.onForceStop(code, message);
  }

  _handleNetworkError() {
    const elapsedMs =
      this.snapshot.lastServerSyncAt > 0 ? Date.now() - this.snapshot.lastServerSyncAt : Infinity;
    const graceMs = Math.max(1, this.snapshot.offlineGraceMinutes || 15) * 60 * 1000;
    const serverEstimateNow =
      this.snapshot.lastServerTimeMs > 0
        ? this.snapshot.lastServerTimeMs + elapsedMs
        : Date.now();
    const expiredByServerClock =
      this.snapshot.expireAt !== null && serverEstimateNow >= this.snapshot.expireAt;

    if (!expiredByServerClock && elapsedMs <= graceMs) {
      this.snapshot = {
        ...this.snapshot,
        inGracePeriod: true,
        reasonLabel: '离线宽限期',
        message: '暂无法连接授权服务器，当前在离线宽限期内保持运行',
      };
      this.onStateChange(this.getSnapshot());
      return this.getSnapshot();
    }

    const code = expiredByServerClock ? 'ERR_TENANT_EXPIRED' : 'ERR_NETWORK_GRACE_EXCEEDED';
    const msg = expiredByServerClock
      ? '授权已到期（按服务器时间计算），采集服务已停用'
      : '超过离线宽限期仍无法连接授权服务器，采集服务已暂停';
    this._applyDenied(code, msg);
    return this.getSnapshot();
  }

  start(intervalMs = 45000) {
    this.stop();
    if (!this.serverUrl || !this.agentToken) return;
    this.registerDevice();
    this.timer = setInterval(() => {
      this.sendHeartbeat();
    }, intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { DesktopLicenseGuard, labelForCode };
