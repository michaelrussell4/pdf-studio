import { describe, expect, it } from 'vitest';
import {
  applyBackgroundTransparency,
  detectBackgroundColor,
  hexToRgb,
  normalizedColorDistance,
  rgbToHex,
  scaleNormalizedSeeds,
} from '../src/utils/transparency.ts';

function makeImage(
  width: number,
  height: number,
  fill: [number, number, number, number] = [255, 255, 255, 255],
): Uint8ClampedArray<ArrayBuffer> {
  const buf = new Uint8ClampedArray(new ArrayBuffer(width * height * 4));
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    buf[o] = fill[0];
    buf[o + 1] = fill[1];
    buf[o + 2] = fill[2];
    buf[o + 3] = fill[3];
  }
  return buf;
}

function setPixel(
  buf: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  rgba: [number, number, number, number],
) {
  const o = (y * width + x) * 4;
  buf[o] = rgba[0];
  buf[o + 1] = rgba[1];
  buf[o + 2] = rgba[2];
  buf[o + 3] = rgba[3];
}

function getAlpha(buf: Uint8ClampedArray, width: number, x: number, y: number): number {
  return buf[(y * width + x) * 4 + 3];
}

function makeRingImage(): Uint8ClampedArray<ArrayBuffer> {
  // 7x7 white image with a black hollow square (ring) from (1..5, 1..5), enclosing white at (2..4, 2..4)
  const buf = makeImage(7, 7, [255, 255, 255, 255]);
  for (let y = 1; y <= 5; y++) {
    for (let x = 1; x <= 5; x++) {
      const onBorder = x === 1 || x === 5 || y === 1 || y === 5;
      if (onBorder) {
        setPixel(buf, 7, x, y, [0, 0, 0, 255]);
      }
    }
  }
  return buf;
}

