export interface NormalizedRect {
  /** Left edge in [0, 1] relative to visually rendered (rotated) page width */
  x: number;
  /** Top edge in [0, 1] relative to visually rendered (rotated) page height */
  y: number;
  /** Width in [0, 1] relative to visually rendered (rotated) page width */
  width: number;
  /** Height in [0, 1] relative to visually rendered (rotated) page height */
  height: number;
}

export interface PdfPlacement {
  /** X origin in unrotated PDF user space (points) */
  x: number;
  /** Y origin in unrotated PDF user space (points, bottom-left origin) */
  y: number;
  /** Width in PDF points along the overlay's local X axis */
  width: number;
  /** Height in PDF points along the overlay's local Y axis */
  height: number;
  /** Rotation angle in degrees to pass to pdf-lib `degrees(...)` */
  rotationDeg: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/**
 * Clamp a normalized rect so it stays entirely inside [0, 1] × [0, 1]
 * while enforcing a minimum width/height.
 */
export function clampNormalizedRect(
  rect: NormalizedRect,
  minSize = 0.01,
): NormalizedRect {
  const width = clamp(rect.width, minSize, 1);
  const height = clamp(rect.height, minSize, 1);
  const x = clamp(rect.x, 0, Math.max(0, 1 - width));
  const y = clamp(rect.y, 0, Math.max(0, 1 - height));
  return { x, y, width, height };
}

/**
 * Convert DOM pixel rectangle (top-left origin) to normalized [0, 1] coords.
 */
export function domRectToNormalized(
  rect: PixelRect,
  containerWidth: number,
  containerHeight: number,
): NormalizedRect {
  if (containerWidth <= 0 || containerHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const left = rect.width >= 0 ? rect.x : rect.x + rect.width;
  const top = rect.height >= 0 ? rect.y : rect.y + rect.height;
  const w = Math.abs(rect.width);
  const h = Math.abs(rect.height);
  return clampNormalizedRect(
    {
      x: left / containerWidth,
      y: top / containerHeight,
      width: w / containerWidth,
      height: h / containerHeight,
    },
    0,
  );
}

/**
 * Convert normalized [0, 1] rect (top-left origin on visually displayed page)
 * into canvas pixel coordinates scaled to `(canvasWidth, canvasHeight)`.
 */
export function normalizedToPixelRect(
  rect: NormalizedRect,
  canvasWidth: number,
  canvasHeight: number,
): PixelRect {
  const clamped = clampNormalizedRect(rect, 0);
  return {
    x: clamped.x * canvasWidth,
    y: clamped.y * canvasHeight,
    width: clamped.width * canvasWidth,
    height: clamped.height * canvasHeight,
  };
}

/**
 * Map a visually positioned overlay rect in normalized top-left coordinates
 * to raw PDF unrotated user-space coordinates (bottom-left origin) for `pdf-lib`.
 *
 * Accounts for:
 * - DOM top-left Y → PDF bottom-left Y origin flip
 * - Page `/Rotate` angles of 0°, 90°, 180°, 270° (clockwise, per PDF spec)
 *
 * For `pdf-lib`, `page.drawImage(img, { x, y, width, height, rotate: degrees(rotationDeg) })`
 * rotates counter-clockwise around `(x, y)`. The returned values place the overlay
 * upright in the viewer regardless of page rotation.
 */
export function mapDomRectToPdf(
  rect: NormalizedRect,
  rawPageWidth: number,
  rawPageHeight: number,
  pageRotationDeg = 0,
): PdfPlacement {
  const rot = normalizeRotation(pageRotationDeg);
  const safeRect = clampNormalizedRect(rect, 0);

  // Visual displayed dimensions (swap width/height on 90° and 270°)
  const viewW = rot === 90 || rot === 270 ? rawPageHeight : rawPageWidth;
  const viewH = rot === 90 || rot === 270 ? rawPageWidth : rawPageHeight;

  // Visual coords in bottom-left origin of the rotated view
  const vx = safeRect.x * viewW;
  const vy = (1 - safeRect.y - safeRect.height) * viewH;
  const vw = safeRect.width * viewW;
  const vh = safeRect.height * viewH;

  switch (rot) {
    case 90:
      // Viewer rotates raw page 90° CW: rx = W - vy, ry = vx.
      // pdf-lib rotate(90°) CCW: rx = x - v, ry = y + u.
      return {
        x: rawPageWidth - vy,
        y: vx,
        width: vw,
        height: vh,
        rotationDeg: 90,
      };
    case 180:
      // Viewer rotates raw page 180°: rx = W - vx, ry = H - vy.
      // pdf-lib rotate(180°): rx = x - u, ry = y - v.
      return {
        x: rawPageWidth - vx,
        y: rawPageHeight - vy,
        width: vw,
        height: vh,
        rotationDeg: 180,
      };
    case 270:
      // Viewer rotates raw page 270° CW (90° CCW): rx = vy, ry = H - vx.
      // pdf-lib rotate(270°) CCW: rx = x + v, ry = y - u.
      return {
        x: vy,
        y: rawPageHeight - vx,
        width: vw,
        height: vh,
        rotationDeg: 270,
      };
    case 0:
    default:
      return {
        x: vx,
        y: vy,
        width: vw,
        height: vh,
        rotationDeg: 0,
      };
  }
}

/**
 * Simplified helper specifically for unrotated visual coordinates (bottom-left origin flip).
 */
export function flipDomYToPdf(
  domY: number,
  overlayHeight: number,
  pageHeight: number,
): number {
  return clamp(pageHeight - domY - overlayHeight, 0, Math.max(0, pageHeight));
}

/**
 * Parse OCR word bounding box (top-left pixel space) into PDF coordinates (bottom-left points).
 */
export function mapOcrWordToPdf(
  bbox: { x0: number; y0: number; x1: number; y1: number },
  imageWidthPx: number,
  imageHeightPx: number,
  pdfWidthPt: number,
  pdfHeightPt: number,
): { x: number; y: number; width: number; height: number; fontSize: number } {
  if (imageWidthPx <= 0 || imageHeightPx <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, fontSize: 10 };
  }
  const scaleX = pdfWidthPt / imageWidthPx;
  const scaleY = pdfHeightPt / imageHeightPx;
  const x = clamp(bbox.x0 * scaleX, 0, pdfWidthPt);
  const width = Math.max(1, (bbox.x1 - bbox.x0) * scaleX);
  const height = Math.max(1, (bbox.y1 - bbox.y0) * scaleY);
  const y = clamp(pdfHeightPt - bbox.y1 * scaleY, 0, pdfHeightPt);
  const fontSize = Math.max(4, height * 0.85);
  return { x, y, width, height, fontSize };
}

/**
 * Format a PDF Date object or undefined cleanly for display in the Metadata Inspector.
 */
export function formatPdfDate(date: Date | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

/**
 * Parse comma-separated keyword string into a trimmed string array.
 */
export function parseKeywords(raw: string): string[] {
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

/**
 * Convert hex color string (#RRGGBB or #RGB) to normalized { r, g, b } in [0, 1] for pdf-lib.
 */
export function hexToRgbNormalized(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '').trim();
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned.padEnd(6, '0').slice(0, 6);
  const intVal = parseInt(full, 16);
  if (Number.isNaN(intVal)) return { r: 0, g: 0, b: 0 };
  return {
    r: ((intVal >> 16) & 255) / 255,
    g: ((intVal >> 8) & 255) / 255,
    b: (intVal & 255) / 255,
  };
}

/**
 * Strip characters outside WinAnsi (Windows-1252 / Latin-1 printable) so
 * pdf-lib StandardFonts never throw during PDF text drawing.
 */
export function sanitizeForWinAnsi(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, '');
}
