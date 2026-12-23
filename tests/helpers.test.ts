import { describe, expect, it } from 'vitest';
import { chunkPages, ensureExtension, parsePageRange, stripExtension } from '../src/utils/pdfHelpers.ts';
import { computeTargetDimensions, formatBytes, percentSaved } from '../src/utils/imageHelpers.ts';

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

describe('filename helpers', () => {
  it('ensures requested extension case-insensitively', () => {
    expect(ensureExtension('report', 'pdf')).toBe('report.pdf');
    expect(ensureExtension('report.PDF', '.pdf')).toBe('report.PDF');
    expect(ensureExtension('', '.pdf')).toBe('output.pdf');
  });

  it('strips final extension', () => {
    expect(stripExtension('photo.final.png')).toBe('photo.final');
    expect(stripExtension('README')).toBe('README');
  });
});

describe('computeTargetDimensions', () => {
  it('fits within bounding box while preserving aspect ratio', () => {
    expect(computeTargetDimensions(4000, 2000, 1000, 1000)).toEqual({ width: 1000, height: 500 });
    expect(computeTargetDimensions(1000, 2000, 1000, 500)).toEqual({ width: 250, height: 500 });
  });

  it('never upscales smaller images', () => {
    expect(computeTargetDimensions(640, 480, 1920, 1080)).toEqual({ width: 640, height: 480 });
  });

  it('treats 0 max dimensions as unconstrained', () => {
    expect(computeTargetDimensions(2560, 1440, 0, 0)).toEqual({ width: 2560, height: 1440 });
    expect(computeTargetDimensions(2560, 1440, 1280, 0)).toEqual({ width: 1280, height: 720 });
  });
});

describe('formatBytes and percentSaved', () => {
  it('formats bytes into readable units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB');
  });

  it('calculates rounded percentage saved', () => {
    expect(percentSaved(1000, 250)).toBe(75);
    expect(percentSaved(1000, 1200)).toBe(-20);
    expect(percentSaved(0, 100)).toBe(0);
  });
});
