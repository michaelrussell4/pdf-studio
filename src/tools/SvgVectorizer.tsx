import { useCallback, useEffect, useRef, useState } from 'react';
import ImageTracer from 'imagetracerjs';
import { Copy, Download, FolderArchive, Grid, Trash2, Upload, Wand2, X } from 'lucide-react';
import { copyText, downloadText, downloadZip, type ZipEntry } from '../utils/download.ts';
import { formatBytes } from '../utils/imageHelpers.ts';
import { stripExtension } from '../utils/pdfHelpers.ts';
import { sanitizeSvgString } from '../utils/sanitize.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { RangeSlider } from '../components/RangeSlider.tsx';
import { useToast } from '../components/Toast.tsx';
import type { HandoffFile } from './BackgroundRemover.tsx';

export interface SvgVectorizerProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
  onSendFile?: (file: File, target: 'transparent' | 'compress' | 'pdf') => void;
}

interface VectorPreset {
  id: string;
  label: string;
  base: string;
  colors?: number;
}

const PRESETS: VectorPreset[] = [
  { id: 'posterized2', label: 'Posterized', base: 'posterized2' },
  { id: 'detailed', label: 'Detailed', base: 'detailed' },
  { id: 'curvy', label: 'Curvy', base: 'curvy' },
  { id: 'sharp', label: 'Sharp', base: 'sharp' },
  { id: 'grayscale', label: 'Grayscale', base: 'grayscale' },
  { id: 'silhouette', label: 'Silhouette (B&W)', base: 'sharp', colors: 2 },
];

interface QueuedRaster {
  id: string;
  file: File;
  name: string;
  previewUrl: string;
  width: number;
  height: number;
}

function traceElementToSvg(
  img: HTMLImageElement,
  presetId: string,
  colors: number,
  pathOmit: number,
  smoothness: number,
  maxDim: number,
): string {
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);

  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];
  const baseOpts = ImageTracer.optionpresets[preset.base] ?? {};
  const out = ImageTracer.imagedataToSVG(imageData, {
    ...baseOpts,
    numberofcolors: presetId === 'silhouette' ? 2 : colors,
    pathomit: pathOmit,
    ltres: smoothness,
    qtres: smoothness,
    viewbox: true,
    desc: false,
  });
  return sanitizeSvgString(out);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image'));
    img.src = url;
  });
}

