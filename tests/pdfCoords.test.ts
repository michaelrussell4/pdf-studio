import { describe, expect, it } from 'vitest';
import {
  clampNormalizedRect,
  domRectToNormalized,
  flipDomYToPdf,
  formatPdfDate,
  hexToRgbNormalized,
  mapDomRectToPdf,
  mapOcrWordToPdf,
  normalizeRotation,
  normalizedToPixelRect,
  parseKeywords,
  sanitizeForWinAnsi,
} from '../src/utils/pdfCoords.ts';

describe('clampNormalizedRect', () => {
  it('keeps rectangle inside unit bounds and enforces minSize', () => {
    expect(clampNormalizedRect({ x: -0.2, y: 0.95, width: 0.3, height: 0.2 })).toEqual({
      x: 0,
      y: 0.8,
      width: 0.3,
      height: 0.2,
    });
    expect(clampNormalizedRect({ x: 0.5, y: 0.5, width: 0, height: 0 }, 0.02)).toEqual({
      x: 0.5,
      y: 0.5,
      width: 0.02,
      height: 0.02,
    });
  });
});

describe('domRectToNormalized & normalizedToPixelRect', () => {
  it('normalizes reverse drags drawn right-to-left or bottom-to-top', () => {
    expect(domRectToNormalized({ x: 300, y: 200, width: -100, height: -50 }, 1000, 500)).toEqual({
      x: 0.2,
      y: 0.3,
      width: 0.1,
      height: 0.1,
    });
  });

  it('scales normalized rect back to canvas pixels', () => {
    expect(normalizedToPixelRect({ x: 0.1, y: 0.2, width: 0.25, height: 0.5 }, 1200, 800)).toEqual({
      x: 120,
      y: 160,
      width: 300,
      height: 400,
    });
  });
});

describe('flipDomYToPdf', () => {
  it('flips DOM top-left Y to PDF bottom-left Y and clamps bounds', () => {
    expect(flipDomYToPdf(0, 50, 792)).toBe(742);
    expect(flipDomYToPdf(742, 50, 792)).toBe(0);
    expect(flipDomYToPdf(900, 50, 792)).toBe(0);
  });
});

describe('mapDomRectToPdf across all rotations', () => {
  const box = { x: 0.1, y: 0.2, width: 0.2, height: 0.1 };
  const rawW = 600;
  const rawH = 800;

  it('maps 0° rotation with bottom-left Y origin flip', () => {
    const p = mapDomRectToPdf(box, rawW, rawH, 0);
    expect(p.rotationDeg).toBe(0);
    expect(p.x).toBeCloseTo(60, 5);
    expect(p.y).toBeCloseTo(560, 5); // (1 - 0.2 - 0.1) * 800
    expect(p.width).toBeCloseTo(120, 5);
    expect(p.height).toBeCloseTo(80, 5);
  });

  it('maps 90° CW page rotation accurately onto raw PDF corners', () => {
    // Visual dims: viewW = 800, viewH = 600
    // vx = 80, vy = (1 - 0.3) * 600 = 420, vw = 160, vh = 60
    const p = mapDomRectToPdf(box, rawW, rawH, 90);
    expect(p.rotationDeg).toBe(90);
    expect(p.x).toBeCloseTo(rawW - 420, 5); // 180
    expect(p.y).toBeCloseTo(80, 5);
    expect(p.width).toBeCloseTo(160, 5);
    expect(p.height).toBeCloseTo(60, 5);

    // Check top-right corner of local box (u=vw, v=vh) under pdf-lib rotate(90°) CCW
    const topRightRawX = p.x - p.height; // 120
    const topRightRawY = p.y + p.width; // 240
    // When rotated 90° CW back into viewer: vx = ry, vy = W - rx
    expect(topRightRawY).toBeCloseTo(80 + 160, 5); // 240
    expect(rawW - topRightRawX).toBeCloseTo(420 + 60, 5); // 480
  });

  it('maps 180° page rotation accurately', () => {
    const p = mapDomRectToPdf(box, rawW, rawH, 180);
    expect(p.rotationDeg).toBe(180);
    expect(p.x).toBeCloseTo(540, 5); // 600 - 60
    expect(p.y).toBeCloseTo(240, 5); // 800 - 560
    // Check top-right corner (u=vw, v=vh) rotates back to visual (vx+vw, vy+vh)
    const rawX = p.x - p.width;
    const rawY = p.y - p.height;
    expect(rawW - rawX).toBeCloseTo(60 + 120, 5);
    expect(rawH - rawY).toBeCloseTo(560 + 80, 5);
  });

  it('maps 270° page rotation accurately', () => {
    const p = mapDomRectToPdf(box, rawW, rawH, 270);
    expect(p.rotationDeg).toBe(270);
    expect(p.x).toBeCloseTo(420, 5);
    expect(p.y).toBeCloseTo(720, 5); // 800 - 80
    // Verify top-right corner under rotate(270°) CCW: rx = x + v, ry = y - u
    const rawX = p.x + p.height;
    const rawY = p.y - p.width;
    // Viewer transforms 270° CW: vx = H - ry, vy = rx
    expect(rawH - rawY).toBeCloseTo(80 + 160, 5);
    expect(rawX).toBeCloseTo(420 + 60, 5);
  });

  it('normalizes negative and non-canonical rotation angles', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(360)).toBe(0);
  });
});

describe('mapOcrWordToPdf', () => {
  it('converts top-left pixel bbox to bottom-left PDF points', () => {
    const out = mapOcrWordToPdf({ x0: 100, y0: 200, x1: 300, y1: 240 }, 1000, 2000, 500, 1000);
    expect(out.x).toBeCloseTo(50, 5);
    expect(out.y).toBeCloseTo(880, 5); // 1000 - 240 * 0.5
    expect(out.width).toBeCloseTo(100, 5);
    expect(out.height).toBeCloseTo(20, 5);
    expect(out.fontSize).toBeCloseTo(17, 5);
  });
});

describe('metadata & formatting helpers', () => {
  it('formats PDF dates cleanly and handles undefined/invalid', () => {
    expect(formatPdfDate(undefined)).toBe('—');
    expect(formatPdfDate(new Date('invalid'))).toBe('—');
    expect(formatPdfDate(new Date('2025-04-12T15:30:00.000Z'))).toBe('2025-04-12 15:30:00 UTC');
  });

  it('parses comma-separated keywords', () => {
    expect(parseKeywords('  tax , , mortgage, 2025 ')).toEqual(['tax', 'mortgage', '2025']);
  });

  it('converts hex colors to normalized RGB', () => {
    expect(hexToRgbNormalized('#D92D20')).toEqual({
      r: 217 / 255,
      g: 45 / 255,
      b: 32 / 255,
    });
    expect(hexToRgbNormalized('#fff')).toEqual({ r: 1, g: 1, b: 1 });
  });

  it('sanitizes text to WinAnsi-safe characters', () => {
    expect(sanitizeForWinAnsi('“Hello” — world… 😀')).toBe('"Hello" - world... ');
  });
});
