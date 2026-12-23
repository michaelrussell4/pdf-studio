export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export type RemovalMode = 'flood' | 'global';

export interface SeedPoint {
  x: number;
  y: number;
  color: RgbColor;
}

export interface NormalizedSeed {
  id: string;
  nx: number;
  ny: number;
  color: RgbColor;
}

export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TransparencyOptions {
  mode: RemovalMode;
  targetColor: RgbColor;
  /** Color distance threshold (0-100) removed completely. */
  tolerance: number;
  /** Feather width (0-100) beyond tolerance using smoothstep alpha falloff. */
  softness: number;
  /** Un-premultiply background color from semi-transparent edge pixels. */
  defringe: boolean;
  /** Additional click-to-erase seed points used in flood-fill mode. */
  seeds?: SeedPoint[];
  /** Crop output bounds tightly around remaining non-transparent pixels. */
  trimTransparent?: boolean;
  /** Padding in pixels kept around trimmed bounds. */
  trimPadding?: number;
}

export interface TransparencyResult {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  transparentPixels: number;
  totalPixels: number;
  cropped: boolean;
  cropBox: CropBox;
}

const MAX_REDMEAN_DISTANCE = 7.64834;

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

export function hexToRgb(hex: string): RgbColor {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  return { r: 255, g: 255, b: 255 };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Redmean perceptual color distance normalized to [0, 100].
 */
export function normalizedColorDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const rmean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const dist = Math.sqrt(
    ((512 + rmean) * dr * dr) / 256 + 4 * dg * dg + ((767 - rmean) * db * db) / 256,
  );
  return dist / MAX_REDMEAN_DISTANCE;
}

/**
 * Compute remaining alpha factor in [0, 1] for a given color distance.
 */
export function computeAlphaFactor(dist: number, tolerance: number, softness: number): number {
  if (dist <= tolerance) return 0;
  if (softness <= 0 || dist >= tolerance + softness) return 1;
  const t = (dist - tolerance) / softness;
  return t * t * (3 - 2 * t);
}

/**
 * Estimate the dominant background color by sampling border pixels
 * with 4x weighting on the corners and clustering into 16x16x16 RGB buckets.
 */
export function detectBackgroundColor(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): RgbColor {
  if (width <= 0 || height <= 0) return { r: 255, g: 255, b: 255 };

  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();

  const addSample = (x: number, y: number, weight: number) => {
    const idx = (y * width + x) * 4;
    if (data[idx + 3] < 16) return;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const existing = buckets.get(key);
    if (existing) {
      existing.count += weight;
      existing.r += r * weight;
      existing.g += g * weight;
      existing.b += b * weight;
    } else {
      buckets.set(key, { count: weight, r: r * weight, g: g * weight, b: b * weight });
    }
  };

  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));

  for (let x = 0; x < width; x += stepX) {
    addSample(x, 0, 1);
    if (height > 1) addSample(x, height - 1, 1);
  }
  for (let y = 0; y < height; y += stepY) {
    addSample(0, y, 1);
    if (width > 1) addSample(width - 1, y, 1);
  }

  // Extra weight on corners where backgrounds almost always appear
  addSample(0, 0, 4);
  if (width > 1) addSample(width - 1, 0, 4);
  if (height > 1) addSample(0, height - 1, 4);
  if (width > 1 && height > 1) addSample(width - 1, height - 1, 4);

  let best: { count: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) {
      best = bucket;
    }
  }

  if (!best) return { r: 255, g: 255, b: 255 };
  return {
    r: clampByte(best.r / best.count),
    g: clampByte(best.g / best.count),
    b: clampByte(best.b / best.count),
  };
}

/**
 * Map normalized [0..1] seed coordinates to clamped integer pixel coordinates.
 */
export function scaleNormalizedSeeds(
  seeds: NormalizedSeed[],
  width: number,
  height: number,
): SeedPoint[] {
  if (width <= 0 || height <= 0) return [];
  return seeds.map((s) => ({
    x: Math.max(0, Math.min(width - 1, Math.round(s.nx * (width - 1)))),
    y: Math.max(0, Math.min(height - 1, Math.round(s.ny * (height - 1)))),
    color: s.color,
  }));
}

