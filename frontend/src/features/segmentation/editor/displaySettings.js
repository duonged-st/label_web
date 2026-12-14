export const defaultDisplay = { brightness: 0, contrast: 0, gamma: 1, invert: false };

export function imageFilter(settings, gammaId) {
  if (!settings) return 'none';
  const { brightness, contrast, gamma, invert } = settings;
  return [
    brightness && 'brightness(' + (100 + brightness) + '%)',
    contrast && 'contrast(' + (100 + contrast) + '%)',
    gamma !== 1 && 'url(#' + gammaId + ')',
    invert && 'invert(1)'
  ].filter(Boolean).join(' ') || 'none';
}
