export function filterDisagreementRegions(regions, { enabled = false, minAreaPx = 0 } = {}) {
  if (!Array.isArray(regions)) return { regions: [], hiddenCount: 0 };
  const threshold = Number(minAreaPx);
  if (!enabled || !Number.isFinite(threshold) || threshold <= 0) {
    return { regions, hiddenCount: 0 };
  }
  const filtered = regions.filter((region) => (region.fullArea ?? region.area ?? 0) >= threshold);
  return { regions: filtered, hiddenCount: regions.length - filtered.length };
}

// Only the working-resolution review rasters are read here. Never mutate the source masks.
export function analyzeAgreement(rasters, classId, width, height, fullWidth, fullHeight) {
  const n = rasters.length;
  const areas = new Uint32Array(n);
  const overlap = new Uint32Array(n * n);
  const voters = new Uint32Array(n);
  const tags = new Uint8Array(width * height);
  let disputed = 0;
  let unionPixels = 0;
  for (let p = 0; p < tags.length; p++) {
    let count = 0;
    let other = false;
    for (let i = 0; i < n; i++) {
      const value = rasters[i][p];
      if (value !== classId) {
        if (value) other = true;
        continue;
      }
      areas[i]++;
      for (let j = 0; j < count; j++) overlap[i * n + voters[j]]++;
      voters[count++] = i;
    }
    if (!count) continue;
    unionPixels += 1;
    if (count === n) tags[p] = 1;
    else {
      tags[p] = other ? 4 : count === 1 ? 2 : 3;
      disputed++;
    }
  }
  const disputedPixels = disputed;
  const disagreementRatio = unionPixels > 0 ? disputedPixels / unionPixels : null;
  const areaScale = (fullWidth / width) * (fullHeight / height);

  let dice = 0, iou = 0, pairs = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      const sum = areas[i] + areas[j];
      if (!sum) continue; // Both raters left this label empty.
      const intersection = overlap[i * n + j];
      dice += 2 * intersection / sum;
      iou += intersection / (sum - intersection);
      pairs++;
    }
  }

  // Flood-fill eight-connected differences. Keep only the largest boxes for the sidebar.
  const queue = new Uint32Array(disputed);
  const regions = [];
  let total = 0;
  for (let p = 0; p < tags.length && disputed; p++) {
    if (tags[p] < 2) continue;
    let left = width, right = 0, top = height, bottom = 0;
    let adjacent = false, tag = tags[p], tail = 1;
    queue[0] = p;
    tags[p] = 0;
    for (let head = 0; head < tail; head++) {
      const idx = queue[head];
      const x = idx % width, y = Math.floor(idx / width);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      for (let yy = Math.max(y - 1, 0); yy <= Math.min(y + 1, height - 1); yy++) {
        for (let xx = Math.max(x - 1, 0); xx <= Math.min(x + 1, width - 1); xx++) {
          const i = yy * width + xx;
          if (tags[i] === 1) adjacent = true;
          if (tags[i] < 2) continue;
          tag = Math.max(tag, tags[i]);
          queue[tail++] = i;
          tags[i] = 0;
        }
      }
    }
    total++;
    disputed -= tail;
    if (regions.length === 30 && tail <= regions[29].area) continue;
    regions.push({
      area: tail,
      fullArea: Math.round(tail * areaScale),
      areaRatio: unionPixels > 0 ? tail / unionPixels : 0,
      label: tag === 4 ? 'Khác nhãn' : adjacent ? 'Khác đường viền' : tag === 2 ? 'Chỉ một người tô' : 'Vùng tách rời',
      x: left * fullWidth / width, y: top * fullHeight / height,
      width: (right - left + 1) * fullWidth / width, height: (bottom - top + 1) * fullHeight / height
    });
    regions.sort((a, b) => b.area - a.area);
    if (regions.length > 30) regions.pop();
  }

  return {
    total,
    regions,
    pairs,
    dice: pairs ? dice / pairs : null,
    iou: pairs ? iou / pairs : null,
    scaled: width !== fullWidth || height !== fullHeight,
    disputedPixels,
    unionPixels,
    disagreementRatio
  };
}