export function SvgVectorizer({ active, incomingFile, onSendFile }: SvgVectorizerProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<QueuedRaster[]>([]);
  const handledNonceRef = useRef<number | null>(null);

  const [queue, setQueue] = useState<QueuedRaster[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preset, setPreset] = useState('posterized2');
  const [colors, setColors] = useState(8);
  const [pathOmit, setPathOmit] = useState(8);
  const [smoothness, setSmoothness] = useState(1);
  const [maxDim, setMaxDim] = useState(512);
  const [checkerBg, setCheckerBg] = useState(true);
  const [svgOutput, setSvgOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const activeItem = queue.find((q) => q.id === activeId) ?? null;

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    return () => {
      queueRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const addFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const valid = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
      if (valid.length === 0) {
        notify('Please choose PNG, JPG, or WebP images.', 'error');
        return;
      }

      const added: QueuedRaster[] = [];
      for (const file of valid) {
        const previewUrl = URL.createObjectURL(file);
        try {
          const img = await loadImage(previewUrl);
          added.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            name: file.name,
            previewUrl,
            width: img.naturalWidth,
            height: img.naturalHeight,
          });
        } catch {
          URL.revokeObjectURL(previewUrl);
        }
      }

      if (added.length === 0) {
        notify('Could not read the selected image(s).', 'error');
        return;
      }

      setQueue((prev) => [...prev, ...added]);
      setActiveId(added[0].id);
      notify(`Loaded ${added.length} image${added.length === 1 ? '' : 's'} for vectorizing.`);
    },
    [notify],
  );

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

  // Re-trace the active item whenever image or settings change
  useEffect(() => {
    if (!activeItem) {
      setSvgOutput('');
      return;
    }

    let cancelled = false;
    setBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        const img = await loadImage(activeItem.previewUrl);
        const svg = traceElementToSvg(img, preset, colors, pathOmit, smoothness, maxDim);
        if (!cancelled) setSvgOutput(svg);
      } catch (err) {
        if (!cancelled) notify(`Tracing failed: ${String(err)}`, 'error');
      } finally {
        if (!cancelled) setBusy(false);
      }
    }, 35);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeItem, preset, colors, pathOmit, smoothness, maxDim, notify]);

  const removeItem = (id: string) => {
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      const next = prev.filter((q) => q.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const clearAll = () => {
    queue.forEach((q) => URL.revokeObjectURL(q.previewUrl));
    setQueue([]);
    setActiveId(null);
    setSvgOutput('');
  };

  const handleBatchZip = async () => {
    if (queue.length === 0) return;
    setBatchBusy(true);
    try {
      const entries: ZipEntry[] = [];
      for (const item of queue) {
        const img = await loadImage(item.previewUrl);
        const svg = traceElementToSvg(img, preset, colors, pathOmit, smoothness, maxDim);
        entries.push({ name: `${stripExtension(item.name)}.svg`, data: svg });
        await yieldToMain();
      }
      await downloadZip(entries, 'vectorized-svgs.zip');
      notify(`Exported ${entries.length} SVGs to vectorized-svgs.zip.`);
    } catch (err) {
      notify(`Batch tracing failed: ${String(err)}`, 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Controls bar */}
      <div className="studio-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" />
              <span>Add Image(s)</span>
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
            {queue.length > 0 && (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setCheckerBg((v) => !v)}
                  aria-pressed={checkerBg}
                >
                  <Grid className="h-4 w-4" />
                  <span>{checkerBg ? 'Checkerboard' : 'Solid BG'}</span>
                </button>
                <button type="button" className="btn-danger" onClick={clearAll}>
                  <Trash2 className="h-4 w-4" />
                  <span>Clear</span>
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeItem && onSendFile && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => onSendFile(activeItem.file, 'transparent')}
                title="Remove background before tracing"
              >
                <Wand2 className="h-4 w-4" />
                <span>Remove BG</span>
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              disabled={!svgOutput}
              onClick={async () => {
                const ok = await copyText(svgOutput);
                notify(ok ? 'Copied SVG markup to clipboard.' : 'Clipboard copy failed.', ok ? 'success' : 'error');
              }}
            >
              <Copy className="h-4 w-4" />
              <span>Copy SVG</span>
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!svgOutput || !activeItem}
              onClick={() => {
                if (!activeItem) return;
                downloadText(svgOutput, `${stripExtension(activeItem.name)}.svg`, 'image/svg+xml');
                notify(`Downloaded ${stripExtension(activeItem.name)}.svg.`);
              }}
            >
              <Download className="h-4 w-4" />
              <span>Download .svg</span>
            </button>
            {queue.length > 1 && (
              <button
                type="button"
                className="btn-secondary"
                disabled={batchBusy}
                onClick={() => void handleBatchZip()}
              >
                <FolderArchive className="h-4 w-4" />
                <span>{batchBusy ? 'Tracing…' : `All (${queue.length}) ZIP`}</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 border-t pt-3.5 sm:grid-cols-2 lg:grid-cols-5" style={{ borderColor: 'var(--border-subtle)' }}>
          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: 'var(--text-sub)' }}>Preset</span>
            <select
              value={preset}
              onChange={(e) => {
                const next = e.target.value;
                setPreset(next);
                if (next === 'silhouette') setColors(2);
              }}
              className="field-input w-full"
            >
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <RangeSlider
            label="Colors"
            min={2}
            max={32}
            value={preset === 'silhouette' ? 2 : colors}
            disabled={preset === 'silhouette'}
            displayValue={preset === 'silhouette' ? '2' : String(colors)}
            onChange={(v) => setColors(v)}
          />

          <RangeSlider
            label="Path Simplify"
            min={0}
            max={32}
            value={pathOmit}
            displayValue={String(pathOmit)}
            onChange={(v) => setPathOmit(v)}
          />

          <RangeSlider
            label="Smoothness"
            min={0.5}
            max={4}
            step={0.5}
            value={smoothness}
            displayValue={smoothness.toFixed(1)}
            onChange={(v) => setSmoothness(v)}
          />

          <RangeSlider
            label="Trace Size"
            min={256}
            max={1024}
            step={64}
            value={maxDim}
            displayValue={`${maxDim}px`}
            onChange={(v) => setMaxDim(v)}
          />
        </div>
      </div>

      {/* Queue strip when multiple images loaded */}
      {queue.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {queue.map((item) => {
            const active = item.id === activeId;
            return (
              <div
                key={item.id}
                className="studio-subtle flex shrink-0 items-center gap-2 px-2.5 py-1.5 text-xs"
                style={{
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveId(item.id)}
                  className="flex items-center gap-2 text-left"
                >
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="h-8 w-8 rounded object-cover"
                  />
                  <div className="max-w-[130px]">
                    <div className="truncate font-medium" style={{ color: 'var(--text-main)' }}>
                      {item.name}
                    </div>
                    <div className="tabular-nums text-[10px]" style={{ color: 'var(--text-sub)' }}>
                      {item.width}×{item.height}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  className="btn-icon !h-6 !w-6"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => removeItem(item.id)}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Dropzone / Side-by-side comparison */}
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
        {!activeItem ? (
          <button
            type="button"
            data-active={dragActive}
            onClick={() => fileRef.current?.click()}
            className="dropzone flex min-h-[340px] w-full cursor-pointer flex-col items-center justify-center gap-3 p-10 text-center"
          >
            <div
              className="flex h-14 w-14 items-center justify-center rounded-2xl"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Upload className="h-7 w-7" />
            </div>
            <div>
              <div className="text-base font-semibold" style={{ color: 'var(--text-main)' }}>
                Drop raster images to trace into SVG
              </div>
              <p className="mt-1 max-w-md text-sm" style={{ color: 'var(--text-sub)' }}>
                Works great for logos, icons, sketches, and flat graphics. Upload multiple files
                to batch-vectorize and download as a ZIP.
              </p>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2 text-xs">
              <span className="btn-secondary pointer-events-none">Browse Images</span>
              <span className="kbd-hint">Ctrl+V</span>
              <span style={{ color: 'var(--text-sub)' }}>to paste</span>
            </div>
          </button>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <section className="studio-card flex flex-col overflow-hidden">
              <div
                className="flex items-center justify-between border-b px-4 py-2.5 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="font-semibold" style={{ color: 'var(--text-main)' }}>
                  Original Raster
                </span>
                <span className="tabular-nums" style={{ color: 'var(--text-sub)' }}>
                  {activeItem.width}×{activeItem.height} • {formatBytes(activeItem.file.size)}
                </span>
              </div>
              <div
                className={`flex min-h-[340px] flex-1 items-center justify-center p-5 ${checkerBg ? 'checkerboard' : 'bg-white'}`}
              >
                <img
                  src={activeItem.previewUrl}
                  alt={activeItem.name}
                  className="max-h-[52vh] max-w-full rounded object-contain"
                />
              </div>
            </section>

            <section className="studio-card flex flex-col overflow-hidden">
              <div
                className="flex items-center justify-between border-b px-4 py-2.5 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="font-semibold" style={{ color: 'var(--text-main)' }}>
                  Vectorized SVG
                </span>
                <span className="tabular-nums" style={{ color: 'var(--text-sub)' }}>
                  {busy ? 'Tracing…' : svgOutput ? `${formatBytes(svgOutput.length)} SVG` : '—'}
                </span>
              </div>
              <div
                className={`flex min-h-[340px] flex-1 items-center justify-center p-5 ${checkerBg ? 'checkerboard' : 'bg-white'}`}
              >
                {busy ? (
                  <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-sub)' }}>
                    <span
                      className="h-4 w-4 animate-spin rounded-full border-2"
                      style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }}
                    />
                    <span>Tracing paths…</span>
                  </div>
                ) : (
                  <div
                    className="flex w-full items-center justify-center [&>svg]:h-auto [&>svg]:max-h-[52vh] [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: svgOutput }}
                  />
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
