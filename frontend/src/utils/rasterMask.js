export const MAX_RASTER_RUNS = 60000;

// Include image pixels whose centres lie within the drawn Box.
export function pixelBox(box) {
  const x = Math.max(0, Math.ceil(box.x - 0.5)), y = Math.max(0, Math.ceil(box.y - 0.5));
  return {
    x, y,
    width: Math.ceil(box.x + box.width - 0.5) - x,
    height: Math.ceil(box.y + box.height - 0.5) - y
  };
}

// Each pair stores the row-major start and horizontal length in the source Box.
export function forEachRasterRun(shape, visit) {
  const { box, runs, gridWidth = box.width, scale = 1 } = shape;
  for (let i = 0; i < runs.length; i += 2) {
    const start = runs[i];
    visit(box.x + (start % gridWidth) * scale,
      box.y + Math.floor(start / gridWidth) * scale, runs[i + 1] * scale, scale);
  }
}
