import { useTheme } from './utils/theme';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import AuthPage from './pages/AuthPage';
import Dashboard from './pages/Dashboard';
import ProtectedRoutes from './components/ProtectedRoutes';
import ProjectManagement from './pages/ProjectManagement';
import LabelManagement from './pages/LabelManagement';
import ImageManagement from './pages/ImageManagement';
import UserManagement from './pages/UserManagement';
import Labeling from './pages/Labeling';
import Statistics from './pages/Statistics';
import UserLabelingDetail from './pages/UserLabelingDetail';
import ModelManagement from './pages/ModelManagement';
import SegmentationReview from './pages/SegmentationReview';
import { Toaster } from 'sonner';
import { PageTitle } from './components/Navigation';
import { lazy, Suspense } from 'react';
import { ActivityMonitor } from './components/ActivityMonitor';
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const Workspace = lazy(() => import('./pages/Workspace'));
function ThemeToaster() {
  const theme = useTheme(state => state.resolved);
  return <Toaster theme={theme} position="top-right" richColors closeButton visibleToasts={5} />;
}

function App() {
  return (
    <Router>
      <PageTitle />
      <ActivityMonitor />
      <ThemeToaster />
      <Routes>
        {/* Mặc định vào web là hiện trang Login */}
        <Route path="/" element={<Navigate to="/login" />} />
        <Route path="/login" element={<AuthPage key="login" />} />
        <Route path="/register" element={<AuthPage key="register" register />} />
        <Route element={<ProtectedRoutes />}>
          {['/overview', '/projects/:projectId', '/my-work'].map(path => (
            <Route key={path} path={path} element={<Suspense fallback={<p className="p-6">Đang tải…</p>}><Workspace key={path} personal={path === '/my-work'} /></Suspense>} />
          ))}
          <Route path="/labeling" element={<Labeling />} />
          <Route path="/image-management" element={<ImageManagement />} />
        </Route>
        <Route element={<ProtectedRoutes reviewOnly />}>
          <Route path="/segmentation-review" element={<SegmentationReview />} />
        </Route>
        <Route element={<ProtectedRoutes adminOnly />}>
          <Route path="/activity" element={<Suspense fallback={<p className="p-6">Đang tải nhật ký…</p>}><ActivityPage /></Suspense>} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/project-management" element={<ProjectManagement />} />
          <Route path="/label-management" element={<LabelManagement />} />
          <Route path="/user-management" element={<UserManagement />} />
          <Route path="/statistics" element={<Statistics />} />
          <Route path="/model-management" element={<ModelManagement />} />
          <Route path="/user-labeling-detail/:userId" element={<UserLabelingDetail />} />
        </Route>
      </Routes>
    </Router>
  );
}
export default App;
