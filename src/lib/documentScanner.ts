export interface ScanPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export type ScanQuad = [ScanPoint, ScanPoint, ScanPoint, ScanPoint]; // [TL, TR, BR, BL]
export type ScanFilterMode = 'enhanced' | 'color' | 'grayscale' | 'bw';
export type ScanRotation = 0 | 90 | 180 | 270;

export interface DetectedDocumentResult {
  quad: ScanQuad;
  confidence: number;
  detected: boolean;
  method: 'cv' | 'llm' | 'fallback';
}

export const DEFAULT_QUAD: ScanQuad = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

export const FULL_FRAME_QUAD: ScanQuad = [
  { x: 0.01, y: 0.01 },
  { x: 0.99, y: 0.01 },
  { x: 0.99, y: 0.99 },
  { x: 0.01, y: 0.99 },
];

export function clamp01(v: number, min = 0.005, max = 0.995): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(min, Math.min(max, v));
}

export function quadArea(quad: ScanQuad): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function isConvexQuad(quad: ScanQuad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-5) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

export function orderQuadPoints(points: ScanPoint[]): ScanQuad {
  const pts = points.slice(0, 4).map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = pts[i].x + pts[i].y;
    if (s < bestSum) {
      bestSum = s;
      tlIdx = i;
    }
  }
  return [
    pts[tlIdx % 4],
    pts[(tlIdx + 1) % 4],
    pts[(tlIdx + 2) % 4],
    pts[(tlIdx + 3) % 4],
  ];
}

// Andrew's monotone chain convex hull in pixel coordinates
function computeConvexHull(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (points.length <= 3) return points;
  const sorted = points.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const cross = (
    o: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number }
  ) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function triangleArea(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number }
): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5;
}

// Reduce a convex polygon to its best 4 corners by iteratively dropping the vertex
// whose removal loses the smallest triangular area
function simplifyHullToQuad(hull: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> | null {
  if (hull.length < 4) return null;
  const poly = hull.slice();
  while (poly.length > 4) {
    let minArea = Infinity;
    let removeIdx = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const prev = poly[(i - 1 + n) % n];
      const curr = poly[i];
      const next = poly[(i + 1) % n];
      const a = triangleArea(prev, curr, next);
      if (a < minArea) {
        minArea = a;
        removeIdx = i;
      }
    }
    poly.splice(removeIdx, 1);
  }
  return poly;
}

