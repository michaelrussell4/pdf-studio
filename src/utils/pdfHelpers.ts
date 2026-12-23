/**
 * Parse a 1-based page range string (e.g. "1-3, 5, 8-10" or "5-3") into
 * sorted, deduplicated 0-based page indices clamped to [0, total - 1].
 */
export function parsePageRange(input: string, total: number): number[] {
  if (total <= 0) return [];
  const trimmed = input.trim();
  if (!trimmed) return Array.from({ length: total }, (_, i) => i);

  const set = new Set<number>();
  for (const rawPart of trimmed.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;

    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const startRaw = parseInt(rangeMatch[1], 10);
      const endRaw = parseInt(rangeMatch[2], 10);
      const low = Math.max(1, Math.min(startRaw, endRaw));
      const high = Math.min(total, Math.max(startRaw, endRaw));
      for (let page = low; page <= high; page++) {
        set.add(page - 1);
      }
    } else if (/^\d+$/.test(part)) {
      const page = parseInt(part, 10);
      if (page >= 1 && page <= total) {
        set.add(page - 1);
      }
    }
  }

  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Partition an array of items into sequential chunks of size `chunkSize`.
 */
export function chunkPages<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Ensure `filename` ends with the requested extension (with or without leading dot).
 */
export function ensureExtension(filename: string, ext: string): string {
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
  const trimmed = filename.trim() || 'output';
  if (trimmed.toLowerCase().endsWith(normalizedExt.toLowerCase())) {
    return trimmed;
  }
  return `${trimmed}${normalizedExt}`;
}

export function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '') || 'file';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}