/**
 * Crop transparent margins around opaque content (alpha > 0), keeping optional padding.
 */
export function trimTransparentBounds(
  data: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
  padding = 0,
): {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  cropped: boolean;
  cropBox: CropBox;
} {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[rowOffset + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      data,
      width,
      height,
      cropped: false,
      cropBox: { x: 0, y: 0, width, height },
    };
  }

  const pad = Math.max(0, Math.round(padding));
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width - 1, maxX + pad);
  const y1 = Math.min(height - 1, maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;

  if (cw === width && ch === height) {
    return {
      data,
      width,
      height,
      cropped: false,
      cropBox: { x: 0, y: 0, width, height },
    };
  }

  const trimmed = new Uint8ClampedArray(new ArrayBuffer(cw * ch * 4));
  const srcStride = width * 4;
  const dstStride = cw * 4;
  const x0Bytes = x0 * 4;

  for (let row = 0; row < ch; row++) {
    const srcStart = (y0 + row) * srcStride + x0Bytes;
    trimmed.set(data.subarray(srcStart, srcStart + dstStride), row * dstStride);
  }

  return {
    data: trimmed,
    width: cw,
    height: ch,
    cropped: true,
    cropBox: { x: x0, y: y0, width: cw, height: ch },
  };
}

/**
 * Remove background color from an RGBA buffer using either edge-seeded flood fill
 * (with optional extra click seeds) or global color keying, with smoothstep feathering,
 * edge defringing, and optional transparent-border trimming.
 */
