import React, { useState } from 'react';
import { Lock, Smartphone, ArrowRight, Radio, ShieldCheck, Users, Download } from 'lucide-react';
import type { AuthUser } from '../dispatchTypes';
import {
  getSavedAdminLogins,
  saveStaffLoginProfile,
  saveUnifiedLoginProfile,
  setAdminToken,
  setStaffToken,
  setTenantToken,
  type SavedLoginProfile,
} from '../authClient';

interface AdminLoginViewProps {
  onLoginSuccess: (user: AuthUser) => void;
  onSwitchToStaffPortal: () => void;
  onSwitchToTenantPortal: () => void;
  onSwitchToInstallerPortal: () => void;
}

export const AdminLoginView: React.FC<AdminLoginViewProps> = ({
  onLoginSuccess,
  onSwitchToStaffPortal,
  onSwitchToTenantPortal,
  onSwitchToInstallerPortal,
}) => {
  const [savedLogins, setSavedLogins] = useState<SavedLoginProfile[]>(() => getSavedAdminLogins());
  const [username, setUsername] = useState(() => {
    const list = getSavedAdminLogins();
    return list[0]?.username || 'yxcm';
  });
  const [password, setPassword] = useState(() => {
    const list = getSavedAdminLogins();
    return list[0]?.password || '';
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelectSavedLogin = (profile: SavedLoginProfile) => {
    setUsername(profile.username);
    setPassword(profile.password);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);

    try {
      const cleanUser = username.trim();
      if (!cleanUser || !password) {
        setError('请输入账号和密码');
        return;
      }

      // 1. 优先校验总管理员 / 员工账号（保持原有接口不变）
      const empRes = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanUser,
          password,
        }),
      });
      const empData = await empRes.json().catch(() => ({}));

      if (empRes.ok && empData?.user) {
        const user = empData.user as AuthUser;
        if (user.role === 'staff') {
          saveStaffLoginProfile({
            username: user.username || cleanUser,
            password,
            displayName: user.displayName,
          });
          setStaffToken(empData.token);
          onSwitchToStaffPortal();
          return;
        }
        const updated = saveUnifiedLoginProfile({
          username: user.username || cleanUser,
          password,
          displayName: user.displayName,
          role: 'admin',
        });
        setSavedLogins(updated);
        setAdminToken(empData.token);
        onLoginSuccess(user);
        return;
      }

      // 若是禁用/限流状态，直接给出明确原因，不再重复穿透到租户登录
      if (empRes.status === 403 || empRes.status === 429) {
        setError(
          empData?.error ||
            (empRes.status === 429 ? '登录失败次数过多，请 5 分钟后再试' : '该账号已被禁用或无权登录')
        );
        return;
      }

      // 2. 自动尝试子后台租户账号登录（保持原有接口不变）
      const tenantRes = await fetch('/api/tenant/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanUser,
          password,
        }),
      });
      const tenantData = await tenantRes.json().catch(() => ({}));

      if (tenantRes.ok && tenantData?.accessToken) {
        const tInfo = tenantData.tenant;
        const updated = saveUnifiedLoginProfile({
          username: tInfo?.username || cleanUser,
          password,
          displayName: tInfo?.displayName || tInfo?.tenantName || cleanUser,
          role: 'tenant',
        });
        setSavedLogins(updated);
        setTenantToken(tenantData.accessToken);
        onSwitchToTenantPortal();
        return;
      }

      // 若子后台账号返回 403（过期 / 停用 / 暂停 / 凭证清零），直接展示精确原因
      if (tenantRes.status === 403) {
        const codeLabel =
          tenantData?.code === 'ERR_TENANT_EXPIRED'
            ? '订阅已到期，请联系平台续费'
            : tenantData?.code === 'ERR_CREDENTIAL_CLEARED'
            ? '账号凭证已清零或待重新开通，请联系总后台'
            : tenantData?.code === 'ERR_TENANT_DISABLED'
            ? '账号已被停用，请联系平台运营'
            : tenantData?.code === 'ERR_TENANT_SUSPENDED'
            ? '账号已被暂停使用，请联系平台运营'
            : '';
        setError(tenantData?.error || codeLabel || '账号状态异常，请联系管理员');
        return;
      }

      setError(tenantData?.error || empData?.error || '账号或密码错误');
    } catch {
      setError('网络请求异常，请确认服务正在运行');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090a0f] flex flex-col justify-between p-6 text-slate-100">
      <header className="max-w-5xl w-full mx-auto flex items-center justify-between gap-4 py-2 border-b border-[#252014] pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-2xl select-none">🦁</span>
          <div className="flex flex-col">
            <span className="text-base font-extrabold tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#f6e090] via-[#d4af37] to-[#aa8214] whitespace-nowrap">
              金狮集团 · 优选传媒
            </span>
            <span className="text-[10px] font-mono tracking-widest text-[#a89972] uppercase whitespace-nowrap">
              GOLDEN LION GROUP · YOUXUAN MEDIA
            </span>
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onSwitchToInstallerPortal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#f6e090] hover:text-white hover:underline whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
            <span>独立安装包 (/installer)</span>
          </button>
          <button
            type="button"
            onClick={onSwitchToStaffPortal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#d4af37]/40 bg-[#16140d] text-[#f6e090] hover:bg-[#252014] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5 text-[#f6e090] shrink-0" />
            <span>员工手机端 (/staff)</span>
            <ArrowRight className="w-3.5 h-3.5 text-[#f6e090] shrink-0" />
          </button>
        </div>
      </header>

      <main className="w-full max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch my-8">
        {/* Left Column: Company Brand Promotion + Software Usage Guide */}
        <section className="lg:col-span-7 bg-[#0e111a] border border-[#d4af37]/30 p-7 flex flex-col justify-between space-y-6 shadow-2xl relative overflow-hidden">
          <div className="space-y-4 relative z-10">
            <div className="text-xs font-mono tracking-widest text-[#d4af37] uppercase">
              GOLDEN LION · YOUXUAN MEDIA
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white leading-snug">
              优选传媒全球公会主播智能采集与分配系统
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              金狮集团旗下优选传媒（Youxuan Media）专为跨国 TikTok LIVE 运营团队打造的一体化招募平台：打通直播广场实时采集、Live Backstage 批量邀约资格查验与手机端经纪人协同跟进全链路，全面提升公会有效建联与转化效率。
            </p>
          </div>

          <div className="space-y-3 pt-4 border-t border-[#222738] relative z-10">
            <div className="text-xs font-bold text-[#f6e090] tracking-wide">
              软件核心功能与标准作业流程
            </div>

            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-7 h-7 bg-[#171b28] border border-[#d4af37]/40 flex items-center justify-center shrink-0 text-[#f6e090]">
                  <Radio className="w-3.5 h-3.5" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-slate-100">
                    01 · 直播广场实时采集与最低金币过滤
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    根据本机代理自动锁定所在国家/地区，实时抓取正在开播的主播用户名与当前金币数，按预设最低金币门槛实时过滤并自动去重入列。
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="w-7 h-7 bg-[#171b28] border border-[#d4af37]/40 flex items-center justify-center shrink-0 text-[#f6e090]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-slate-100">
                    02 · 公会后台满 30 批量查验与邀约分流
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    待查验队列每凑满 30 人自动填入 Live Backstage 邀请页面查验，精准保留「常规邀约」与「进阶」可邀请主播自动写入分配控制台，其余类型自动清理。
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="w-7 h-7 bg-[#171b28] border border-[#d4af37]/40 flex items-center justify-center shrink-0 text-[#f6e090]">
                  <Users className="w-3.5 h-3.5" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-slate-100">
                    03 · 多地区分池分配与员工手机端直达建联
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    管理员按地区/邀约类型查看公共主播池，手动或自动轮询均分给名下员工；员工用手机访问 /staff，一键点击主播 ID 直达 TikTok 建联并实时标记进度。
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#222738] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#a89972] relative z-10">
            <span>金狮集团 · 优选传媒官方出品</span>
            <span className="font-mono">多地区分池 · 权限隔离 · 手机协同</span>
          </div>
        </section>

        {/* Right Column: Clean Admin Login Card */}
        <section className="lg:col-span-5 bg-[#0e111a] border border-[#d4af37]/40 p-7 flex flex-col justify-between space-y-6 shadow-2xl">
          <div className="space-y-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[#f6e090]">
                <Lock className="w-4 h-4 shrink-0 text-[#d4af37]" />
                <h2 className="text-lg font-extrabold tracking-tight text-white">
                  账号密码登录
                </h2>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                输入您的账号与密码后系统自动识别身份，分别进入总管理后台、子后台或员工工作台。
              </p>
            </div>

            {savedLogins.length > 0 && (
              <div className="space-y-1.5 bg-[#121622] border border-[#2a2f42] p-2.5">
                <div className="text-[11px] text-[#a89972]">
                  已保存登录账号（点击一键填充）:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {savedLogins.map((item) => {
                    const active = item.username.toLowerCase() === username.trim().toLowerCase();
                    return (
                      <button
                        key={item.username}
                        type="button"
                        onClick={() => handleSelectSavedLogin(item)}
                        className={`px-2.5 py-1 text-[11px] font-mono border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#d4af37]/20 border-[#d4af37] text-[#f6e090] font-semibold'
                            : 'bg-[#171c2b] border-slate-700 text-slate-300 hover:border-[#d4af37]/60'
                        }`}
                      >
                        {item.displayName && item.displayName !== item.username
                          ? `${item.displayName} (${item.username})`
                          : item.username}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {error && (
              <div className="p-3 bg-rose-950/40 border border-rose-800 text-xs font-medium text-rose-300">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="admin-username" className="block text-xs font-semibold text-[#d4af37]">
                  登录账号
                </label>
                <input
                  id="admin-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="请输入登录账号"
                  className="w-full h-11 px-3.5 text-sm font-mono bg-[#141824] border border-[#333b50] text-[#f6e090] focus:outline-none focus:border-[#d4af37]"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="admin-password" className="block text-xs font-semibold text-[#d4af37]">
                  登录密码
                </label>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入登录密码"
                  className="w-full h-11 px-3.5 text-sm font-mono bg-[#141824] border border-[#333b50] text-[#f6e090] focus:outline-none focus:border-[#d4af37]"
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-emerald-300/90">
                <span>✓ 自动识别身份（总后台 / 子后台 / 员工端）</span>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-11 bg-gradient-to-r from-[#b8860b] via-[#d4af37] to-[#f3e5ab] hover:brightness-110 disabled:opacity-50 text-slate-950 text-xs font-bold transition-all cursor-pointer shadow-lg"
              >
                {loading ? '正在验证身份...' : '登录'}
              </button>
            </form>
          </div>

          <div className="pt-4 border-t border-[#222738] space-y-1.5 text-[11px] text-slate-400 leading-relaxed">
            <div>提示：员工手机浏览器也可直接访问 <span className="font-mono text-[#f6e090]">/mobile</span> 或 <span className="font-mono text-[#f6e090]">/staff</span>。</div>
          </div>
        </section>
      </main>

      <footer className="text-center text-xs text-[#a89972] py-2">
        🦁 金狮集团 · 优选传媒（Youxuan Media）· 主播智能采集与分配管理系统
      </footer>
    </div>
  );
};
