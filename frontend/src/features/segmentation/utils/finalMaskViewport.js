export const MIN_PREVIEW_SCALE = 0.05;
export const MAX_PREVIEW_SCALE = 32;

const clampScale = (value) => Math.max(MIN_PREVIEW_SCALE, Math.min(MAX_PREVIEW_SCALE, value));

export function fitCamera(imageWidth, imageHeight, paneWidth, paneHeight) {
  if (!imageWidth || !imageHeight || !paneWidth || !paneHeight) {
    return { scale: 1, cx: imageWidth ? imageWidth / 2 : 0, cy: imageHeight ? imageHeight / 2 : 0 };
  }
  return {
    scale: clampScale(Math.min(paneWidth / imageWidth, paneHeight / imageHeight)),
    cx: imageWidth / 2,
    cy: imageHeight / 2
  };
}

export function cameraToTransform(camera, paneWidth, paneHeight) {
  const scale = camera?.scale || 1;
  const cx = camera?.cx ?? 0;
  const cy = camera?.cy ?? 0;
  return {
    x: paneWidth / 2 - cx * scale,
    y: paneHeight / 2 - cy * scale,
    scale
  };
}

export function pointerToImage(pointer, camera, paneWidth, paneHeight) {
  const t = cameraToTransform(camera, paneWidth, paneHeight);
  return {
    x: (pointer.x - t.x) / t.scale,
    y: (pointer.y - t.y) / t.scale
  };
}

export function zoomCameraAt(camera, nextScaleRaw, pointer, paneWidth, paneHeight) {
  const nextScale = clampScale(nextScaleRaw);
  const anchor = pointerToImage(pointer, camera, paneWidth, paneHeight);
  return {
    scale: nextScale,
    cx: anchor.x - (pointer.x - paneWidth / 2) / nextScale,
    cy: anchor.y - (pointer.y - paneHeight / 2) / nextScale
  };
}

export function panCameraBy(camera, dx, dy) {
  const scale = camera?.scale || 1;
  return {
    scale,
    cx: (camera?.cx ?? 0) - dx / scale,
    cy: (camera?.cy ?? 0) - dy / scale
  };
}
