import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { postActivity, reportIssue } from '../utils/activity';

export function ActivityMonitor() {
  const { pathname } = useLocation();
  const signedIn = pathname !== '/login' && pathname !== '/register' && Boolean(localStorage.getItem('token'));

  useEffect(() => {
    if (!signedIn) return;
    let timer;
    const beat = () => {
      if (!document.hidden) postActivity('activity/heartbeat', {});
    };
    const visibility = () => {
      clearInterval(timer);
      if (!document.hidden) {
        beat();
        timer = setInterval(beat, 60000);
      }
    };
    const leave = () => postActivity('auth-activity', { event: 'BROWSER_CLOSE' }, true);
    const error = event => {
      if (event.target instanceof HTMLImageElement) reportIssue('image');
      else if (event instanceof ErrorEvent) reportIssue('script', event);
    };
    const rejected = event => {
      if (event.reason?.name !== 'AbortError') reportIssue('promise');
    };
    const start = setTimeout(visibility, 0);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    window.addEventListener('error', error, true);
    window.addEventListener('unhandledrejection', rejected);
    return () => {
      clearTimeout(start);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('error', error, true);
      window.removeEventListener('unhandledrejection', rejected);
    };
  }, [signedIn]);
  return null;
}
