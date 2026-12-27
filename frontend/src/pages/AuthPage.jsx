import ThemePicker from '../components/ThemePicker';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { clearAuthImageCache } from '../utils/authImage';
import { toast } from '../utils/toast';

function Field({ name, label, autoComplete }) {
  return (
    <label className="relative block">
      <input name={name} type={name === 'username' ? 'text' : 'password'} autoComplete={autoComplete}
        placeholder=" " className="peer h-14 w-full rounded border border-black/[.23] dark:border-gray-600 px-[13px] tracking-[.15px] outline-none hover:border-black/85 dark:hover:border-gray-400 focus:border-[#1976d2] focus:ring-1 focus:ring-inset focus:ring-[#1976d2]" />
      <span className="pointer-events-none absolute left-[10px] top-0 -translate-y-1/2 bg-white px-1 text-xs tracking-[.15px] text-black/60 dark:text-gray-400 transition-all peer-placeholder-shown:top-1/2 peer-placeholder-shown:text-base peer-focus:top-0 peer-focus:text-xs peer-focus:text-[#1976d2] dark:peer-focus:text-blue-400">
        {label}
      </span>
    </label>
  );
}

export default function AuthPage({ register = false }) {
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    const form = new FormData(event.currentTarget);
    const username = form.get('username').trim();
    const password = form.get('password');
    if (!username || !password || (register && !form.get('confirmPassword'))) {
      toast.warning(register ? 'Vui lòng nhập đầy đủ thông tin!' : 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu!');
      return;
    }
    if (register && password !== form.get('confirmPassword')) {
      toast.warning('Mật khẩu xác nhận không khớp!');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(register ? '/api/register' : '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(data.message || (register ? 'Đăng ký thất bại!' : 'Đăng nhập thất bại!'));
        return;
      }
      if (register) {
        toast.success('Đăng ký thành công! Bạn có thể đăng nhập ngay bây giờ.');
        navigate('/login');
        return;
      }
      const role = String(data.role || 'user').toLowerCase();
      const name = String(data.username || username).trim();
      localStorage.setItem('token', data.token);
      localStorage.setItem('userRole', role);
      localStorage.setItem('user', JSON.stringify({ username: name, role }));
      clearAuthImageCache();
      toast.success(`Xin chào ${name}! Đang chuyển trang...`);
      navigate(role === 'admin' ? '/overview' : role === 'reviewer' ? '/my-work' : '/labeling');
    } catch (error) {
      console.error('Lỗi kết nối:', error);
      toast.error('Không thể kết nối đến máy chủ!');
    } finally {
      setSubmitting(false);
    }
  }

  const button = register ? 'Đăng Ký Ngay' : 'Đăng Nhập';
  const progress = register ? 'Đang tạo tài khoản...' : 'Đang đăng nhập...';
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f0f2f5] text-black/[.87] dark:bg-gray-950 dark:text-gray-100 py-16" style={{ fontFamily: 'Roboto, Helvetica, Arial, sans-serif' }}>
      <div className="absolute top-4 right-4 rounded-md shadow-sm"><ThemePicker /></div>
      <div className={`animate-scale-in max-w-full rounded bg-white p-8 shadow-[0_3px_3px_-2px_#0003,0_3px_4px_#00000024,0_1px_8px_#0000001f] ${register ? 'w-[350px]' : 'w-80'}`}>
        <h1 className={`mb-6 text-center text-2xl ${register ? 'font-bold text-[#1976d2] dark:text-blue-400' : ''}`}>
          {register ? 'Tạo Tài Khoản' : 'Đăng Nhập'}
        </h1>
        <form onSubmit={submit}>
          <fieldset disabled={submitting} className="grid min-w-0 gap-6">
            <Field name="username" label="Tên đăng nhập" autoComplete="username" />
            <Field name="password" label="Mật khẩu" autoComplete={register ? 'new-password' : 'current-password'} />
            {register && <Field name="confirmPassword" label="Xác nhận mật khẩu" autoComplete="new-password" />}
            <button type="submit" className={`flex items-center justify-center gap-2 rounded bg-[#1976d2] text-sm uppercase leading-[1.75] tracking-[.4px] text-white shadow-md hover:bg-[#1565c0] disabled:opacity-60 ${register ? 'mt-2 py-[9.6px] font-bold' : 'py-1.5 font-medium'}`}>
              {submitting && <Loader2 size={16} className="animate-spin" />}
              {submitting ? progress : button}
            </button>
          </fieldset>
        </form>
        <p className="mt-4 text-center text-sm tracking-[.15px]">
          {register ? 'Đã có tài khoản? ' : 'Chưa có tài khoản? '}
          <Link to={register ? '/login' : '/register'} className="font-bold text-[#1976d2] dark:text-blue-400 hover:underline">
            {register ? 'Đăng nhập tại đây' : 'Đăng ký ngay'}
          </Link>
        </p>
      </div>
    </main>
  );
}
