import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Eye, FolderArchive, RefreshCw, Trash2, Upload, Wand2, X } from 'lucide-react';
import { downloadBlob, downloadZip } from '../utils/download.ts';
import { computeTargetDimensions, formatBytes, percentSaved } from '../utils/imageHelpers.ts';
import { stripExtension } from '../utils/pdfHelpers.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { useToast } from '../components/Toast.tsx';
import { ModalDialog } from '../components/ModalDialog.tsx';
import { RangeSlider } from '../components/RangeSlider.tsx';
import type { HandoffFile } from './BackgroundRemover.tsx';

export interface ImageCompressorProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
  onSendFile?: (file: File, target: 'transparent' | 'svg' | 'pdf') => void;
}

type OutputMime = 'image/webp' | 'image/jpeg' | 'image/png';

interface SourceEntry {
  id: string;
  file: File;
  originalUrl: string;
}

interface CompressedEntry {
  id: string;
  name: string;
  originalSize: number;
  originalWidth: number;
  originalHeight: number;
  newWidth: number;
  newHeight: number;
  blob: Blob;
  originalUrl: string;
  previewUrl: string;
}

const SIZE_PRESETS = [
  { label: 'Original', w: 0, h: 0 },
  { label: '1920×1080', w: 1920, h: 1080 },
  { label: '1280×720', w: 1280, h: 720 },
  { label: '800×800', w: 800, h: 800 },
];

