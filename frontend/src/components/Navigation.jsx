import ThemePicker from './ThemePicker';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Images, Users, Tag, LogOut, BarChart3, Menu, X, Tags, Folders, BrainCircuit, ScanSearch, ClipboardList, Upload, History, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clearAuthImageCache } from '../utils/authImage';
import { toast } from '../utils/toast';

const menuItems = [
  { icon: LayoutDashboard, label: 'Tổng quan', path: '/overview' },
  { icon: ClipboardList, label: 'Công việc của tôi', path: '/my-work' },
  { icon: Upload, label: 'Upload ảnh', path: '/dashboard', adminOnly: true },
  { icon: Images, label: 'Quản lý ảnh', path: '/image-management' },
  { icon: Tag, label: 'Gán nhãn', path: '/labeling' },
  { icon: ScanSearch, label: 'Duyệt Segmentation', path: '/segmentation-review', reviewOnly: true },
  { icon: Tags, label: 'Quản lý nhãn', path: '/label-management', adminOnly: true },
  { icon: Folders, label: 'Quản lý dự án', path: '/project-management', adminOnly: true },
  { icon: BrainCircuit, label: 'Quản lý model', path: '/model-management', adminOnly: true },
  { icon: Users, label: 'Quản lý người dùng', path: '/user-management', adminOnly: true },
  { icon: History, label: 'Nhật ký hoạt động', path: '/activity', adminOnly: true },
  { icon: BarChart3, label: 'Thống kê', path: '/statistics', adminOnly: true },
];

const titleRoutes = [
  { path: '/projects/:projectId', label: 'Không gian dự án' },
  ...menuItems,
  { path: '/login', label: 'Đăng nhập' },
  { path: '/register', label: 'Đăng ký' },
  { path: '/user-labeling-detail/:userId', label: 'Chi tiết gán nhãn' },
];

export function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    const page = titleRoutes.find(({ path }) => matchPath(path, pathname));
    const site = 'Web gán nhãn dữ liệu';
    document.title = page ? `${page.label} | ${site}` : site;
  }, [pathname]);
  return null;
}

const sidebarKey = 'labelweb:sidebar:hidden';

export default function Navigation({ compact: initiallyCompact = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [preference, setPreference] = useState(() => sessionStorage.getItem(sidebarKey));
  const compact = preference === null ? initiallyCompact : preference === '1';
  const toggleSidebar = () => {
    const next = compact ? '0' : '1';
    setPreference(next);
    sessionStorage.setItem(sidebarKey, next);
  };
  const toggleLabel = compact ? 'Mở rộng menu chính' : 'Thu gọn menu chính';
  const handleLogout = async () => {
    const token = localStorage.getItem('token');
    let confirmed = !token;
    if (token) {
      try {
        const response = await fetch('/api/auth-activity', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            event: 'LOGOUT_CLICK',
            reason: 'manual_logout'
          })
        });
        confirmed = response.ok || [401, 403].includes(response.status);
      } catch (error) {
        console.error('Không gửi được log đăng xuất:', error);
      }
    }

    if (token !== localStorage.getItem('token')) return;
    localStorage.removeItem('token');
    localStorage.removeItem('userRole');
    localStorage.removeItem('user'); 
    clearAuthImageCache();
    if (confirmed) toast.info('Đã đăng xuất.');
    else toast.warning('Đã thoát trên máy này. Chưa xác nhận được việc thu hồi phiên trên máy chủ.');
    navigate('/login');
  };

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [userInfo] = useState(() => {
    const userStr = localStorage.getItem('user');
    if (userStr) {
      try {
        return JSON.parse(userStr); 
      } catch (error) {
        console.error("Lỗi đọc thông tin user", error);
      }
    }
    return { username: '', role: '' };
  });
  const currentRole = String(userInfo.role || localStorage.getItem('userRole') || '').toLowerCase();

  return (
    <>
      <button
        onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        aria-label="Menu chính"
        aria-expanded={isMobileMenuOpen}
        aria-controls="main-sidebar"
        className={`lg:hidden fixed ${initiallyCompact ? 'top-1 left-1' : 'top-4 left-4'} z-50 p-2 bg-blue-600 text-white rounded`}
      >
        {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
      </button>

      <div className="contents lg:block lg:sticky top-0 h-screen shrink-0 z-40">
        <button
          type="button"
          aria-controls="main-sidebar"
          aria-expanded={!compact}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={toggleSidebar}
          className={`absolute hidden lg:flex z-50 items-center justify-center border border-gray-200 bg-white text-gray-600 shadow-sm hover:bg-blue-50 hover:text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500 ${
              compact ? '-right-3 top-2 w-6 h-6 rounded-full' : 'right-3 top-3 w-7 h-7 rounded-md'
          }`}
        >
          {compact ? <ChevronRight size={17}/> : <ChevronLeft size={17}/>}
        </button>
        <aside
        id="main-sidebar"
        className={`fixed lg:static top-0 left-0 h-screen w-64 ${compact ? 'lg:w-16' : ''} bg-white border-r border-gray-200 flex flex-col transition-transform duration-300 z-40 ${
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className={`p-4 ${compact ? 'lg:p-2' : ''} border-b border-gray-200 text-center`}>
          <img src="/logo-icon-transparent.png" alt="Logo" className={`mx-auto mb-2 w-12 h-12 ${compact ? 'lg:mb-0' : ''}`} />
          <h1 className={`text-xs text-gray-800 ${compact ? 'lg:sr-only' : ''}`}> Web gán nhãn dữ liệu</h1>
        </div>
        <nav className="flex-1 overflow-y-auto p-2">
          {menuItems.map((item, index) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.path || (item.path === '/overview' && location.pathname.startsWith('/projects/'));
            if (item.adminOnly && currentRole !== 'admin') return null;
            if (item.reviewOnly && !['admin', 'reviewer'].includes(currentRole)) return null;
            return (
              <Link
                key={`${item.label}-${index}`}
                to={item.path}
                title={compact ? item.label : undefined}
                onClick={() => setIsMobileMenuOpen(false)}
                className={`flex items-center gap-3 px-3 py-2 rounded-md mb-1 text-sm font-medium transition-all duration-150 ${
                  isActive
                    ? 'bg-blue-100 text-blue-700'
                    : 'text-gray-700 hover:bg-gray-100'
                }`}>
                <Icon className="w-5 h-5" />
                <span className={compact ? 'lg:sr-only' : ''}>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-2"><ThemePicker compact={compact} /></div>
        <div className={`p-4 border-t border-gray-200 bg-gray-50 ${compact ? 'lg:p-2' : ''}`}>
          <div className={`flex items-center justify-between gap-2 ${compact ? 'lg:flex-col' : ''}`}>
            <div className="flex items-center gap-3 overflow-hidden">
              <div title={userInfo.username} className={`${compact ? 'lg:w-8 lg:h-8 lg:bg-slate-500' : ''} text-white rounded-full flex-shrink-0 flex items-center justify-center font-bold`}>
                {userInfo.username.charAt(0).toUpperCase()}
              </div>
              <div className={`text-sm overflow-hidden ${compact ? 'lg:sr-only' : ''}`}>
                <div className="font-bold text-gray-800 truncate">{userInfo.username}</div>
                <div className="text-xs text-gray-500 uppercase tracking-wide">{userInfo.role}</div>
              </div>
            </div>        

            <button
              onClick={handleLogout}
              className="p-2 text-gray-500 hover:text-red-600 hover:bg-red-50 rounded transition-colors flex-shrink-0"
              title="Đăng xuất"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </div>
        </aside>
      </div>

      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-30 lg:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
    </>
  );
}
