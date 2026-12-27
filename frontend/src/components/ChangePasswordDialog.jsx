import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, Loader2, X } from 'lucide-react';
import { requestJson } from '../utils/api';
import { clearAuthImageCache } from '../utils/authImage';
import { toast } from '../utils/toast';

export default function ChangePasswordDialog({ user, onClose }) {
  const dialog = useRef(null);
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const currentPassword = form.get('currentPassword');
    const newPassword = form.get('newPassword');
    if (!newPassword.trim() || newPassword.length < 8) {
      setError('Mật khẩu mới phải có ít nhất 8 ký tự và không được chỉ gồm khoảng trắng.');
      return;
    }
    if (new TextEncoder().encode(newPassword).length > 72) {
      setError('Mật khẩu mới không được vượt quá 72 byte UTF-8.');
      return;
    }
    if (newPassword !== form.get('confirmPassword')) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }

    setError('');
    setSaving(true);
    try {
      const result = await requestJson('/users/' + user._id + '/password', {
        method: 'PUT', body: JSON.stringify({ currentPassword, newPassword })
      });
      onClose();
      toast.success(result.message);
      if (result.self) {
        localStorage.removeItem('token');
        localStorage.removeItem('userRole');
        localStorage.removeItem('user');
        clearAuthImageCache();
        navigate('/login', { replace: true });
      }
    } catch (err) {
      setError(err.status ? err.message : 'Mất kết nối. Hãy kiểm tra lại trước khi thử lần nữa.');
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="password-title" aria-describedby="password-info"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-200 bg-white p-6 text-gray-900 shadow-xl backdrop:bg-black/60">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 id="password-title" className="flex items-center gap-2 text-xl font-bold">
          <KeyRound size={20} className="text-blue-600" /> Đổi mật khẩu
        </h2>
        <button type="button" aria-label="Đóng" disabled={saving} onClick={onClose} className="rounded p-1 text-gray-500 hover:bg-gray-100">
          <X size={20} />
        </button>
      </header>
      <p id="password-info" className="mb-5 break-words text-sm text-gray-600">
        Tài khoản <strong className="text-gray-900">{user.username}</strong> sẽ cần đăng nhập lại trên tất cả thiết bị.
      </p>
      <form onSubmit={submit} onInput={() => setError('')} className="space-y-4">
        {[
          ['currentPassword', 'Mật khẩu hiện tại của bạn (Admin)'],
          ['newPassword', 'Mật khẩu mới'],
          ['confirmPassword', 'Xác nhận mật khẩu mới']
        ].map(([name, label]) => (
          <div key={name}>
            <label className="mb-1 block text-sm font-medium" htmlFor={name}>{label}</label>
            <input type="password" required id={name} name={name} readOnly={saving}
              autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'}
              aria-describedby={name === 'newPassword' ? 'password-hint' : undefined}
              className="w-full rounded-md border border-gray-300 px-3 py-2 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
            {name === 'newPassword' && <p id="password-hint" className="mt-1 text-xs text-gray-500">Ít nhất 8 ký tự, tối đa 72 byte UTF-8.</p>}
          </div>
        ))}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-gray-200 pt-4 text-sm font-medium">
          <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-gray-300 px-4 py-2 hover:bg-gray-100">Hủy</button>
          <button type="submit" disabled={saving} className="flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50">
            {saving && <Loader2 size={16} className="animate-spin" />} {saving ? 'Đang lưu…' : 'Lưu mật khẩu'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
