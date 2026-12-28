import React, { useState, useEffect } from 'react';
import Navigation from '../components/Navigation';
import ChangePasswordDialog from '../components/ChangePasswordDialog';
import { KeyRound, Plus, Trash2, X, Check, Loader2, Shield } from 'lucide-react';
import { toast } from '../utils/toast';

const normalizeProjectId = (value) => {
  const raw = value && typeof value === 'object' && value._id !== undefined ? value._id : value;
  const text = String(raw || '').trim();
  return /^[a-f0-9]{24}$/i.test(text) ? text.toLowerCase() : text;
};

const isSinglePartProject = (project) => {
  if (!project || project.splitPending) return false;
  const imagesPerPart = Number(project.imagesPerPart);
  if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) return false;
  const ratios = Array.isArray(project.splitRatios)
    ? project.splitRatios.map(Number).filter((r) => Number.isInteger(r) && r >= 10 && r <= 100 && r % 10 === 0)
    : [];
  const ratioSum = ratios.reduce((sum, r) => sum + r, 0);
  const effectiveRatios = ratios.length > 0 && ratioSum === 100
    ? ratios
    : (Number(project.splitPercent || 100) >= 100 ? [100] : [Number(project.splitPercent), 100 - Number(project.splitPercent)]);
  return effectiveRatios.length === 1 && effectiveRatios[0] === 100 && Number(project.partSequence || 0) <= 1;
};

const getProjectPartIds = (project) => {
  const partCounts = project?.partCounts;
  if (partCounts && typeof partCounts === 'object') {
    const validKeys = Object.keys(partCounts)
      .filter((key) => key && key !== 'null' && key !== 'undefined')
      .sort((a, b) => Number(a) - Number(b));
    if (validKeys.length > 0) return validKeys;
  }

  const imagesPerPart = Number(project?.imagesPerPart);
  if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) {
    const count = Math.max(1, Number(project?.partSequence || 1));
    return Array.from({ length: count }, (_, idx) => String(idx + 1));
  }

  const ratios = Array.isArray(project?.splitRatios)
    ? project.splitRatios.map(Number).filter((r) => Number.isInteger(r) && r >= 10 && r <= 100 && r % 10 === 0)
    : [];
  const ratioSum = ratios.reduce((sum, r) => sum + r, 0);
  const effectiveRatios = ratios.length > 0 && ratioSum === 100
    ? ratios
    : (Number(project?.splitPercent || 100) >= 100 ? [100] : [Number(project?.splitPercent), 100 - Number(project?.splitPercent)]);
  return effectiveRatios.length <= 1
    ? ['1']
    : Array.from({ length: effectiveRatios.length }, (_, idx) => String(idx + 1));
};

const getUserValidPartsByProject = (user, projects = []) => {
  const projectMap = new Map(projects.map((project) => [normalizeProjectId(project), project]));
  const permissionMap = new Map(
    (Array.isArray(user?.projectPermissions) ? user.projectPermissions : [])
      .map((entry) => [
        normalizeProjectId(entry?.projectId),
        Array.isArray(entry?.partIds) ? entry.partIds.map((partId) => String(partId ?? '').trim()).filter(Boolean) : []
      ])
      .filter(([id]) => Boolean(id))
  );

  const allowedIds = Array.from(new Set(
    (Array.isArray(user?.allowedProjects) ? user.allowedProjects : [])
      .map(normalizeProjectId)
      .filter(Boolean)
  ));

  const result = {};
  for (const projectId of allowedIds) {
    const project = projectMap.get(projectId);
    if (permissionMap.has(projectId)) {
      const partIds = Array.from(new Set(permissionMap.get(projectId)));
      if (partIds.length === 0) continue;
      const partCounts = project?.partCounts;
      const validPartIds = partCounts && typeof partCounts === 'object' && Object.keys(partCounts).length > 0
        ? partIds.filter((partId) => Object.prototype.hasOwnProperty.call(partCounts, partId))
        : partIds;
      if (validPartIds.length > 0) {
        result[projectId] = validPartIds.sort((a, b) => Number(a) - Number(b));
      }
      continue;
    }
    if (project && isSinglePartProject(project)) {
      result[projectId] = ['1'];
    }
  }
  return result;
};

const getEffectiveUserProjectIds = (user, projects = []) => (
  Object.keys(getUserValidPartsByProject(user, projects))
);

const sortPartIds = (partIds = []) => (
  Array.from(new Set(partIds.map(String))).sort((a, b) => Number(a) - Number(b))
);