export function analyzeAllClassesAgreement(rasters, width, height, fullWidth, fullHeight) {
  const n = rasters.length;
  const pixelCount = width * height;
  const tags = new Uint8Array(pixelCount);
  let disputed = 0;
  let unionPixels = 0;

  if (n >= 2) {
    for (let p = 0; p < pixelCount; p++) {
      const first = rasters[0][p];
      let allEqual = true;
      let paintedCount = first ? 1 : 0;
      let firstNonZero = first;
      let multiClass = false;

      for (let i = 1; i < n; i++) {
        const value = rasters[i][p];
        if (value !== first) allEqual = false;
        if (!value) continue;
        paintedCount += 1;
        if (!firstNonZero) firstNonZero = value;
        else if (value !== firstNonZero) multiClass = true;
      }

      if (paintedCount > 0) unionPixels += 1;
      if (allEqual) {
        if (first) tags[p] = 1;
        continue;
      }
      tags[p] = multiClass ? 4 : paintedCount === 1 ? 2 : 3;
      disputed += 1;
    }
  }
  const disputedPixels = disputed;
  const disagreementRatio = unionPixels > 0 ? disputedPixels / unionPixels : null;
  const areaScale = (fullWidth / width) * (fullHeight / height);

  // Single 8-connected flood-fill across all disputed pixels guarantees zero double-counting across labels.
  const queue = new Uint32Array(disputed);
  const regions = [];
  let total = 0;
  for (let p = 0; p < pixelCount && disputed; p++) {
    if (tags[p] < 2) continue;
    let left = width, right = 0, top = height, bottom = 0;
    let adjacent = false, tag = tags[p], tail = 1;
    const classSet = new Set();
    queue[0] = p;
    tags[p] = 0;

    for (let head = 0; head < tail; head++) {
      const idx = queue[head];
      for (let i = 0; i < n; i++) {
        const cid = rasters[i][idx];
        if (cid) classSet.add(cid);
      }
      const x = idx % width, y = Math.floor(idx / width);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      for (let yy = Math.max(y - 1, 0); yy <= Math.min(y + 1, height - 1); yy++) {
        for (let xx = Math.max(x - 1, 0); xx <= Math.min(x + 1, width - 1); xx++) {
          const i = yy * width + xx;
          if (tags[i] === 1) adjacent = true;
          if (tags[i] < 2) continue;
          tag = Math.max(tag, tags[i]);
          queue[tail++] = i;
          tags[i] = 0;
        }
      }
    }

    total += 1;
    disputed -= tail;
    if (regions.length === 30 && tail <= regions[29].area) continue;
    regions.push({
      area: tail,
      fullArea: Math.round(tail * areaScale),
      areaRatio: unionPixels > 0 ? tail / unionPixels : 0,
      classIds: Array.from(classSet).sort((a, b) => a - b),
      label: tag === 4 ? 'Khác nhãn' : adjacent ? 'Khác đường viền' : tag === 2 ? 'Chỉ một người tô' : 'Vùng tách rời',
      x: left * fullWidth / width,
      y: top * fullHeight / height,
      width: (right - left + 1) * fullWidth / width,
      height: (bottom - top + 1) * fullHeight / height
    });
    regions.sort((a, b) => b.area - a.area);
    if (regions.length > 30) regions.pop();
  }

  return {
    total,
    regions,
    pairs: 0,
    dice: null,
    iou: null,
    mode: 'all',
    scaled: width !== fullWidth || height !== fullHeight,
    disputedPixels,
    unionPixels,
    disagreementRatio
  };
}

export function paintOverlay(fill, conflict, rasters, classId, [r, g, b], threshold) {
  const n = rasters.length;
  for (let i = 0; i < fill.length; i += 4) {
    let count = 0;
    for (let j = 0; j < n; j++) if (rasters[j][i / 4] === classId) count++;
    fill[i] = r;
    fill[i + 1] = g;
    fill[i + 2] = b;
    fill[i + 3] = count ? Math.round(255 * count / n) : 0;
    conflict[i + 3] = count && count < threshold * n ? 255 : 0;
  }
}
