import os from 'os';
import type {
  RemoteCommandItem,
  SaasErrorCode,
  TaskAuthorizationResult,
} from '../src/saasTypes.ts';

export interface AgentClientConfig {
  serverUrl: string;
  agentToken: string;
  deviceId: string;
  deviceName?: string;
  appVersion?: string;
  onStopRequested?: (reason: string, code: SaasErrorCode) => void;
  onPauseRequested?: (reason: string) => void;
  onResumeRequested?: () => void;
  onCredentialsCleared?: () => void;
}

export interface AgentAuthSnapshot {
  authorized: boolean;
  code: SaasErrorCode;
  reasonLabel: string;
  message: string;
  lastServerSyncAt: number;
  lastServerTimeMs: number;
  expireAt: number | null;
  remainingDays: number;
  offlineGraceMinutes: number;
  inGracePeriod: boolean;
  todayCollected: number;
  dailyLimit: number;
  monthCollected: number;
  monthlyLimit: number;
  lastCommandStatus: string;
}

export function classifyAuthErrorLabel(code: SaasErrorCode): string {
  switch (code) {
    case 'OK':
      return '授权有效';
    case 'ERR_TENANT_EXPIRED':
      return '账号到期';
    case 'ERR_TENANT_DISABLED':
    case 'ERR_TENANT_SUSPENDED':
      return '账号停用';
    case 'ERR_CREDENTIAL_CLEARED':
      return '凭证已清零';
    case 'ERR_DEVICE_LIMIT_EXCEEDED':
    case 'ERR_DEVICE_REVOKED':
      return '设备超限';
    case 'ERR_TOKEN_INVALID':
    case 'ERR_UNAUTHORIZED':
      return '令牌失效';
    case 'ERR_DAILY_LIMIT_EXCEEDED':
    case 'ERR_MONTHLY_LIMIT_EXCEEDED':
      return '额度已满';
    case 'ERR_OUTSIDE_ALLOWED_HOURS':
      return '非允许时段';
    case 'ERR_REMOTE_PAUSED':
      return '远程暂停';
    case 'ERR_NETWORK_GRACE_EXCEEDED':
      return '网络异常（超宽限期）';
    default:
      return '授权异常';
  }
}

/**
 * 采集程序授权客户端：
 * - 启动注册设备；
 * - 定期轮询授权与远程指令（默认 45s，按总后台策略调整）；
 * - 以服务器时间为唯一依据，禁止本地改时钟绕过到期；
 * - 断网时仅在总后台配置的离线宽限期内允许短时运行，超时立即停止。
 */
export class AgentAuthClient {
  private cfg: AgentClientConfig;
  private timer: NodeJS.Timeout | null = null;
  private currentTask = 'idle';
  private runStatus: 'idle' | 'running' | 'paused' = 'idle';
  private lastError = '';
  private pendingCollectedDelta = 0;
  private pendingFailedDelta = 0;
  private lastAuth: AgentAuthSnapshot = {
    authorized: false,
    code: 'ERR_UNAUTHORIZED',
    reasonLabel: '未授权',
    message: '尚未连接总后台完成设备注册',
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
    lastCommandStatus: '无',
  };

  constructor(cfg: AgentClientConfig) {
    this.cfg = {
      ...cfg,
      serverUrl: cfg.serverUrl.replace(/\/$/, ''),
      deviceName: cfg.deviceName || os.hostname(),
      appVersion: cfg.appVersion || '61011.5.0',
    };
  }

  public getSnapshot(): AgentAuthSnapshot {
    return { ...this.lastAuth };
  }

  public setTaskState(status: 'idle' | 'running' | 'paused', taskName: string, errMsg = ''): void {
    this.runStatus = status;
    this.currentTask = taskName;
    this.lastError = errMsg;
  }