export default function UserManagement() {
  const [users, setUsers] = useState([]);
  const [projects, setProjects] = useState([]);
  const [isLoading, setIsLoading] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [isAddingNew, setIsAddingNew] = useState(false);

  const [formUsername, setFormUsername] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formRole, setFormRole] = useState('user');
  const [formDatasets, setFormDatasets] = useState([]);
  const [initialDatasets, setInitialDatasets] = useState([]);
  const [confirmedProjectIds, setConfirmedProjectIds] = useState([]);
  const [selectedPartsByProject, setSelectedPartsByProject] = useState({});
  const [initialPartsByProject, setInitialPartsByProject] = useState({});
  const [confirmAllPartsByProject, setConfirmAllPartsByProject] = useState({});
  const [partSelectionError, setPartSelectionError] = useState('');
  const [passwordUser, setPasswordUser] = useState(null);
  const [deletingUserId, setDeletingUserId] = useState(null);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setIsLoading(true);

    try {
      const token = localStorage.getItem('token');

      const headers = { 'Authorization': `Bearer ${token}` };

      const [usersRes, projectsRes] = await Promise.all([
        fetch('/api/users', { headers }),
        fetch('/api/projects', { headers })
      ]);

      if (usersRes.ok) setUsers(await usersRes.json());
      if (projectsRes.ok) setProjects(await projectsRes.json());
    } catch (error) {
      console.error('Lỗi lấy dữ liệu:', error);
    } finally {
      setDeletingUserId(null);
      setIsLoading(false);
    }
  };

  const handleOpenAddModal = () => {
    setIsAddingNew(true);
    setEditingUser(null);
    setFormUsername('');
    setFormPassword('');
    setFormEmail('');
    setFormRole('user');
    setFormDatasets([]);
    setInitialDatasets([]);
    setConfirmedProjectIds([]);
    setSelectedPartsByProject({});
    setInitialPartsByProject({});
    setConfirmAllPartsByProject({});
    setPartSelectionError('');
    setShowModal(true);
  };

  const handleOpenEditModal = (user) => {
    const validPartsMap = getUserValidPartsByProject(user, projects);
    const effectiveIds = Object.keys(validPartsMap);
    setIsAddingNew(false);
    setEditingUser(user);
    setFormUsername(user.username || '');
    setFormEmail(user.email || '');
    setFormRole(String(user.role || 'user').toLowerCase());
    setFormDatasets(effectiveIds);
    setInitialDatasets(effectiveIds);
    setConfirmedProjectIds([]);
    setSelectedPartsByProject(validPartsMap);
    setInitialPartsByProject(validPartsMap);
    setConfirmAllPartsByProject({});
    setPartSelectionError('');
    setShowModal(true);
  };

  const handleCloseModal = () => {
    setFormPassword('');
    setConfirmedProjectIds([]);
    setSelectedPartsByProject({});
    setInitialPartsByProject({});
    setConfirmAllPartsByProject({});
    setPartSelectionError('');
    setShowModal(false);
  };

  const toggleDataset = (projectId) => {
    const normalizedId = normalizeProjectId(projectId);
    setPartSelectionError('');
    const isChecked = formDatasets.some((id) => normalizeProjectId(id) === normalizedId);
    if (isChecked) {
      setFormDatasets((prev) => prev.filter((id) => normalizeProjectId(id) !== normalizedId));
      setConfirmedProjectIds((prev) => prev.filter((id) => normalizeProjectId(id) !== normalizedId));
      setSelectedPartsByProject((prev) => {
        const next = { ...prev };
        delete next[normalizedId];
        return next;
      });
      setConfirmAllPartsByProject((prev) => {
        const next = { ...prev };
        delete next[normalizedId];
        return next;
      });
      return;
    }

    const project = projects.find((p) => normalizeProjectId(p._id) === normalizedId);
    const projectParts = getProjectPartIds(project);
    setFormDatasets((prev) => [...prev, normalizedId]);

    if (projectParts.length > 1) {
      // Do not auto-select any part on multi-part projects; Admin must choose explicitly.
      setSelectedPartsByProject((prev) => ({ ...prev, [normalizedId]: [] }));
      setConfirmAllPartsByProject((prev) => ({ ...prev, [normalizedId]: false }));
      return;
    }

    if (!initialDatasets.includes(normalizedId)) {
      setConfirmedProjectIds((prev) => (prev.includes(normalizedId) ? prev : [...prev, normalizedId]));
    }
  };

  const toggleProjectPart = (projectId, partId) => {
    const normalizedId = normalizeProjectId(projectId);
    const normalizedPart = String(partId);
    setPartSelectionError('');
    setConfirmAllPartsByProject((prev) => ({ ...prev, [normalizedId]: false }));
    setSelectedPartsByProject((prev) => {
      const current = Array.isArray(prev[normalizedId]) ? prev[normalizedId] : [];
      const next = current.includes(normalizedPart)
        ? current.filter((p) => p !== normalizedPart)
        : sortPartIds([...current, normalizedPart]);
      return { ...prev, [normalizedId]: next };
    });
  };

  const toggleConfirmAllParts = (projectId) => {
    const normalizedId = normalizeProjectId(projectId);
    setPartSelectionError('');
    setConfirmAllPartsByProject((prev) => {
      const nextChecked = !prev[normalizedId];
      if (nextChecked) {
        setSelectedPartsByProject((partsPrev) => ({ ...partsPrev, [normalizedId]: [] }));
      }
      return { ...prev, [normalizedId]: nextChecked };
    });
  };

  const handleSave = async () => {
    let toastId = null;
    if (isAddingNew && (!formUsername.trim() || !formPassword.trim())) {
      toast.warning('Vui lòng nhập tên đăng nhập và mật khẩu!');
      return;
    }

    const explicitPermissions = [];
    const confirmAllPartsProjectIds = [];
    const projectMap = new Map(projects.map((p) => [normalizeProjectId(p._id), p]));

    for (const pid of formDatasets) {
      const project = projectMap.get(pid);
      const projectParts = getProjectPartIds(project);
      if (projectParts.length <= 1) continue;

      if (confirmAllPartsByProject[pid]) {
        confirmAllPartsProjectIds.push(pid);
        continue;
      }

      const selectedParts = sortPartIds(selectedPartsByProject[pid] || []);
      if (selectedParts.length === 0) {
        const message = `Vui lòng chọn cụ thể phần được cấp hoặc xác nhận cấp toàn bộ cho dự án "${project?.name || pid}".`;
        setPartSelectionError(message);
        toast.warning(message);
        return;
      }

      const initialParts = sortPartIds(initialPartsByProject[pid] || []);
      const isNewOrChanged = isAddingNew
        || !initialDatasets.includes(pid)
        || selectedParts.join(',') !== initialParts.join(',');
      if (isNewOrChanged) {
        explicitPermissions.push({ projectId: pid, partIds: selectedParts });
      }
    }

    setPartSelectionError('');
    setIsLoading(true);

    try {
      const token = localStorage.getItem('token');

      const headers = { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}` 
      };

      toastId = toast.loading(isAddingNew ? 'Đang tạo tài khoản...' : 'Đang cập nhật người dùng...');
      if (isAddingNew) {
        const payload = {
          username: formUsername,
          password: formPassword,
          email: formEmail,
          role: formRole,
          allowedProjects: formDatasets
        };
        if (explicitPermissions.length > 0) {
          payload.projectPermissions = explicitPermissions;
        }
        if (confirmAllPartsProjectIds.length > 0) {
          payload.confirmAllPartsProjectIds = confirmAllPartsProjectIds;
        }
        const response = await fetch('/api/users', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });

        if (response.ok) {
          toast.update(toastId, { type: 'success', message: 'Thêm người dùng mới thành công!' });
          fetchData();
          handleCloseModal();
        } else {
          const data = await response.json();
          toast.update(toastId, { type: 'error', message: `Lỗi: ${data.message}` });
        }

      } else if (editingUser) {
        const payload = { role: formRole, allowedProjects: formDatasets };
        if (explicitPermissions.length > 0) {
          payload.projectPermissions = explicitPermissions;
        }
        if (confirmedProjectIds.length > 0) {
          payload.confirmedProjectIds = confirmedProjectIds;
        }
        if (confirmAllPartsProjectIds.length > 0) {
          payload.confirmAllPartsProjectIds = confirmAllPartsProjectIds;
        }
        const response = await fetch(`/api/users/${editingUser._id}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify(payload)
        });

        if (response.ok) {
          toast.update(toastId, { type: 'success', message: 'Cập nhật người dùng thành công!' });
          fetchData();
          handleCloseModal();
        } else {
          const data = await response.json();
          toast.update(toastId, { type: 'error', message: `Lỗi: ${data.message}` });
        }
      }
    } catch (error) {
      console.error('Lỗi khi lưu:', error);
      toast.update(toastId, { type: 'error', message: 'Có lỗi xảy ra!' });
    } finally {
      setDeletingUserId(null);
      setIsLoading(false);
    }
  };

  const handleDeleteUser = async (userId) => {
    if (!window.confirm('Bạn có chắc chắn muốn xóa người dùng này khỏi hệ thống? Hành động này không thể hoàn tác!')) return;
    setDeletingUserId(userId);
    const toastId = toast.loading('Đang xóa người dùng...');

    setIsLoading(true);

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/users/${userId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (response.ok) {
        toast.update(toastId, { type: 'success', message: 'Đã xóa người dùng thành công!' });
        fetchData();
      } else {
        const data = await response.json();
        toast.update(toastId, { type: 'error', message: `Lỗi: ${data.message}` });
      }
    } catch (error) {
      console.error('Lỗi xóa user:', error);
      toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến máy chủ!' });
    } finally {
      setDeletingUserId(null);
      setIsLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />

      <main className="min-w-0 flex-1 p-6 animate-fade-in">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Shield className="w-6 h-6 text-blue-600" />
              Quản lý phân quyền người dùng
            </h1>
            <p className="text-sm text-gray-600 mt-1">Chỉ Admin mới có quyền thao tác trên trang này.</p>
          </div>
          <button
            onClick={handleOpenAddModal}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
          >
            <Plus className="w-4 h-4" />
            Thêm người dùng
          </button>
        </div>

        <div className="bg-white border border-gray-200 rounded overflow-x-auto shadow-sm">
          <table className="w-full">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-medium">Tên đăng nhập / Email</th>
                <th className="px-4 py-3 text-left text-sm font-medium">Vai trò</th>
                <th className="px-4 py-3 text-left text-sm font-medium w-1/3">Dự án được phép thao tác</th>
                <th className="px-4 py-3 text-left text-sm font-medium">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && users.length === 0 ? (
                <tr>
                  <td colSpan="4" className="text-center py-10 text-gray-500">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" /> Đang tải dữ liệu...
                  </td>
                </tr>
              ) : users.map((user) => (
                <tr key={user._id} className="border-b border-gray-100 hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-gray-800">{user.username}</div>
                    <div className="text-sm text-gray-500">{user.email || 'Không có email'}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-1 rounded text-xs font-medium ${
                      String(user.role || 'user').toLowerCase() === 'admin' ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-700'
                    }`}>
                      {{ admin: 'Admin', reviewer: 'Reviewer', user: 'User' }[user.role] || 'User'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-600">
                    {(() => {
                      const effectiveIds = new Set(getEffectiveUserProjectIds(user, projects));
                      const activeProjects = (user.allowedProjects || []).filter((p) =>
                        effectiveIds.has(normalizeProjectId(p))
                      );
                      return activeProjects.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {activeProjects.map((p) => (
                            <span key={p._id || p} className="bg-blue-50 text-blue-600 border border-blue-100 px-2 py-0.5 rounded text-xs">
                              {p.name || p}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-gray-400 italic">Chưa được cấp quyền</span>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <button
                        onClick={() => handleOpenEditModal(user)}
                        className="px-3 py-1 text-blue-600 border border-blue-200 hover:bg-blue-50 rounded text-sm transition-colors"
                      >
                        Sửa
                      </button>
                      <button
                        type="button"
                        onClick={() => setPasswordUser(user)}
                        disabled={isLoading}
                        aria-label={`Đổi mật khẩu cho ${user.username}`}
                        className="inline-flex items-center gap-1.5 rounded border border-gray-300 px-2.5 py-1 text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-50"
                      >
                        <KeyRound size={15} /> Đổi mật khẩu
                      </button>
                      <button
                        onClick={() => handleDeleteUser(user._id)}
                        disabled={deletingUserId === user._id}
                        className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                        title="Xóa người dùng"
                      >
                        {deletingUserId === user._id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>

      {passwordUser && <ChangePasswordDialog user={passwordUser} onClose={() => setPasswordUser(null)} />}

      {/* Modal Thêm / Sửa */}
      {showModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-white rounded-lg p-6 w-full max-w-md shadow-xl border border-gray-100 animate-scale-in">
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-gray-100">
              <h2 className="text-xl font-bold text-gray-800">
                {isAddingNew ? 'Thêm người dùng mới' : 'Sửa quyền truy cập'}
              </h2>
              <button onClick={handleCloseModal} className="text-gray-400 hover:text-gray-700 transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              {/* Username */}
              <div>
                <label className="block text-sm font-medium mb-1 text-gray-700">Tên đăng nhập {isAddingNew && '*'}</label>
                <input
                  type="text"
                  value={formUsername}
                  onChange={e => setFormUsername(e.target.value)}
                  disabled={!isAddingNew}
                  className={`w-full px-3 py-2 border rounded focus:border-blue-500 outline-none ${!isAddingNew ? 'bg-gray-100 text-gray-500' : 'bg-white'}`}
                  placeholder="Nhập username"
                />
              </div>

              {/* Password */}
              {isAddingNew && (
                <div>
                  <label className="block text-sm font-medium mb-1 text-gray-700">Mật khẩu *</label>
                  <input
                    type="password"
                    value={formPassword}
                    onChange={e => setFormPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded focus:border-blue-500 outline-none"
                    placeholder="Nhập mật khẩu"
                  />
                </div>
              )}

              {/* Role */}
              <div>
                <label className="block text-sm font-medium mb-1 text-gray-700">Chức vụ hệ thống</label>
                <select
                  value={formRole}
                  onChange={e => setFormRole(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded focus:border-blue-500 outline-none"
                >
                  <option value="user">User (Chỉ thao tác)</option>
                  <option value="reviewer">Reviewer (Duyệt trong phần ảnh được cấp quyền)</option>
                  <option value="admin">Admin (Quản lý toàn quyền)</option>
                </select>
              </div>

              {/* Datasets Checkbox */}
              <div>
                <label className="block text-sm font-medium mb-2 text-gray-700">Dự án được phép thao tác</label>
                {partSelectionError && (
                  <p role="alert" className="mb-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {partSelectionError}
                  </p>
                )}
                <div className="bg-gray-50 border border-gray-200 rounded p-3 max-h-60 overflow-y-auto space-y-2">
                  {projects.length === 0 ? (
                    <p className="text-sm text-gray-500 italic">Chưa có dự án nào trên hệ thống.</p>
                  ) : (
                    projects.map((project) => {
                      const pid = normalizeProjectId(project._id);
                      const isChecked = formDatasets.includes(pid);
                      const projectParts = getProjectPartIds(project);
                      const isMultiPart = projectParts.length > 1;
                      const selectedParts = selectedPartsByProject[pid] || [];
                      const isAllConfirmed = Boolean(confirmAllPartsByProject[pid]);
                      return (
                        <div key={project._id} className="rounded hover:bg-gray-100/60 transition-colors">
                          <label className="flex items-center gap-3 cursor-pointer p-1.5 rounded">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleDataset(project._id)}
                              className="w-4 h-4 text-blue-600 rounded cursor-pointer"
                            />
                            <span className="text-sm text-gray-800">{project.name}</span>
                            {isMultiPart && (
                              <span className="text-xs text-gray-500">({projectParts.length} phần)</span>
                            )}
                          </label>
                          {isChecked && isMultiPart && (
                            <div
                              role="group"
                              aria-label={`Chọn phần cho ${project.name}`}
                              className="ml-7 mb-2 space-y-1.5 rounded border border-gray-200 bg-white p-2"
                            >
                              <div className="flex flex-wrap gap-3">
                                {projectParts.map((partId) => (
                                  <label key={partId} className="flex items-center gap-1.5 cursor-pointer text-xs text-gray-700">
                                    <input
                                      type="checkbox"
                                      checked={isAllConfirmed || selectedParts.includes(partId)}
                                      disabled={isAllConfirmed}
                                      onChange={() => toggleProjectPart(pid, partId)}
                                      className="w-3.5 h-3.5 text-blue-600 rounded cursor-pointer disabled:opacity-60"
                                    />
                                    <span>Phần {partId}</span>
                                  </label>
                                ))}
                              </div>
                              <label className="flex items-center gap-1.5 cursor-pointer text-xs font-medium text-amber-700 pt-1 border-t border-gray-100">
                                <input
                                  type="checkbox"
                                  checked={isAllConfirmed}
                                  onChange={() => toggleConfirmAllParts(pid)}
                                  className="w-3.5 h-3.5 text-amber-600 rounded cursor-pointer"
                                />
                                <span>Xác nhận cấp toàn bộ ({projectParts.length} phần)</span>
                              </label>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-2 pt-4 mt-2 border-t border-gray-100">
                <button
                  onClick={handleCloseModal}
                  className="flex-1 px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded font-medium transition-colors"
                >
                  Hủy
                </button>
                <button
                  onClick={handleSave}
                  disabled={isLoading}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded font-medium disabled:opacity-50 transition-colors"
                >
                  {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {isAddingNew ? 'Lưu người dùng mới' : 'Cập nhật'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
