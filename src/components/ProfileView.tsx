import React, { useRef, useState } from 'react';
import { Camera, CheckCircle2, AlertCircle, Save, User } from 'lucide-react';
import type { AuthUser } from '../dispatchTypes';
import { apiFetch } from '../authClient';

interface ProfileViewProps {
  user: AuthUser;
  isMasterEdition: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onNotify: (msg: string) => void;
}

const ALLOWED_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_SIZE_BYTES = 2 * 1024 * 1024;

export function ProfileView({
  user,
  isMasterEdition,
  onUserUpdated,
  onNotify,
}: ProfileViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [avatarUrl, setAvatarUrl] = useState(user.avatarUrl || '');
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const initials = (displayName || user.username || 'U').trim().slice(0, 1).toUpperCase();

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const clean = displayName.trim();
    if (!clean) {
      setFeedback({ type: 'error', text: '昵称不能为空' });
      return;
    }
    if (clean.length > 32) {
      setFeedback({ type: 'error', text: '昵称长度不能超过 32 个字符' });
      return;
    }
    if (!isMasterEdition) {
      const nextUser: AuthUser = { ...user, displayName: clean, avatarUrl };
      onUserUpdated(nextUser);
      setFeedback({ type: 'success', text: '已更新当前会话显示昵称（独立采集端无账号库）' });
      onNotify('昵称已更新');
      return;
    }

    setSavingName(true);
    try {
      const res = await apiFetch('/api/auth/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.user) {
        throw new Error(data.error || '保存昵称失败');
      }
      onUserUpdated(data.user as AuthUser);
      setDisplayName(data.user.displayName);
      setFeedback({ type: 'success', text: '昵称保存成功' });
      onNotify('个人昵称已保存');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存失败，请重试';
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSavingName(false);
    }
  };

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);

    if (!ALLOWED_MIMES.includes(file.type)) {
      setFeedback({ type: 'error', text: '仅支持 PNG、JPG、WEBP 或 GIF 格式的图片' });
      return;
    }
    if (file.size <= 0 || file.size > MAX_SIZE_BYTES) {
      setFeedback({ type: 'error', text: '头像文件大小不能超过 2MB' });
      return;
    }
    if (!isMasterEdition) {
      setFeedback({ type: 'error', text: '独立采集端未启用账号数据库，请在总后台登录使用头像上传' });
      return;
    }

    setUploadingAvatar(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片文件失败'));
        reader.readAsDataURL(file);
      });

      const res = await apiFetch('/api/auth/me/avatar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          dataUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.user) {
        throw new Error(data.error || '头像上传失败');
      }
      setAvatarUrl(data.avatarUrl || data.user.avatarUrl || '');
      onUserUpdated(data.user as AuthUser);
      setFeedback({ type: 'success', text: '头像上传并保存成功（已存入可写数据目录）' });
      onNotify('头像已更新');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '头像上传失败，请重试';
      setFeedback({ type: 'error', text: msg });
    } finally {
      setUploadingAvatar(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-6 py-8">
      <div className="mb-6">
        <h1 className="text-lg font-semibold text-slate-900">个人资料</h1>
        <p className="text-xs text-slate-500 mt-1">
          修改当前账号的显示昵称与头像。头像文件安全保存在系统可写数据目录中，升级或卸载默认不会覆盖。
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
        {/* 头像预览与上传 */}
        <div className="flex items-center gap-5 pb-5 border-b border-slate-100">
          <div className="relative w-20 h-20 rounded-full overflow-hidden border border-slate-200 bg-slate-100 flex items-center justify-center shrink-0">
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt="用户头像"
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="text-2xl font-semibold text-slate-500">{initials}</span>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium text-slate-900">头像设置</div>
            <p className="text-xs text-slate-500">
              支持 PNG、JPG、WEBP、GIF 格式，文件大小不超过 2MB。
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleAvatarSelected}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadingAvatar}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              {uploadingAvatar ? '上传中...' : '上传新头像'}
            </button>
          </div>
        </div>

        {/* 账号与昵称表单 */}
        <form onSubmit={handleSaveNickname} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              当前登录账号
            </label>
            <div className="flex items-center gap-2 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-700">
              <User className="w-4 h-4 text-slate-400 shrink-0" />
              <span className="font-mono">{user.username}</span>
              <span className="ml-auto text-xs text-slate-500">
                {user.role === 'admin' ? '总管理员' : '员工账号'}
              </span>
            </div>
          </div>

          <div>
            <label
              htmlFor="profile-nickname-input"
              className="block text-xs font-medium text-slate-600 mb-1.5"
            >
              显示昵称
            </label>
            <input
              id="profile-nickname-input"
              type="text"
              maxLength={32}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="请输入昵称（最多 32 个字符）"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-500"
            />
          </div>

          {feedback && (
            <div
              role="alert"
              className={`flex items-center gap-2 px-3 py-2 text-xs rounded-md border ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={savingName}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {savingName ? '保存中...' : '保存资料'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