  public addUsageDelta(collected: number, failed = 0): void {
    this.pendingCollectedDelta += Math.max(0, Math.floor(collected));
    this.pendingFailedDelta += Math.max(0, Math.floor(failed));
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-Agent-Token': this.cfg.agentToken,
      'X-Device-Id': this.cfg.deviceId,
    };
  }

  public async registerDevice(): Promise<AgentAuthSnapshot> {
    try {
      const res = await fetch(`${this.cfg.serverUrl}/api/agent/register`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          deviceId: this.cfg.deviceId,
          deviceName: this.cfg.deviceName,
          os: `${os.platform()} ${os.release()}`,
          appVersion: this.cfg.appVersion,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: SaasErrorCode;
        error?: string;
        authorization?: TaskAuthorizationResult;
      };
      if (!res.ok || !data.authorization) {
        const code = (data.code || 'ERR_UNAUTHORIZED') as SaasErrorCode;
        this.applyDeniedState(code, data.error || '设备注册失败');
        return this.getSnapshot();
      }
      this.applyServerAuth(data.authorization);
      return this.getSnapshot();
    } catch {
      return this.handleNetworkFailure();
    }
  }

  public async syncHeartbeat(): Promise<AgentAuthSnapshot> {
    const collectedDelta = this.pendingCollectedDelta;
    const failedDelta = this.pendingFailedDelta;
    this.pendingCollectedDelta = 0;
    this.pendingFailedDelta = 0;

    try {
      const res = await fetch(`${this.cfg.serverUrl}/api/agent/heartbeat`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          deviceId: this.cfg.deviceId,
          appVersion: this.cfg.appVersion,
          currentTask: this.currentTask,
          status: this.runStatus,
          lastError: this.lastError,
          collectedDelta,
          failedDelta,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: SaasErrorCode;
        error?: string;
        authorization?: TaskAuthorizationResult;
        commands?: RemoteCommandItem[];
      };

      if (res.status === 401 || (!data.authorization && data.code)) {
        this.pendingCollectedDelta += collectedDelta;
        this.pendingFailedDelta += failedDelta;
        this.applyDeniedState((data.code || 'ERR_TOKEN_INVALID') as SaasErrorCode, data.error || '授权令牌失效');
        return this.getSnapshot();
      }

      if (data.authorization) {
        this.applyServerAuth(data.authorization);
      }

      if (Array.isArray(data.commands) && data.commands.length > 0) {
        for (const cmd of data.commands) {
          await this.executeRemoteCommand(cmd);
        }
      }
      return this.getSnapshot();
    } catch {
      this.pendingCollectedDelta += collectedDelta;
      this.pendingFailedDelta += failedDelta;
      return this.handleNetworkFailure();
    }
  }

  private applyServerAuth(auth: TaskAuthorizationResult): void {
    this.lastAuth = {
      authorized: auth.allowed,
      code: auth.code,
      reasonLabel: classifyAuthErrorLabel(auth.code),
      message: auth.message,
      lastServerSyncAt: Date.now(),
      lastServerTimeMs: auth.serverTimeMs,
      expireAt: auth.expireAt,
      remainingDays: auth.remainingDays,
      offlineGraceMinutes: auth.offlineGraceMinutes,
      inGracePeriod: false,
      todayCollected: auth.todayCollected,
      dailyLimit: auth.dailyLimit,
      monthCollected: auth.monthCollected,
      monthlyLimit: auth.monthlyLimit,
      lastCommandStatus: this.lastAuth.lastCommandStatus,
    };

    if (!auth.allowed) {
      if (auth.code === 'ERR_REMOTE_PAUSED') {
        this.cfg.onPauseRequested?.(auth.message);
      } else {
        this.cfg.onStopRequested?.(auth.message, auth.code);
      }
    }
  }

  private applyDeniedState(code: SaasErrorCode, message: string): void {
    this.lastAuth = {
      ...this.lastAuth,
      authorized: false,
      code,
      reasonLabel: classifyAuthErrorLabel(code),
      message,
      inGracePeriod: false,
    };
    this.cfg.onStopRequested?.(message, code);
  }

  private handleNetworkFailure(): AgentAuthSnapshot {
    const elapsedMs = this.lastAuth.lastServerSyncAt > 0 ? Date.now() - this.lastAuth.lastServerSyncAt : Infinity;
    const graceMs = Math.max(1, this.lastAuth.offlineGraceMinutes || 15) * 60 * 1000;
    // 以服务器最近返回时间为准检查是否过期，禁止本地改时钟绕过
    const serverEstimateNow =
      this.lastAuth.lastServerTimeMs > 0 ? this.lastAuth.lastServerTimeMs + Math.max(0, elapsedMs) : 0;
    const expiredByServerEstimate =
      Boolean(this.lastAuth.expireAt && serverEstimateNow && serverEstimateNow >= this.lastAuth.expireAt);

    if (this.lastAuth.authorized && elapsedMs <= graceMs && !expiredByServerEstimate) {
      this.lastAuth = {
        ...this.lastAuth,
        inGracePeriod: true,
        message: '网络中断，处于离线宽限期内',
      };
      return this.getSnapshot();
    }

    const code: SaasErrorCode = expiredByServerEstimate ? 'ERR_TENANT_EXPIRED' : 'ERR_NETWORK_GRACE_EXCEEDED';
    this.applyDeniedState(
      code,
      expiredByServerEstimate ? '订阅已到期（服务端时间估算）' : '网络中断超过离线宽限期，已停止采集'
    );
    return this.getSnapshot();
  }

  private async executeRemoteCommand(cmd: RemoteCommandItem): Promise<void> {
    if (cmd.expiresAt < Date.now()) {
      return;
    }
    let resultText = `已执行指令 ${cmd.commandType}`;
    let ok = true;
    try {
      switch (cmd.commandType) {
        case 'START':
          this.cfg.onResumeRequested?.();
          break;
        case 'PAUSE':
          this.cfg.onPauseRequested?.('收到总后台 PAUSE 指令');
          break;
        case 'STOP':
        case 'DISABLE':
        case 'KICK':
          this.cfg.onStopRequested?.(`收到总后台 ${cmd.commandType} 指令`, 'ERR_REMOTE_PAUSED');
          break;
        case 'RESET_TOKEN':
          this.cfg.onStopRequested?.('令牌已重置，请重新绑定设备', 'ERR_TOKEN_INVALID');
          break;
        case 'CLEAR_CREDENTIALS':
          this.cfg.onCredentialsCleared?.();
          this.cfg.onStopRequested?.('账号凭证已清零，请重新开通', 'ERR_CREDENTIAL_CLEARED');
          break;
        default:
          ok = false;
          resultText = `未知指令: ${cmd.commandType}`;
      }
      this.lastAuth.lastCommandStatus = `${cmd.commandType} (${new Date().toLocaleTimeString('zh-CN')})`;
    } catch (err) {
      ok = false;
      resultText = err instanceof Error ? err.message : '指令执行异常';
    }

    await fetch(`${this.cfg.serverUrl}/api/agent/command-result`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ commandId: cmd.id, ok, result: resultText }),
    }).catch(() => {});
  }

  public startPolling(intervalSeconds = 45): void {
    this.stopPolling();
    const ms = Math.max(15, Math.min(120, intervalSeconds)) * 1000;
    this.timer = setInterval(() => {
      void this.syncHeartbeat();
    }, ms);
  }

  public stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