function medianOf(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = arr.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Automatic client-side document boundary & 4-corner detection.
 * Combines border-background color segmentation, Sobel edge support,
 * largest connected component filtering, and convex-hull quadrilateral fitting.
 */
export function detectDocumentQuad(
  source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement
): DetectedDocumentResult {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  if (!srcW || !srcH) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }

  const maxDim = 280;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));

  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const totalPixels = w * h;
  const gray = new Float32Array(totalPixels);

  // Sample outer 4% border to estimate background color & luminance
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const borderL: number[] = [];
  const rimX = Math.max(2, Math.floor(w * 0.04));
  const rimY = Math.max(2, Math.floor(h * 0.04));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[idx] = l;
      if (x < rimX || x >= w - rimX || y < rimY || y >= h - rimY) {
        borderR.push(r);
        borderG.push(g);
        borderB.push(b);
        borderL.push(l);
      }
    }
  }

  const bgR = medianOf(borderR);
  const bgG = medianOf(borderG);
  const bgB = medianOf(borderB);
  const bgL = medianOf(borderL);

  // Compute color-distance-from-border score (highlights paper sheets against wood/desk/fabric)
  const dist = new Float32Array(totalPixels);
  let maxDist = 0;
  let distSum = 0;
  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const dr = data[p] - bgR;
    const dg = data[p + 1] - bgG;
    const db = data[p + 2] - bgB;
    const dl = gray[i] - bgL;
    // Slightly boost pixels brighter than background (most paper sheets) while still supporting darker docs
    const brightnessBonus = dl > 12 ? dl * 0.45 : 0;
    const d = Math.sqrt(dr * dr + dg * dg + db * db) + brightnessBonus;
    dist[i] = d;
    distSum += d;
    if (d > maxDist) maxDist = d;
  }

  const meanDist = distSum / totalPixels;

  // Estimate border background variance (MAD) so threshold adapts to textured tables
  const borderDists: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < rimX || x >= w - rimX || y < rimY || y >= h - rimY) {
        borderDists.push(dist[y * w + x]);
      }
    }
  }
  borderDists.sort((a, b) => a - b);
  const bgP80 = borderDists[Math.floor(borderDists.length * 0.8)] || 18;

  // Threshold sits cleanly above background variation
  const threshold = Math.max(28, bgP80 * 1.45, meanDist * 0.85);
  if (maxDist < threshold * 1.1) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }

  // Binary foreground mask
  const rawMask = new Uint8Array(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    rawMask[i] = dist[i] >= threshold ? 1 : 0;
  }

  // Morphological close (3x3 dilate then 3x3 erode) to fill printed text lines inside paper
  const dilated = new Uint8Array(totalPixels);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (
        rawMask[idx] ||
        rawMask[idx - 1] ||
        rawMask[idx + 1] ||
        rawMask[idx - w] ||
        rawMask[idx + w] ||
        rawMask[idx - w - 1] ||
        rawMask[idx - w + 1] ||
        rawMask[idx + w - 1] ||
        rawMask[idx + w + 1]
      ) {
        dilated[idx] = 1;
      }
    }
  }
  const mask = new Uint8Array(totalPixels);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (
        dilated[idx] &&
        dilated[idx - 1] &&
        dilated[idx + 1] &&
        dilated[idx - w] &&
        dilated[idx + w]
      ) {
        mask[idx] = 1;
      }
    }
  }

  // Find largest connected foreground component (ignoring frame-bleeding background blobs)
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let bestCount = 0;
  let bestBorderPixels: Array<{ x: number; y: number }> = [];

  for (let startY = 2; startY < h - 2; startY++) {
    for (let startX = 2; startX < w - 2; startX++) {
      const startIdx = startY * w + startX;
      if (!mask[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let count = 0;
      const borderPts: Array<{ x: number; y: number }> = [];
      let touchesLeft = false;
      let touchesRight = false;
      let touchesTop = false;
      let touchesBottom = false;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        count++;

        if (cx <= 2) touchesLeft = true;
        if (cx >= w - 3) touchesRight = true;
        if (cy <= 2) touchesTop = true;
        if (cy >= h - 3) touchesBottom = true;

        let isEdge = false;
        const neighbors = [cur - 1, cur + 1, cur - w, cur + w];
        for (const n of neighbors) {
          if (n < 0 || n >= totalPixels || !mask[n]) {
            isEdge = true;
          } else if (!visited[n]) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (isEdge) {
          borderPts.push({ x: cx, y: cy });
        }
      }

      const areaRatio = count / totalPixels;
      const edgeTouchCount =
        (touchesLeft ? 1 : 0) +
        (touchesRight ? 1 : 0) +
        (touchesTop ? 1 : 0) +
        (touchesBottom ? 1 : 0);

      // Prefer solid document regions between 8% and 94% of the frame
      if (areaRatio >= 0.08 && areaRatio <= 0.94 && edgeTouchCount < 4 && count > bestCount) {
        bestCount = count;
        bestBorderPixels = borderPts;
      }
    }
  }

  if (bestCount === 0 || bestBorderPixels.length < 16) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }

  const hull = computeConvexHull(bestBorderPixels);
  const simplified = simplifyHullToQuad(hull);
  if (!simplified || simplified.length !== 4) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }

  const normalized = orderQuadPoints(
    simplified.map((pt) => ({
      x: clamp01(pt.x / (w - 1), 0.008, 0.992),
      y: clamp01(pt.y / (h - 1), 0.008, 0.992),
    }))
  );

  const area = quadArea(normalized);
  if (!isConvexQuad(normalized) || area < 0.09 || area > 0.96) {
    return { quad: DEFAULT_QUAD, confidence: 0, detected: false, method: 'fallback' };
  }

  // Confidence reflects how cleanly the quad fits the segmented document region
  const fillRatio = Math.min(1, bestCount / totalPixels / Math.max(0.01, area));
  const confidence = Math.max(0.35, Math.min(0.98, fillRatio));

  return {
    quad: normalized,
    confidence,
    detected: confidence >= 0.55,
    method: 'cv',
  };
}

// Solve 8x8 linear system A * x = b via Gaussian elimination with partial pivoting
function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  return M.map((row) => row[n]);
}

