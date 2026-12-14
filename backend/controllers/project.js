const express = require('express');
const { verifyAdmin } = require('../middleware/authmiddleware');
const projectService = require('../services/project/projectService');

const router = express.Router();

router.post('/projects', verifyAdmin, async (req, res) => {
  try {
    const newProject = await projectService.createProject(req.body);
    req.audit?.('project_create', { projectId: newProject._id });
    return res.status(201).json({
      message: 'Tạo bộ dữ liệu thành công!',
      project: newProject
    });
  } catch (error) {
    if (!error.status) console.error('Lỗi khi tạo project:', error);
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'Lỗi server' });
  }
});

router.get('/projects', async (req, res) => {
  try {
    const projects = await projectService.listProjects(req.user);
    return res.status(200).json(projects);
  } catch (error) {
    console.error('Lỗi khi lấy danh sách project:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

router.put('/projects/:id', verifyAdmin, async (req, res) => {
  try {
    const { project, permissionsRevoked } = await projectService.updateProject(req.params.id, req.body);
    req.audit?.('project_edit', { projectId: project._id });
    return res.status(200).json({
      message: 'Cập nhật dự án thành công!',
      project,
      permissionsRevoked
    });
  } catch (error) {
    if (!error.status) console.error('Lỗi sửa project:', error);
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'Lỗi server' });
  }
});

router.put('/projects/:id/access', verifyAdmin, async (req, res) => {
  try {
    const { user, auditPayload } = await projectService.updateProjectAccess(req.params.id, req.body);
    req.audit?.('access', auditPayload);
    return res.status(200).json({
      message: 'Đã cập nhật quyền theo phần thành công!',
      user
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi cập nhật quyền dự án:', error);
    return res.status(500).json({ message: 'Lỗi server khi cập nhật quyền dự án' });
  }
});

router.delete('/projects/:id', verifyAdmin, async (req, res) => {
  try {
    const { deletedCount, failedCount } = await projectService.deleteProject(req.params.id);
    if (failedCount > 0) {
      return res.status(500).json({
        message: `Đã xóa ${deletedCount} ảnh, còn ${failedCount} ảnh chưa xóa được. Dự án được giữ lại để thử lại.`,
        deletedImages: deletedCount,
        failedCount
      });
    }
    req.audit?.('project_delete', { projectId: req.params.id, count: deletedCount });
    return res.status(200).json({
      message: 'Đã xóa dự án, ảnh trên MinIO và dữ liệu liên quan thành công!',
      deletedImages: deletedCount
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi xóa project:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

module.exports = router;
