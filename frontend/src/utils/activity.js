// Never send a raw URL, error message/stack, authorization data or request body as telemetry.
const pages = new Set(['labeling', 'segmentation-review', 'overview', 'my-work', 'projects', 'image-management',
  'dashboard', 'label-management', 'project-management', 'model-management', 'user-management', 'statistics', 'activity']);
const lastReport = new Map();

export function postActivity(path, data, keepalive = false) {
  const token = localStorage.getItem('token');
  if (!token) return;
  void fetch('/api/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data), keepalive
  }).catch(() => {});
}

export function reportIssue(issue, event) {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  if (now - (lastReport.get(issue) || 0) < 10000) return;
  lastReport.set(issue, now);
  const path = window.location.pathname.split('/')[1];
  postActivity('activity/errors', {
    issue, page: pages.has(path) ? path : 'other',
    line: event?.lineno, column: event?.colno
  });
}