describe('color helpers', () => {
  it('converts hex to rgb and back', () => {
    expect(hexToRgb('#4f46e5')).toEqual({ r: 79, g: 70, b: 229 });
    expect(hexToRgb('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(rgbToHex({ r: 79, g: 70, b: 229 })).toBe('#4f46e5');
  });

  it('computes normalized perceptual color distance', () => {
    expect(normalizedColorDistance(255, 255, 255, 255, 255, 255)).toBe(0);
    expect(normalizedColorDistance(0, 0, 0, 255, 255, 255)).toBeGreaterThan(95);
  });

  it('scales normalized seed coordinates safely', () => {
    expect(
      scaleNormalizedSeeds([{ id: '1', nx: 0.5, ny: 1, color: { r: 0, g: 0, b: 0 } }], 11, 21),
    ).toEqual([{ x: 5, y: 20, color: { r: 0, g: 0, b: 0 } }]);
  });
});

describe('detectBackgroundColor', () => {
  it('detects solid border color despite contrasting center', () => {
    const img = makeImage(10, 10, [16, 185, 129, 255]);
    for (let y = 3; y <= 6; y++) {
      for (let x = 3; x <= 6; x++) {
        setPixel(img, 10, x, y, [255, 0, 0, 255]);
      }
    }
    expect(detectBackgroundColor(img, 10, 10)).toEqual({ r: 16, g: 185, b: 129 });
  });

  it('falls back to white when border is fully transparent', () => {
    const img = makeImage(6, 6, [0, 0, 0, 0]);
    expect(detectBackgroundColor(img, 6, 6)).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('uses corner weighting when border pixels are split', () => {
    const img = makeImage(4, 4, [20, 20, 20, 255]);
    // Put white on all 4 corners (4x weight each = 16+4=20)
    setPixel(img, 4, 0, 0, [250, 250, 250, 255]);
    setPixel(img, 4, 3, 0, [250, 250, 250, 255]);
    setPixel(img, 4, 0, 3, [250, 250, 250, 255]);
    setPixel(img, 4, 3, 3, [250, 250, 250, 255]);
    expect(detectBackgroundColor(img, 4, 4)).toEqual({ r: 250, g: 250, b: 250 });
  });
});

describe('applyBackgroundTransparency', () => {
  it('flood fill removes outer white while preserving enclosed white island', () => {
    const img = makeRingImage();
    const res = applyBackgroundTransparency(img, 7, 7, {
      mode: 'flood',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 0,
      defringe: false,
    });

    expect(getAlpha(res.data, 7, 0, 0)).toBe(0); // outer corner removed
    expect(getAlpha(res.data, 7, 1, 1)).toBe(255); // black ring preserved
    expect(getAlpha(res.data, 7, 3, 3)).toBe(255); // enclosed white island preserved
    expect(res.transparentPixels).toBe(24); // 49 - 25 = 24 outer pixels
  });

  it('flood fill removes enclosed island when user supplies a seed point', () => {
    const img = makeRingImage();
    const res = applyBackgroundTransparency(img, 7, 7, {
      mode: 'flood',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 0,
      defringe: false,
      seeds: [{ x: 3, y: 3, color: { r: 255, g: 255, b: 255 } }],
    });

    expect(getAlpha(res.data, 7, 0, 0)).toBe(0);
    expect(getAlpha(res.data, 7, 3, 3)).toBe(0); // inner island removed by seed
    expect(getAlpha(res.data, 7, 1, 1)).toBe(255); // ring still opaque
    expect(res.transparentPixels).toBe(33); // 24 outer + 9 inner = 33
  });

  it('global mode removes both outer and enclosed matching pixels', () => {
    const img = makeRingImage();
    const res = applyBackgroundTransparency(img, 7, 7, {
      mode: 'global',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 0,
      defringe: false,
    });

    expect(getAlpha(res.data, 7, 0, 0)).toBe(0);
    expect(getAlpha(res.data, 7, 3, 3)).toBe(0);
    expect(getAlpha(res.data, 7, 1, 1)).toBe(255);
  });

  it('produces feathered alpha and defringes semi-transparent edge pixels', () => {
    // 3x1 image: [white, light gray (anti-aliased), black]
    const img = makeImage(3, 1, [255, 255, 255, 255]);
    setPixel(img, 3, 1, 0, [180, 180, 180, 255]);
    setPixel(img, 3, 2, 0, [0, 0, 0, 255]);

    const withoutDefringe = applyBackgroundTransparency(img, 3, 1, {
      mode: 'global',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 50,
      defringe: false,
    });
    const withDefringe = applyBackgroundTransparency(img, 3, 1, {
      mode: 'global',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 50,
      defringe: true,
    });

    const midAlpha = getAlpha(withDefringe.data, 3, 1, 0);
    expect(midAlpha).toBeGreaterThan(0);
    expect(midAlpha).toBeLessThan(255);
    // Defringing removes white halo from RGB, pulling red channel lower than raw 180
    expect(withDefringe.data[4]).toBeLessThan(withoutDefringe.data[4]);
  });

  it('trims transparent margins with padding and reports cropBox', () => {
    const img = makeImage(10, 10, [255, 255, 255, 255]);
    setPixel(img, 10, 4, 5, [0, 0, 0, 255]);
    setPixel(img, 10, 5, 5, [0, 0, 0, 255]);

    const res = applyBackgroundTransparency(img, 10, 10, {
      mode: 'flood',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 0,
      defringe: false,
      trimTransparent: true,
      trimPadding: 1,
    });

    expect(res.cropped).toBe(true);
    expect(res.cropBox).toEqual({ x: 3, y: 4, width: 4, height: 3 });
    expect(res.width).toBe(4);
    expect(res.height).toBe(3);
  });

  it('leaves fully transparent image uncropped when trimTransparent is true', () => {
    const img = makeImage(5, 5, [255, 255, 255, 255]);
    const res = applyBackgroundTransparency(img, 5, 5, {
      mode: 'global',
      targetColor: { r: 255, g: 255, b: 255 },
      tolerance: 5,
      softness: 0,
      defringe: false,
      trimTransparent: true,
    });

    expect(res.cropped).toBe(false);
    expect(res.width).toBe(5);
    expect(res.height).toBe(5);
    expect(res.transparentPixels).toBe(25);
  });
});
