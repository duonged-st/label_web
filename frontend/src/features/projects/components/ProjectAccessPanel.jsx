import { Users } from 'lucide-react';
import { formatPermissionSummary } from '../utils/projectSplit';

const ROLE_LABELS = { admin: 'Admin', reviewer: 'Reviewer', user: 'User' };

export default function ProjectAccessPanel({
  selectedProject,
  users,
  selectedUserId,
  selectedUser,
  savedParts,
  selectedPartIds,
  isSavingAccess,
  isSavingSplit,
  onSelectUserId,
  onTogglePart,
  onSaveAccess
}) {
  return (
    <>
      <div className="bg-white border border-gray-200 rounded p-4">
        <div className="flex items-center gap-2 mb-4">
          <Users className="w-5 h-5 text-blue-600" />
          <h2 className="font-bold">Phân quyền user theo phần</h2>
        </div>

        {!selectedProject ? (
          <p className="text-sm text-gray-500 italic">Chọn một dự án trước.</p>
        ) : users.length === 0 ? (
          <p className="text-sm text-gray-500 italic">Chưa có user nào.</p>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium mb-2 text-gray-700">Chọn user</label>
              <select
                value={selectedUserId}
                onChange={(event) => onSelectUserId(event.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
              >
                {users.map((user) => (
                  <option key={user._id} value={user._id}>
                    {user.username} - {ROLE_LABELS[user.role] || 'User'}
                  </option>
                ))}
              </select>
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-sm font-medium mb-2 text-gray-700">Các phần có thể cấp theo cấu hình đã lưu</div>
              {savedParts.length === 0 ? (
                <p className="text-sm text-gray-500 italic">Dự án này chưa có phần hợp lệ để cấp quyền.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {savedParts.map((part) => (
                    <label
                      key={part.partId}
                      className={`flex items-center gap-2 p-2 rounded border cursor-pointer transition-colors ${
                        selectedPartIds.includes(part.partId)
                          ? 'border-blue-500 bg-blue-50'
                          : 'border-gray-200 bg-white hover:bg-gray-100'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selectedPartIds.includes(part.partId)}
                        onChange={() => onTogglePart(part.partId)}
                        className="w-4 h-4"
                      />
                      <span className="text-sm text-gray-700">
                        {part.label} ({part.count} ảnh)
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded p-3 text-sm">
              <div className="font-medium text-gray-700 mb-1">Quyền hiện tại</div>
              <div className="text-gray-600">{formatPermissionSummary(selectedUser, selectedProject, savedParts)}</div>
            </div>

            {selectedProject.splitPending && (
              <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                Cần lưu lại cấu hình chia phần ở mục trên trước khi cấp hoặc cập nhật quyền người dùng.
              </div>
            )}

            <div className="flex justify-end">
              <button
                onClick={onSaveAccess}
                disabled={isSavingAccess || isSavingSplit || !savedParts.length || Boolean(selectedProject.splitPending)}
                className="px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-50"
              >
                {isSavingAccess ? 'Đang lưu...' : 'Lưu quyền user'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded p-4">
        <h2 className="font-bold mb-3">Tổng hợp quyền user theo dự án hiện tại</h2>
        {!selectedProject ? (
          <p className="text-sm text-gray-500 italic">Chọn một dự án để xem.</p>
        ) : users.length === 0 ? (
          <p className="text-sm text-gray-500 italic">Chưa có user nào.</p>
        ) : (
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {users.map((user) => (
              <div key={user._id} className="flex justify-between items-center p-3 border border-gray-200 rounded">
                <div>
                  <div className="font-medium text-gray-800">{user.username}</div>
                  <div className="text-xs text-gray-500">{user.email || 'Không có email'}</div>
                </div>
                <div className="text-right text-sm text-gray-600 max-w-xs">
                  {formatPermissionSummary(user, selectedProject, savedParts)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
