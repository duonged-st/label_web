import { useEffect, useState } from 'react';

export function useHtmlImage(url) {
  const [loaded, setLoaded] = useState({ url: '', element: null });

  useEffect(() => {
    if (!url) return undefined;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) setLoaded({ url, element: img });
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);

  return url && loaded.url === url ? loaded.element : null;
}
