import { describe, expect, it } from 'vitest';
import {
  chunkPages,
  ensureExtension,
  formatBytes,
  parsePageRange,
  stripExtension,
} from '../src/utils/pdfHelpers.ts';

describe('parsePageRange', () => {
  it('returns all pages when input is blank', () => {
    expect(parsePageRange('  ', 4)).toEqual([0, 1, 2, 3]);
  });

  it('parses single pages, ranges, reverse ranges, duplicates, and clamps bounds', () => {
    expect(parsePageRange('1-3, 5, 5, 9-7, 12, 0', 10)).toEqual([0, 1, 2, 4, 6, 7, 8]);
  });

  it('returns empty array when total is 0 or no valid numbers match', () => {
    expect(parsePageRange('1-3', 0)).toEqual([]);
    expect(parsePageRange('abc, 99', 5)).toEqual([]);
  });
});

describe('chunkPages', () => {
  it('splits items into fixed-size chunks', () => {
    expect(chunkPages([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkPages([1, 2, 3], 1)).toEqual([[1], [2], [3]]);
  });

  it('guards against empty inputs and non-positive chunk sizes', () => {
    expect(chunkPages([], 3)).toEqual([]);
    expect(chunkPages([1, 2], 0)).toEqual([[1], [2]]);
  });
});

describe('filename and size helpers', () => {
  it('ensures requested extension case-insensitively', () => {
    expect(ensureExtension('report', 'pdf')).toBe('report.pdf');
    expect(ensureExtension('report.PDF', '.pdf')).toBe('report.PDF');
    expect(ensureExtension('', '.pdf')).toBe('output.pdf');
  });

  it('strips final extension', () => {
    expect(stripExtension('archive.final.pdf')).toBe('archive.final');
    expect(stripExtension('README')).toBe('README');
  });

  it('formats bytes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1024 * 1024 * 1.25)).toBe('1.25 MB');
  });
});
