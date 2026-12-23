export interface TargetDimensions {
  width: number;
  height: number;
}

/**
 * Fit an image within maxWidth x maxHeight while preserving aspect ratio
 * and never upscaling. Always returns dimensions >= 1.
 */
export function computeTargetDimensions(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): TargetDimensions {
  if (width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const effectiveMaxW = maxWidth > 0 ? maxWidth : width;
  const effectiveMaxH = maxHeight > 0 ? maxHeight : height;
  const scale = Math.min(1, effectiveMaxW / width, effectiveMaxH / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Format byte count into a concise human-readable string.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exp;
  return `${exp === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[exp]}`;
}

/**
 * Return rounded percentage saved (positive = smaller, negative = larger).
 */
export function percentSaved(original: number, compressed: number): number {
  if (!Number.isFinite(original) || original <= 0) return 0;
  return Math.round((1 - compressed / original) * 100);
}