// Compute 3x3 projective homography mapping dst (u,v) -> src (x,y)
function computeHomography(
  dstPts: Array<[number, number]>,
  srcPts: Array<[number, number]>
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dstPts[i];
    const [x, y] = srcPts[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solveLinear8(A, b);
  if (!h) return null;
  return [...h, 1];
}

// Build fast 2D integral image over a single channel Float32Array
function buildIntegralImage(channel: Float32Array, w: number, h: number): Float64Array {
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    const srcOff = y * w;
    for (let x = 0; x < w; x++) {
      rowSum += channel[srcOff + x];
      integral[rowOff + x + 1] = integral[prevOff + x + 1] + rowSum;
    }
  }
  return integral;
}

function boxMean(
  integral: Float64Array,
  w: number,
  h: number,
  x: number,
  y: number,
  radius: number
): number {
  const x0 = Math.max(0, x - radius);
  const y0 = Math.max(0, y - radius);
  const x1 = Math.min(w - 1, x + radius);
  const y1 = Math.min(h - 1, y + radius);
  const stride = w + 1;
  const sum =
    integral[(y1 + 1) * stride + (x1 + 1)] -
    integral[y0 * stride + (x1 + 1)] -
    integral[(y1 + 1) * stride + x0] +
    integral[y0 * stride + x0];
  return sum / Math.max(1, (x1 - x0 + 1) * (y1 - y0 + 1));
}

function applyScanFilter(data: Uint8ClampedArray, w: number, h: number, filter: ScanFilterMode): void {
  if (filter === 'color') return;

  const total = w * h;
  const luma = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  const radius = Math.max(12, Math.round(Math.min(w, h) * 0.045));
  const integral = buildIntegralImage(luma, w, h);

  if (filter === 'bw') {
    // Adaptive local thresholding (clean crisp black-on-white OCR scan)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const localMean = boxMean(integral, w, h, x, y, radius);
        const val = luma[idx] < localMean * 0.89 - 6 ? 18 : 255;
        const p = idx * 4;
        data[p] = val;
        data[p + 1] = val;
        data[p + 2] = val;
      }
    }
    return;
  }

  if (filter === 'grayscale') {
    // Shadow-flattened high-contrast grayscale
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const bg = Math.max(45, boxMean(integral, w, h, x, y, radius));
        let norm = (luma[idx] / bg) * 242;
        // Contrast stretch around dark ink & bright paper
        norm = (norm - 128) * 1.28 + 136;
        const v = Math.max(0, Math.min(255, Math.round(norm)));
        const p = idx * 4;
        data[p] = v;
        data[p + 1] = v;
        data[p + 2] = v;
      }
    }
    return;
  }

  // 'enhanced' — White-paper shadow removal while preserving logos, stamps & colored ink!
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const bg = Math.max(55, boxMean(integral, w, h, x, y, radius));
      const gain = Math.min(2.35, 246 / bg);
      let r = data[p] * gain;
      let g = data[p + 1] * gain;
      let b = data[p + 2] * gain;

      // Gentle paper-white push + crisp ink contrast
      r = (r - 128) * 1.16 + 134;
      g = (g - 128) * 1.16 + 134;
      b = (b - 128) * 1.16 + 134;

      data[p] = Math.max(0, Math.min(255, Math.round(r)));
      data[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
}

/**
 * Performs exact projective perspective correction (homography warp) with bilinear interpolation,
 * applies the chosen document scan filter, and rotates by 0/90/180/270 degrees.
 */