export function ImageCompressor({ active, incomingFile, onSendFile }: ImageCompressorProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const sourcesRef = useRef<SourceEntry[]>([]);
  const itemsRef = useRef<CompressedEntry[]>([]);
  const runIdRef = useRef(0);
  const handledNonceRef = useRef<number | null>(null);
  const skipNextAutoRef = useRef(true);

  const [sources, setSources] = useState<SourceEntry[]>([]);
  const [items, setItems] = useState<CompressedEntry[]>([]);
  const [maxWidth, setMaxWidth] = useState(1920);
  const [maxHeight, setMaxHeight] = useState(1080);
  const [format, setFormat] = useState<OutputMime>('image/webp');
  const [quality, setQuality] = useState(0.8);
  const [jpegBg, setJpegBg] = useState('#ffffff');
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [inspectItem, setInspectItem] = useState<CompressedEntry | null>(null);

  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    return () => {
      sourcesRef.current.forEach((s) => URL.revokeObjectURL(s.originalUrl));
      itemsRef.current.forEach((i) => URL.revokeObjectURL(i.previewUrl));
    };
  }, []);

  const processBatch = useCallback(
    async (
      sourceList: SourceEntry[],
      mw = maxWidth,
      mh = maxHeight,
      fmt = format,
      q = quality,
      bg = jpegBg,
    ) => {
      if (sourceList.length === 0) {
        runIdRef.current += 1;
        setItems((prev) => {
          prev.forEach((p) => URL.revokeObjectURL(p.previewUrl));
          return [];
        });
        return;
      }

      const myRun = ++runIdRef.current;
      setBusy(true);
      const results: CompressedEntry[] = [];
      try {
        for (const src of sourceList) {
          if (myRun !== runIdRef.current) {
            results.forEach((r) => URL.revokeObjectURL(r.previewUrl));
            return;
          }
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error(`Unable to decode ${src.file.name}`));
            el.src = src.originalUrl;
          });

          const target = computeTargetDimensions(img.naturalWidth, img.naturalHeight, mw, mh);
          const canvas = document.createElement('canvas');
          canvas.width = target.width;
          canvas.height = target.height;
          const ctx = canvas.getContext('2d')!;
          if (fmt === 'image/jpeg') {
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, target.width, target.height);
          }
          ctx.drawImage(img, 0, 0, target.width, target.height);

          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, fmt, fmt === 'image/png' ? undefined : q),
          );

          if (blob) {
            const ext = fmt === 'image/jpeg' ? 'jpg' : fmt === 'image/webp' ? 'webp' : 'png';
            results.push({
              id: src.id,
              name: `${stripExtension(src.file.name)}.${ext}`,
              originalSize: src.file.size,
              originalWidth: img.naturalWidth,
              originalHeight: img.naturalHeight,
              newWidth: target.width,
              newHeight: target.height,
              blob,
              originalUrl: src.originalUrl,
              previewUrl: URL.createObjectURL(blob),
            });
          }
          await yieldToMain();
        }

        if (myRun !== runIdRef.current) {
          results.forEach((r) => URL.revokeObjectURL(r.previewUrl));
          return;
        }

        setItems((prev) => {
          prev.forEach((p) => URL.revokeObjectURL(p.previewUrl));
          return results;
        });
      } catch (err) {
        if (myRun === runIdRef.current) {
          notify(`Compression failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      } finally {
        if (myRun === runIdRef.current) {
          setBusy(false);
        }
      }
    },
    [maxWidth, maxHeight, format, quality, jpegBg, notify],
  );

  const addFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const valid = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
      if (valid.length === 0) {
        notify('Please select valid image files (PNG, JPG, WebP, BMP).', 'error');
        return;
      }

      const added: SourceEntry[] = valid.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        originalUrl: URL.createObjectURL(file),
      }));

      const nextSources = [...sourcesRef.current, ...added];
      skipNextAutoRef.current = true;
      setSources(nextSources);
      await processBatch(nextSources);
      notify(`Processed ${valid.length} image${valid.length === 1 ? '' : 's'}.`);
    },
    [processBatch, notify],
  );

  // Auto-reprocess smoothly when settings change
  useEffect(() => {
    if (skipNextAutoRef.current) {
      skipNextAutoRef.current = false;
      return;
    }
    if (sources.length === 0) return;
    const timer = window.setTimeout(() => {
      void processBatch(sources, maxWidth, maxHeight, format, quality, jpegBg);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [maxWidth, maxHeight, format, quality, jpegBg, sources, processBatch]);

  // Accept cross-tool handoff files
  useEffect(() => {
    if (!incomingFile || handledNonceRef.current === incomingFile.nonce) return;
    handledNonceRef.current = incomingFile.nonce;
    void addFiles([incomingFile.file]);
  }, [incomingFile, addFiles]);

  // Ctrl+V paste support while tab is active
  usePasteFiles(
    active,
    (files) => void addFiles(files),
    (f) => f.type.startsWith('image/'),
  );

  const removeItem = (id: string) => {
    const srcTarget = sources.find((s) => s.id === id);
    if (srcTarget) URL.revokeObjectURL(srcTarget.originalUrl);
    const itemTarget = items.find((i) => i.id === id);
    if (itemTarget) URL.revokeObjectURL(itemTarget.previewUrl);

    setSources((prev) => prev.filter((s) => s.id !== id));
    setItems((prev) => prev.filter((i) => i.id !== id));
  };

  const clearAll = () => {
    sources.forEach((s) => URL.revokeObjectURL(s.originalUrl));
    items.forEach((i) => URL.revokeObjectURL(i.previewUrl));
    setSources([]);
    setItems([]);
  };

  const handleDownloadZip = async () => {
    if (items.length === 0) return;
    await downloadZip(
      items.map((item) => ({ name: item.name, data: item.blob })),
      'compressed-images.zip',
    );
    notify(`Downloaded ${items.length} file${items.length === 1 ? '' : 's'} as compressed-images.zip.`);
  };

  const totalOrig = items.reduce((sum, i) => sum + i.originalSize, 0);
  const totalNew = items.reduce((sum, i) => sum + i.blob.size, 0);
  const totalSaved = percentSaved(totalOrig, totalNew);

  return (
    <div className="space-y-4">
      {/* Settings panel */}
      <div className="studio-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="h-4 w-4" />
              <span>Add Images</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <span className="text-xs" style={{ color: 'var(--text-sub)' }}>
              Presets:
            </span>
            {SIZE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="btn-secondary !px-2.5 !py-1 !text-xs"
                onClick={() => {
                  skipNextAutoRef.current = true;
                  setMaxWidth(preset.w);
                  setMaxHeight(preset.h);
                  if (sources.length > 0) {
                    void processBatch(sources, preset.w, preset.h, format, quality, jpegBg);
                  }
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn-secondary"
            disabled={sources.length === 0 || busy}
            onClick={() => void processBatch(sources)}
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            <span>{busy ? 'Updating…' : 'Re-process'}</span>
          </button>
        </div>

        <div
          className="grid grid-cols-1 gap-4 border-t pt-3.5 sm:grid-cols-2 lg:grid-cols-5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: 'var(--text-sub)' }}>
              Output Format
            </span>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as OutputMime)}
              className="field-input w-full"
            >
              <option value="image/webp">WebP (smallest)</option>
              <option value="image/jpeg">JPEG</option>
              <option value="image/png">PNG (lossless)</option>
            </select>
          </label>

          <RangeSlider
            label="Quality"
            min={0.1}
            max={1}
            step={0.05}
            value={quality}
            disabled={format === 'image/png'}
            displayValue={format === 'image/png' ? 'Lossless' : `${Math.round(quality * 100)}%`}
            onChange={(v) => setQuality(v)}
          />

          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: 'var(--text-sub)' }}>
              Max Width (0 = none)
            </span>
            <input
              type="number"
              min={0}
              max={10000}
              value={maxWidth}
              onChange={(e) => setMaxWidth(Math.max(0, Number(e.target.value) || 0))}
              className="field-input w-full tabular-nums"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: 'var(--text-sub)' }}>
              Max Height (0 = none)
            </span>
            <input
              type="number"
              min={0}
              max={10000}
              value={maxHeight}
              onChange={(e) => setMaxHeight(Math.max(0, Number(e.target.value) || 0))}
              className="field-input w-full tabular-nums"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: 'var(--text-sub)' }}>
              JPEG Background
            </span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={jpegBg}
                disabled={format !== 'image/jpeg'}
                onChange={(e) => setJpegBg(e.target.value)}
                className="h-9 w-12 cursor-pointer rounded border p-0.5 disabled:opacity-40"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
              />
              <span className="tabular-nums" style={{ color: 'var(--text-sub)' }}>
                {format === 'image/jpeg' ? jpegBg : 'Transparent OK'}
              </span>
            </div>
          </label>
        </div>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        <button
          type="button"
          data-active={dragActive}
          onClick={() => fileRef.current?.click()}
          className={`dropzone flex w-full cursor-pointer flex-col items-center justify-center gap-2 text-center ${
            items.length === 0 ? 'min-h-[260px] p-10' : 'p-5'
          }`}
        >
          <Upload className={items.length === 0 ? 'h-8 w-8' : 'h-5 w-5'} style={{ color: 'var(--accent)' }} />
          <div className="text-sm font-semibold" style={{ color: 'var(--text-main)' }}>
            {items.length === 0
              ? 'Drop multiple PNG, JPG, WebP, or BMP files here'
              : 'Drop more images here to add to the batch'}
          </div>
          {items.length === 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-sub)' }}>
              <span>Live auto-compression via HTML5 Canvas.</span>
              <span className="kbd-hint">Ctrl+V</span>
              <span>to paste</span>
            </div>
          )}
        </button>
      </div>

      {/* Results list */}
      {items.length > 0 && (
        <div className="studio-card overflow-hidden">
          <div
            className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-sm tabular-nums" style={{ color: 'var(--text-sub)' }}>
              <strong style={{ color: 'var(--text-main)' }}>{items.length}</strong> file
              {items.length === 1 ? '' : 's'} • {formatBytes(totalOrig)} →{' '}
              <strong style={{ color: 'var(--text-main)' }}>{formatBytes(totalNew)}</strong>{' '}
              <span
                className="ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold"
                style={{
                  backgroundColor: totalSaved >= 0 ? 'var(--success-soft)' : 'var(--danger-soft)',
                  color: totalSaved >= 0 ? 'var(--success)' : 'var(--danger)',
                }}
              >
                {totalSaved >= 0 ? `-${totalSaved}% saved` : `+${Math.abs(totalSaved)}% larger`}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-danger" onClick={clearAll}>
                <Trash2 className="h-4 w-4" />
                <span>Clear All</span>
              </button>
              <button type="button" className="btn-primary" onClick={() => void handleDownloadZip()}>
                <FolderArchive className="h-4 w-4" />
                <span>Download All (.zip)</span>
              </button>
            </div>
          </div>

          <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {items.map((item) => {
              const saved = percentSaved(item.originalSize, item.blob.size);
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setInspectItem(item)}
                      className="checkerboard h-12 w-12 shrink-0 overflow-hidden rounded-lg border"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title="Click to compare original vs compressed"
                    >
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium" style={{ color: 'var(--text-main)' }}>
                        {item.name}
                      </div>
                      <div className="tabular-nums text-xs" style={{ color: 'var(--text-sub)' }}>
                        {item.originalWidth}×{item.originalHeight} → {item.newWidth}×{item.newHeight}{' '}
                        • {formatBytes(item.originalSize)} → {formatBytes(item.blob.size)}{' '}
                        <span
                          className="font-semibold"
                          style={{ color: saved >= 0 ? 'var(--success)' : 'var(--warning)' }}
                        >
                          ({saved >= 0 ? `-${saved}%` : `+${Math.abs(saved)}%`})
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {onSendFile && (
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => {
                          const src = sources.find((s) => s.id === item.id);
                          if (src) onSendFile(src.file, 'transparent');
                        }}
                        title="Make background transparent"
                        aria-label={`Make ${item.name} background transparent`}
                      >
                        <Wand2 className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setInspectItem(item)}
                      title="Compare before & after"
                      aria-label={`Inspect ${item.name}`}
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                      onClick={() => downloadBlob(item.blob, item.name)}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download</span>
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      style={{ color: 'var(--danger)' }}
                      onClick={() => removeItem(item.id)}
                      aria-label={`Remove ${item.name}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Inspect modal */}
      <ModalDialog
        open={inspectItem !== null}
        onClose={() => setInspectItem(null)}
        title={inspectItem ? inspectItem.name : 'Image Comparison'}
        subtitle={
          inspectItem
            ? `${formatBytes(inspectItem.originalSize)} → ${formatBytes(inspectItem.blob.size)} (${percentSaved(inspectItem.originalSize, inspectItem.blob.size) >= 0 ? `-${percentSaved(inspectItem.originalSize, inspectItem.blob.size)}%` : `+${Math.abs(percentSaved(inspectItem.originalSize, inspectItem.blob.size))}%`})`
            : undefined
        }
        footer={
          inspectItem ? (
            <>
              {onSendFile && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    const src = sources.find((s) => s.id === inspectItem.id);
                    if (src) {
                      onSendFile(src.file, 'transparent');
                      setInspectItem(null);
                    }
                  }}
                >
                  <Wand2 className="h-4 w-4" />
                  <span>Make Transparent</span>
                </button>
              )}
              <button
                type="button"
                className="btn-primary"
                onClick={() => downloadBlob(inspectItem.blob, inspectItem.name)}
              >
                <Download className="h-4 w-4" />
                <span>Download {inspectItem.name}</span>
              </button>
            </>
          ) : undefined
        }
      >
        {inspectItem && (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs" style={{ color: 'var(--text-sub)' }}>
                <span className="font-semibold" style={{ color: 'var(--text-main)' }}>Original</span>
                <span className="tabular-nums">
                  {inspectItem.originalWidth}×{inspectItem.originalHeight} • {formatBytes(inspectItem.originalSize)}
                </span>
              </div>
              <div className="checkerboard flex min-h-[240px] items-center justify-center overflow-hidden rounded-lg p-3">
                <img
                  src={inspectItem.originalUrl}
                  alt="Original"
                  className="max-h-[55vh] max-w-full rounded object-contain"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs" style={{ color: 'var(--text-sub)' }}>
                <span className="font-semibold" style={{ color: 'var(--text-main)' }}>Compressed</span>
                <span className="tabular-nums">
                  {inspectItem.newWidth}×{inspectItem.newHeight} • {formatBytes(inspectItem.blob.size)}
                </span>
              </div>
              <div className="checkerboard flex min-h-[240px] items-center justify-center overflow-hidden rounded-lg p-3">
                <img
                  src={inspectItem.previewUrl}
                  alt="Compressed"
                  className="max-h-[55vh] max-w-full rounded object-contain"
                />
              </div>
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