export function applyBackgroundTransparency(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  options: TransparencyOptions,
): TransparencyResult {
  const total = width * height;
  const byteLength = total * 4;
  const out = new Uint8ClampedArray(new ArrayBuffer(byteLength));
  out.set(source.subarray(0, byteLength));

  if (total === 0) {
    return {
      data: out,
      width,
      height,
      transparentPixels: 0,
      totalPixels: 0,
      cropped: false,
      cropBox: { x: 0, y: 0, width, height },
    };
  }

  const tolerance = Math.max(0, options.tolerance);
  const softness = Math.max(0, options.softness);
  const maxDist = tolerance + softness;
  const defringe = options.defringe;

  const applyEdgePixel = (pIdx: number, factor: number, bg: RgbColor) => {
    const o = pIdx * 4;
    const origA = source[o + 3];
    if (origA === 0) return;
    const newA = clampByte(origA * factor);
    if (newA >= out[o + 3]) return;

    out[o + 3] = newA;
    if (defringe && newA > 0 && factor > 0.04) {
      const inv = 1 - factor;
      out[o] = clampByte((source[o] - inv * bg.r) / factor);
      out[o + 1] = clampByte((source[o + 1] - inv * bg.g) / factor);
      out[o + 2] = clampByte((source[o + 2] - inv * bg.b) / factor);
    }
  };

  if (options.mode === 'global') {
    const bg = options.targetColor;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      if (source[o + 3] === 0) continue;
      const dist = normalizedColorDistance(
        source[o],
        source[o + 1],
        source[o + 2],
        bg.r,
        bg.g,
        bg.b,
      );
      if (dist <= tolerance) {
        out[o + 3] = 0;
      } else if (dist < maxDist) {
        applyEdgePixel(i, computeAlphaFactor(dist, tolerance, softness), bg);
      }
    }
  } else {
    const queue = new Int32Array(total);
    const coreStamp = new Uint16Array(total);
    const edgeStamp = new Uint16Array(total);
    let stamp = 0;

    const runFloodPass = (initialIndices: number[], bg: RgbColor) => {
      stamp += 1;
      let head = 0;
      let tail = 0;

      const trySeed = (pIdx: number) => {
        if (coreStamp[pIdx] === stamp) return;
        const o = pIdx * 4;
        const a = source[o + 3];
        if (a === 0) {
          coreStamp[pIdx] = stamp;
          queue[tail++] = pIdx;
          return;
        }
        const dist = normalizedColorDistance(
          source[o],
          source[o + 1],
          source[o + 2],
          bg.r,
          bg.g,
          bg.b,
        );
        if (dist <= tolerance) {
          out[o + 3] = 0;
          coreStamp[pIdx] = stamp;
          queue[tail++] = pIdx;
        } else if (dist < maxDist) {
          applyEdgePixel(pIdx, computeAlphaFactor(dist, tolerance, softness), bg);
          edgeStamp[pIdx] = stamp;
        }
      };

      for (let i = 0; i < initialIndices.length; i++) {
        trySeed(initialIndices[i]);
      }

      const visitNeighbor = (nIdx: number, allowSecondHop: boolean) => {
        if (coreStamp[nIdx] === stamp) return;
        const o = nIdx * 4;
        const a = source[o + 3];
        if (a === 0) {
          coreStamp[nIdx] = stamp;
          queue[tail++] = nIdx;
          return;
        }
        const dist = normalizedColorDistance(
          source[o],
          source[o + 1],
          source[o + 2],
          bg.r,
          bg.g,
          bg.b,
        );
        if (dist <= tolerance) {
          out[o + 3] = 0;
          coreStamp[nIdx] = stamp;
          queue[tail++] = nIdx;
        } else if (dist < maxDist) {
          const factor = computeAlphaFactor(dist, tolerance, softness);
          applyEdgePixel(nIdx, factor, bg);
          if (allowSecondHop && factor < 0.4 && edgeStamp[nIdx] !== stamp) {
            edgeStamp[nIdx] = stamp;
            const nx = nIdx % width;
            const ny = (nIdx - nx) / width;
            if (nx > 0) visitNeighbor(nIdx - 1, false);
            if (nx < width - 1) visitNeighbor(nIdx + 1, false);
            if (ny > 0) visitNeighbor(nIdx - width, false);
            if (ny < height - 1) visitNeighbor(nIdx + width, false);
          } else {
            edgeStamp[nIdx] = stamp;
          }
        }
      };

      while (head < tail) {
        const pIdx = queue[head++];
        const x = pIdx % width;
        const y = (pIdx - x) / width;
        if (x > 0) visitNeighbor(pIdx - 1, true);
        if (x < width - 1) visitNeighbor(pIdx + 1, true);
        if (y > 0) visitNeighbor(pIdx - width, true);
        if (y < height - 1) visitNeighbor(pIdx + width, true);
      }
    };

    const borderSeeds: number[] = [];
    for (let x = 0; x < width; x++) {
      borderSeeds.push(x);
      if (height > 1) borderSeeds.push((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      borderSeeds.push(y * width);
      if (width > 1) borderSeeds.push(y * width + (width - 1));
    }

    runFloodPass(borderSeeds, options.targetColor);

    if (options.seeds && options.seeds.length > 0) {
      for (const seed of options.seeds) {
        const sx = Math.max(0, Math.min(width - 1, Math.round(seed.x)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(seed.y)));
        runFloodPass([sy * width + sx], seed.color);
      }
    }
  }

  let finalData = out;
  let finalWidth = width;
  let finalHeight = height;
  let cropped = false;
  let cropBox: CropBox = { x: 0, y: 0, width, height };

  if (options.trimTransparent) {
    const trimmed = trimTransparentBounds(out, width, height, options.trimPadding ?? 0);
    finalData = trimmed.data;
    finalWidth = trimmed.width;
    finalHeight = trimmed.height;
    cropped = trimmed.cropped;
    cropBox = trimmed.cropBox;
  }

  let transparentPixels = 0;
  const totalPixels = finalWidth * finalHeight;
  for (let i = 3; i < finalData.length; i += 4) {
    if (finalData[i] === 0) transparentPixels++;
  }

  return {
    data: finalData,
    width: finalWidth,
    height: finalHeight,
    transparentPixels,
    totalPixels,
    cropped,
    cropBox,
  };
}