export function warpDocumentPerspective(
  source: HTMLCanvasElement,
  quad: ScanQuad,
  filter: ScanFilterMode = 'enhanced',
  rotation: ScanRotation = 0,
  maxOutputDim = 2000
): HTMLCanvasElement {
  const srcW = source.width;
  const srcH = source.height;
  const srcCtx = source.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return source;
  const srcImg = srcCtx.getImageData(0, 0, srcW, srcH);
  const srcData = srcImg.data;

  const px: Array<[number, number]> = quad.map((pt) => [
    pt.x * (srcW - 1),
    pt.y * (srcH - 1),
  ]);

  const dist2 = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

  const topW = dist2(px[0], px[1]);
  const bottomW = dist2(px[3], px[2]);
  const leftH = dist2(px[0], px[3]);
  const rightH = dist2(px[1], px[2]);

  let outW = Math.max(120, Math.round(Math.max(topW, bottomW)));
  let outH = Math.max(120, Math.round(Math.max(leftH, rightH)));

  const scaleDown = Math.min(1, maxOutputDim / Math.max(outW, outH));
  outW = Math.max(120, Math.round(outW * scaleDown));
  outH = Math.max(120, Math.round(outH * scaleDown));

  const H = computeHomography(
    [
      [0, 0],
      [outW - 1, 0],
      [outW - 1, outH - 1],
      [0, outH - 1],
    ],
    px
  );

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx || !H) return source;

  const outImg = outCtx.createImageData(outW, outH);
  const outData = outImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let v = 0; v < outH; v++) {
    const vH1 = h1 * v + h2;
    const vH4 = h4 * v + h5;
    const vH7 = h7 * v + h8;
    const rowOff = v * outW * 4;

    for (let u = 0; u < outW; u++) {
      const denom = h6 * u + vH7;
      const sx = (h0 * u + vH1) / denom;
      const sy = (h3 * u + vH4) / denom;

      const x0 = Math.max(0, Math.min(maxX, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(maxY, Math.floor(sy)));
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);

      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const dstIdx = rowOff + u * 4;
      outData[dstIdx] = Math.round(
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11
      );
      outData[dstIdx + 1] = Math.round(
        srcData[i00 + 1] * w00 +
          srcData[i10 + 1] * w10 +
          srcData[i01 + 1] * w01 +
          srcData[i11 + 1] * w11
      );
      outData[dstIdx + 2] = Math.round(
        srcData[i00 + 2] * w00 +
          srcData[i10 + 2] * w10 +
          srcData[i01 + 2] * w01 +
          srcData[i11 + 2] * w11
      );
      outData[dstIdx + 3] = 255;
    }
  }

  applyScanFilter(outData, outW, outH, filter);
  outCtx.putImageData(outImg, 0, 0);

  if (rotation === 0) return outCanvas;

  const rotated = document.createElement('canvas');
  const swap = rotation === 90 || rotation === 270;
  rotated.width = swap ? outH : outW;
  rotated.height = swap ? outW : outH;
  const rCtx = rotated.getContext('2d');
  if (!rCtx) return outCanvas;
  rCtx.translate(rotated.width / 2, rotated.height / 2);
  rCtx.rotate((rotation * Math.PI) / 180);
  rCtx.drawImage(outCanvas, -outW / 2, -outH / 2);
  return rotated;
}

export function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Scan konnte nicht als Bild exportiert werden.'));
      },
      'image/jpeg',
      quality
    );
  });
}

export function createScaledJpegBase64(
  source: HTMLCanvasElement,
  maxDim = 1024,
  quality = 0.82
): string {
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(64, Math.round(source.width * scale));
  const h = Math.max(64, Math.round(source.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return source.toDataURL('image/jpeg', quality);
  ctx.drawImage(source, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}

export async function loadImageFileToCanvas(
  file: File,
  maxDim = 2400
): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Bilddatei konnte nicht geladen werden.'));
      el.src = url;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(64, Math.round(natW * scale));
    canvas.height = Math.max(64, Math.round(natH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas-Kontext nicht verfügbar.');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Rotates a JPEG/image Blob clockwise by 90 degrees and returns a fresh JPEG Blob.
 */
export async function rotateImageBlob90(blob: Blob, quality = 0.9): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Seite konnte nicht gedreht werden.'));
      el.src = url;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    canvas.width = natH;
    canvas.height = natW;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas-Kontext nicht verfügbar.');
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(img, -natW / 2, -natH / 2, natW, natH);
    return await canvasToJpegBlob(canvas, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Bundles one or more cropped JPEG scan pages into a single crisp PDF File for Archivium upload.
 */
export async function buildScannedPdfFile(
  pageBlobs: Blob[],
  suggestedName?: string | null
): Promise<File> {
  const { PDFDocument } = await import('pdf-lib');
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setCreator('Archivium Dokument-Scanner');
  pdfDoc.setProducer('Archivium PWA');
  pdfDoc.setCreationDate(new Date());

  for (const blob of pageBlobs) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const embedded = await pdfDoc.embedJpg(bytes);
    const { width, height } = embedded;
    // Scale proportionally to A4 width (595pt) or height (842pt)
    const isLandscape = width > height;
    const targetW = isLandscape ? 842 : 595;
    const pageH = Math.max(200, Math.round((height / Math.max(1, width)) * targetW));
    const page = pdfDoc.addPage([targetW, pageH]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: targetW,
      height: pageH,
    });
  }

  const pdfBytes = await pdfDoc.save();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const slug = (suggestedName || '')
    .trim()
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' }[c] || c))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const filename = slug ? `${slug}-${stamp}.pdf` : `scan-${stamp}.pdf`;

  const pdfBuffer = pdfBytes.slice().buffer;
  return new File([pdfBuffer], filename, { type: 'application/pdf' });
}
