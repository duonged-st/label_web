import { useEffect, useState } from 'react';
import { useAuthImageUrl } from '../utils/authImage';

export default function AuthImage({
  imageId,
  variant = 'original',
  enabled = true,
  alt = '',
  lazy = false,
  className = '',
  style,
  fallback = null,
  ...rest
}) {
  const [container, setContainer] = useState(null);
  const [visible, setVisible] = useState(!lazy);
  const { url, error } = useAuthImageUrl(imageId, enabled && visible, variant);

  useEffect(() => {
    if (!lazy || !container) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      queueMicrotask(() => setVisible(true));
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { rootMargin: '250px' }
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, [lazy, container]);

  if (error && fallback) return fallback;
  return <img ref={lazy ? setContainer : null} src={url || undefined} alt={url ? alt : ''}
    decoding="async" className={className} style={style} {...rest} />;
}
