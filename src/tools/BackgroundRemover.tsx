import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Columns2,
  Copy,
  Crop,
  Download,
  Eraser,
  Eye,
  FolderArchive,
  Pipette,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { copyImageBlob, downloadBlob, downloadZip, type ZipEntry } from '../utils/download.ts';
import { computeTargetDimensions, formatBytes } from '../utils/imageHelpers.ts';
import { stripExtension } from '../utils/pdfHelpers.ts';
import {
  applyBackgroundTransparency,
  detectBackgroundColor,
  hexToRgb,
  rgbToHex,
  scaleNormalizedSeeds,
  type CropBox,
  type NormalizedSeed,
  type RemovalMode,
  type RgbColor,
} from '../utils/transparency.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { RangeSlider } from '../components/RangeSlider.tsx';
import { useToast } from '../components/Toast.tsx';

export interface HandoffFile {
  file: File;
  nonce: number;
}

export interface BackgroundRemoverProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
  onSendFile?: (file: File, target: 'pdf' | 'svg' | 'compress') => void;
}

type ExportFormat = 'image/png' | 'image/webp';
type ClickTool = 'wand' | 'eyedropper';
type BackdropStyle = 'checker' | 'dark' | 'light' | 'indigo';

interface ItemSettings {
  mode: RemovalMode;
  targetHex: string;
  tolerance: number;
  softness: number;
  defringe: boolean;
  trimTransparent: boolean;
  trimPadding: number;
}

interface QueuedImage {
  id: string;
  file: File;
  name: string;
  originalUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  previewWidth: number;
  previewHeight: number;
  previewImageData: ImageData;
  detectedColor: RgbColor;
  settings: ItemSettings;
  seeds: NormalizedSeed[];
}

interface PreviewStats {
  outWidth: number;
  outHeight: number;
  transparentPct: number;
  cropped: boolean;
}

const PREVIEW_MAX_DIM = 1280;

const BACKDROPS: Array<{ id: BackdropStyle; label: string; swatchClass: string }> = [
  { id: 'checker', label: 'Checkerboard', swatchClass: 'checkerboard' },
  { id: 'dark', label: 'Dark backdrop', swatchClass: 'bg-slate-900' },
  { id: 'light', label: 'Light backdrop', swatchClass: 'bg-white' },
  { id: 'indigo', label: 'Indigo backdrop', swatchClass: 'bg-indigo-600' },
];

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unable to decode image'));
    img.src = url;
  });
}

async function decodeToPreview(
  url: string,
): Promise<{
  naturalWidth: number;
  naturalHeight: number;
  previewWidth: number;
  previewHeight: number;
  previewImageData: ImageData;
  detectedColor: RgbColor;
}> {
  const img = await loadImage(url);
  const naturalWidth = img.naturalWidth;
  const naturalHeight = img.naturalHeight;
  const target = computeTargetDimensions(naturalWidth, naturalHeight, PREVIEW_MAX_DIM, PREVIEW_MAX_DIM);
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, target.width, target.height);
  const previewImageData = ctx.getImageData(0, 0, target.width, target.height);
  const detectedColor = detectBackgroundColor(previewImageData.data, target.width, target.height);
  return {
    naturalWidth,
    naturalHeight,
    previewWidth: target.width,
    previewHeight: target.height,
    previewImageData,
    detectedColor,
  };
}

async function renderFullResBlob(item: QueuedImage, mime: ExportFormat): Promise<Blob> {
  const img = await loadImage(item.originalUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const sourceData = ctx.getImageData(0, 0, canvas.width, canvas.height);

  const result = applyBackgroundTransparency(sourceData.data, canvas.width, canvas.height, {
    mode: item.settings.mode,
    targetColor: hexToRgb(item.settings.targetHex),
    tolerance: item.settings.tolerance,
    softness: item.settings.softness,
    defringe: item.settings.defringe,
    seeds: scaleNormalizedSeeds(item.seeds, canvas.width, canvas.height),
    trimTransparent: item.settings.trimTransparent,
    trimPadding: item.settings.trimPadding,
  });

  canvas.width = result.width;
  canvas.height = result.height;
  const outCtx = canvas.getContext('2d')!;
  outCtx.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, mime, mime === 'image/webp' ? 0.94 : undefined),
  );
  if (!blob) throw new Error('Failed to encode transparent image');
  return blob;
}

export function BackgroundRemover({ active, incomingFile, onSendFile }: BackgroundRemoverProps) {
  const { notify, announce } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<QueuedImage[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const handledNonceRef = useRef<number | null>(null);
  const lastCropBoxRef = useRef<CropBox>({ x: 0, y: 0, width: 1, height: 1 });

  const [queue, setQueue] = useState<QueuedImage[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [clickTool, setClickTool] = useState<ClickTool>('wand');
  const [backdrop, setBackdrop] = useState<BackdropStyle>('checker');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('image/png');
  const [splitCompare, setSplitCompare] = useState(false);
  const [splitPos, setSplitPos] = useState(50);
  const [peekOriginal, setPeekOriginal] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [stats, setStats] = useState<PreviewStats>({
    outWidth: 0,
    outHeight: 0,
    transparentPct: 0,
    cropped: false,
  });

  const activeItem = queue.find((q) => q.id === activeId) ?? null;

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    return () => {
      queueRef.current.forEach((item) => URL.revokeObjectURL(item.originalUrl));
    };
  }, []);

  const addFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const valid = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
      if (valid.length === 0) {
        notify('Please choose PNG, JPG, WebP, or BMP images.', 'error');
        return;
      }

      const added: QueuedImage[] = [];
      for (const file of valid) {
        const originalUrl = URL.createObjectURL(file);
        try {
          const decoded = await decodeToPreview(originalUrl);
          added.push({
            id: makeId(),
            file,
            name: file.name,
            originalUrl,
            ...decoded,
            settings: {
              mode: 'flood',
              targetHex: rgbToHex(decoded.detectedColor),
              tolerance: 18,
              softness: 10,
              defringe: true,
              trimTransparent: false,
              trimPadding: 8,
            },
            seeds: [],
          });
        } catch {
          URL.revokeObjectURL(originalUrl);
        }
        await yieldToMain();
      }

      if (added.length === 0) {
        notify('Could not read the selected image(s).', 'error');
        return;
      }

      setQueue((prev) => [...prev, ...added]);
      setActiveId(added[0].id);
      notify(`Loaded ${added.length} image${added.length === 1 ? '' : 's'} — background auto-detected.`);
    },
    [notify],
  );

  // Accept cross-tool handoff files
  useEffect(() => {
    if (!incomingFile || handledNonceRef.current === incomingFile.nonce) return;
    handledNonceRef.current = incomingFile.nonce;
    void addFiles([incomingFile.file]);
  }, [incomingFile, addFiles]);

  // Ctrl+V paste support while this tab is visible
  usePasteFiles(
    active,
    (files) => void addFiles(files),
    (f) => f.type.startsWith('image/'),
  );

  const updateActiveSettings = useCallback(
    (patch: Partial<ItemSettings>) => {
      if (!activeId) return;
      setQueue((prev) =>
        prev.map((item) =>
          item.id === activeId ? { ...item, settings: { ...item.settings, ...patch } } : item,
        ),
      );
    },
    [activeId],
  );

  const applyPreset = (preset: 'auto' | 'white' | 'black' | 'logo' | 'green') => {
    if (!activeItem) return;
    const autoHex = rgbToHex(activeItem.detectedColor);
    if (preset === 'auto') {
      updateActiveSettings({
        mode: 'flood',
        targetHex: autoHex,
        tolerance: 18,
        softness: 10,
        defringe: true,
        trimTransparent: false,
      });
    } else if (preset === 'white') {
      updateActiveSettings({
        mode: 'flood',
        targetHex: '#ffffff',
        tolerance: 16,
        softness: 8,
        defringe: true,
      });
    } else if (preset === 'black') {
      updateActiveSettings({
        mode: 'flood',
        targetHex: '#000000',
        tolerance: 16,
        softness: 8,
        defringe: true,
      });
    } else if (preset === 'logo') {
      updateActiveSettings({
        mode: 'global',
        targetHex: autoHex,
        tolerance: 22,
        softness: 12,
        defringe: true,
        trimTransparent: true,
      });
    } else if (preset === 'green') {
      updateActiveSettings({
        mode: 'global',
        targetHex: '#00b140',
        tolerance: 28,
        softness: 12,
        defringe: true,
      });
    }
    announce(`Applied ${preset} background removal preset`);
  };

  // Live preview render on requestAnimationFrame
  useEffect(() => {
    if (!activeItem) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rafId = window.requestAnimationFrame(() => {
      const { previewImageData, previewWidth, previewHeight, settings, seeds } = activeItem;
      const result = applyBackgroundTransparency(previewImageData.data, previewWidth, previewHeight, {
        mode: settings.mode,
        targetColor: hexToRgb(settings.targetHex),
        tolerance: settings.tolerance,
        softness: settings.softness,
        defringe: settings.defringe,
        seeds: scaleNormalizedSeeds(seeds, previewWidth, previewHeight),
        trimTransparent: settings.trimTransparent,
        trimPadding: settings.trimPadding,
      });

      lastCropBoxRef.current = result.cropBox;

      canvas.width = result.width;
      canvas.height = result.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
      }

      // Draw aligned cropped original onto the comparison canvas
      const origCanvas = origCanvasRef.current;
      if (origCanvas) {
        origCanvas.width = result.width;
        origCanvas.height = result.height;
        const octx = origCanvas.getContext('2d');
        if (octx) {
          const tempCanvas = document.createElement('canvas');
          tempCanvas.width = previewWidth;
          tempCanvas.height = previewHeight;
          const tctx = tempCanvas.getContext('2d');
          if (tctx) {
            tctx.putImageData(previewImageData, 0, 0);
            octx.drawImage(
              tempCanvas,
              result.cropBox.x,
              result.cropBox.y,
              result.cropBox.width,
              result.cropBox.height,
              0,
              0,
              result.width,
              result.height,
            );
          }
        }
      }

      const scaleX = activeItem.naturalWidth / previewWidth;
      const scaleY = activeItem.naturalHeight / previewHeight;
      setStats({
        outWidth: result.cropped ? Math.round(result.width * scaleX) : activeItem.naturalWidth,
        outHeight: result.cropped ? Math.round(result.height * scaleY) : activeItem.naturalHeight,
        transparentPct:
          result.totalPixels > 0
            ? Math.round((result.transparentPixels / result.totalPixels) * 100)
            : 0,
        cropped: result.cropped,
      });
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [activeItem]);

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!activeItem) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const localX = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const localY = ((event.clientY - rect.top) / rect.height) * canvas.height;
    const crop = lastCropBoxRef.current;
    const srcX = Math.max(0, Math.min(activeItem.previewWidth - 1, Math.round(crop.x + localX)));
    const srcY = Math.max(0, Math.min(activeItem.previewHeight - 1, Math.round(crop.y + localY)));

    const idx = (srcY * activeItem.previewWidth + srcX) * 4;
    const d = activeItem.previewImageData.data;
    const picked: RgbColor = { r: d[idx], g: d[idx + 1], b: d[idx + 2] };

    if (clickTool === 'eyedropper') {
      const hex = rgbToHex(picked);
      updateActiveSettings({ targetHex: hex });
      notify(`Picked target color ${hex.toUpperCase()}.`, 'info');
      return;
    }

    // Magic Wand: punch out this pixel's connected pocket
    const nx = activeItem.previewWidth > 1 ? srcX / (activeItem.previewWidth - 1) : 0;
    const ny = activeItem.previewHeight > 1 ? srcY / (activeItem.previewHeight - 1) : 0;
    const seed: NormalizedSeed = { id: makeId(), nx, ny, color: picked };

    setQueue((prev) =>
      prev.map((item) =>
        item.id === activeItem.id
          ? {
              ...item,
              settings: { ...item.settings, mode: 'flood' },
              seeds: [...item.seeds, seed],
            }
          : item,
      ),
    );
    announce(`Added erase point at ${rgbToHex(picked)}`);
  };

  const undoSeed = () => {
    if (!activeItem || activeItem.seeds.length === 0) return;
    setQueue((prev) =>
      prev.map((item) =>
        item.id === activeItem.id ? { ...item, seeds: item.seeds.slice(0, -1) } : item,
      ),
    );
  };

  const resetSeeds = () => {
    if (!activeItem || activeItem.seeds.length === 0) return;
    setQueue((prev) =>
      prev.map((item) => (item.id === activeItem.id ? { ...item, seeds: [] } : item)),
    );
  };

  const removeItem = (id: string) => {
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target) URL.revokeObjectURL(target.originalUrl);
      const next = prev.filter((q) => q.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const clearAll = () => {
    queue.forEach((q) => URL.revokeObjectURL(q.originalUrl));
    setQueue([]);
    setActiveId(null);
  };

  const handleDownloadActive = async () => {
    if (!activeItem) return;
    setExportBusy(true);
    try {
      const blob = await renderFullResBlob(activeItem, exportFormat);
      const ext = exportFormat === 'image/webp' ? 'webp' : 'png';
      const outName = `${stripExtension(activeItem.name)}-transparent.${ext}`;
      downloadBlob(blob, outName);
      notify(`Downloaded ${outName} (${formatBytes(blob.size)}).`);
    } catch (err) {
      notify(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyPng = async () => {
    if (!activeItem) return;
    setExportBusy(true);
    try {
      const blob = await renderFullResBlob(activeItem, 'image/png');
      const ok = await copyImageBlob(blob);
      notify(
        ok ? 'Copied transparent PNG to clipboard.' : 'Clipboard image copy is not supported in this browser.',
        ok ? 'success' : 'error',
      );
    } catch (err) {
      notify(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const handleBatchZip = async () => {
    if (queue.length === 0) return;
    setBatchBusy(true);
    try {
      const entries: ZipEntry[] = [];
      const ext = exportFormat === 'image/webp' ? 'webp' : 'png';
      for (const item of queue) {
        const blob = await renderFullResBlob(item, exportFormat);
        entries.push({ name: `${stripExtension(item.name)}-transparent.${ext}`, data: blob });
        await yieldToMain();
      }
      await downloadZip(entries, 'transparent-images.zip');
      notify(`Exported ${entries.length} transparent images to transparent-images.zip.`);
    } catch (err) {
      notify(`Batch export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSendTo = async (target: 'svg' | 'compress') => {
    if (!activeItem || !onSendFile) return;
    setExportBusy(true);
    try {
      const blob = await renderFullResBlob(activeItem, 'image/png');
      const file = new File([blob], `${stripExtension(activeItem.name)}-transparent.png`, {
        type: 'image/png',
      });
      onSendFile(file, target);
      notify(`Sent transparent PNG to ${target === 'svg' ? 'Raster to SVG' : 'Image Compressor'}.`, 'info');
    } catch (err) {
      notify(`Handoff failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const backdropClass =
    backdrop === 'checker'
      ? 'checkerboard'
      : backdrop === 'dark'
        ? 'bg-slate-900'
        : backdrop === 'light'
          ? 'bg-white'
          : 'bg-indigo-600';

  const settings = activeItem?.settings;

  return (
    <div className="space-y-4">
      {/* Top control card */}
      <div className="studio-card space-y-3.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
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

            {activeItem && (
              <>
                <span className="ml-1 hidden text-xs sm:inline" style={{ color: 'var(--text-dim)' }}>
                  Presets:
                </span>
                <button type="button" className="tool-pill" onClick={() => applyPreset('auto')}>
                  Auto
                </button>
                <button type="button" className="tool-pill" onClick={() => applyPreset('white')}>
                  White BG
                </button>
                <button type="button" className="tool-pill" onClick={() => applyPreset('black')}>
                  Black BG
                </button>
                <button type="button" className="tool-pill" onClick={() => applyPreset('logo')}>
                  Logo + Trim
                </button>
                <button type="button" className="tool-pill" onClick={() => applyPreset('green')}>
                  Green Screen
                </button>
                <button type="button" className="btn-danger !px-2.5 !py-1.5 !text-xs" onClick={clearAll}>
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear</span>
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="segmented" role="group" aria-label="Export format">
              <button
                type="button"
                className="segmented-btn !px-2.5 !py-1"
                aria-pressed={exportFormat === 'image/png'}
                onClick={() => setExportFormat('image/png')}
              >
                PNG
              </button>
              <button
                type="button"
                className="segmented-btn !px-2.5 !py-1"
                aria-pressed={exportFormat === 'image/webp'}
                onClick={() => setExportFormat('image/webp')}
              >
                WebP
              </button>
            </div>

            <button
              type="button"
              className="btn-secondary"
              disabled={!activeItem || exportBusy}
              onClick={() => void handleCopyPng()}
            >
              <Copy className="h-4 w-4" />
              <span>Copy PNG</span>
            </button>

            <button
              type="button"
              className="btn-primary"
              disabled={!activeItem || exportBusy}
              onClick={() => void handleDownloadActive()}
            >
              <Download className="h-4 w-4" />
              <span>Download</span>
            </button>

            {queue.length > 1 && (
              <button
                type="button"
                className="btn-secondary"
                disabled={batchBusy}
                onClick={() => void handleBatchZip()}
              >
                <FolderArchive className="h-4 w-4" />
                <span>{batchBusy ? 'Exporting…' : `All (${queue.length}) ZIP`}</span>
              </button>
            )}

            {activeItem && onSendFile && (
              <div className="flex items-center gap-1 border-l pl-2" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                  disabled={exportBusy}
                  onClick={() => void handleSendTo('svg')}
                  title="Send transparent image to Raster to SVG"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>SVG</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                  disabled={exportBusy}
                  onClick={() => void handleSendTo('compress')}
                  title="Send transparent image to Image Compressor"
                >
                  <span>Compress</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Settings grid */}
        {settings && activeItem && (
          <div
            className="grid grid-cols-1 items-end gap-4 border-t pt-3.5 sm:grid-cols-2 lg:grid-cols-12"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="space-y-1 lg:col-span-2">
              <div className="text-xs font-medium" style={{ color: 'var(--text-sub)' }}>
                Removal Mode
              </div>
              <div className="segmented w-full" role="group" aria-label="Removal mode">
                <button
                  type="button"
                  className="segmented-btn flex-1"
                  aria-pressed={settings.mode === 'flood'}
                  onClick={() => updateActiveSettings({ mode: 'flood' })}
                  title="Removes background connected to edges and clicked pockets"
                >
                  Flood Fill
                </button>
                <button
                  type="button"
                  className="segmented-btn flex-1"
                  aria-pressed={settings.mode === 'global'}
                  onClick={() => updateActiveSettings({ mode: 'global' })}
                  title="Removes matching color everywhere in the image"
                >
                  Global
                </button>
              </div>
            </div>

            <div className="space-y-1 lg:col-span-2">
              <div className="text-xs font-medium" style={{ color: 'var(--text-sub)' }}>
                Target BG Color
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  aria-label="Target background color"
                  value={settings.targetHex}
                  onChange={(e) => updateActiveSettings({ targetHex: e.target.value })}
                  className="h-8 w-10 shrink-0 cursor-pointer rounded-md border p-0.5"
                  style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-subtle)' }}
                />
                <span className="font-mono text-xs uppercase tabular-nums" style={{ color: 'var(--text-main)' }}>
                  {settings.targetHex}
                </span>
                <button
                  type="button"
                  className="btn-secondary ml-auto !px-2 !py-1 !text-[11px]"
                  onClick={() => updateActiveSettings({ targetHex: rgbToHex(activeItem.detectedColor) })}
                  title="Re-apply auto-detected border color"
                >
                  Auto
                </button>
              </div>
            </div>

            <div className="lg:col-span-3">
              <RangeSlider
                label="Tolerance"
                min={0}
                max={80}
                step={1}
                value={settings.tolerance}
                displayValue={`${settings.tolerance}%`}
                onChange={(v) => updateActiveSettings({ tolerance: v })}
              />
            </div>

            <div className="lg:col-span-2">
              <RangeSlider
                label="Edge Softness"
                min={0}
                max={35}
                step={1}
                value={settings.softness}
                displayValue={`${settings.softness}%`}
                onChange={(v) => updateActiveSettings({ softness: v })}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 lg:col-span-3 lg:justify-end">
              <button
                type="button"
                className="tool-pill !rounded-lg !px-2.5 !py-1.5"
                aria-pressed={settings.defringe}
                onClick={() => updateActiveSettings({ defringe: !settings.defringe })}
                title="Remove light/dark color halos from anti-aliased edges"
              >
                <Eraser className="h-3.5 w-3.5" />
                <span>Defringe</span>
              </button>

              <button
                type="button"
                className="tool-pill !rounded-lg !px-2.5 !py-1.5"
                aria-pressed={settings.trimTransparent}
                onClick={() => updateActiveSettings({ trimTransparent: !settings.trimTransparent })}
                title="Auto-crop empty transparent margins"
              >
                <Crop className="h-3.5 w-3.5" />
                <span>Auto-Trim</span>
              </button>

              {settings.trimTransparent && (
                <label className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-sub)' }}>
                  <span>Pad</span>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={settings.trimPadding}
                    onChange={(e) =>
                      updateActiveSettings({ trimPadding: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })
                    }
                    className="field-input w-14 !px-1.5 !py-1 !text-xs tabular-nums"
                  />
                </label>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Queue strip */}
      {queue.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {queue.map((item) => {
            const isSelected = item.id === activeId;
            return (
              <div
                key={item.id}
                className="studio-subtle flex shrink-0 items-center gap-2 px-2.5 py-1.5 text-xs"
                style={{
                  borderColor: isSelected ? 'var(--accent)' : 'var(--border-subtle)',
                  backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveId(item.id)}
                  className="flex items-center gap-2 text-left"
                >
                  <img
                    src={item.originalUrl}
                    alt={item.name}
                    className="h-8 w-8 rounded object-cover"
                  />
                  <div className="max-w-[140px]">
                    <div className="truncate font-medium" style={{ color: 'var(--text-main)' }}>
                      {item.name}
                    </div>
                    <div className="tabular-nums text-[10px]" style={{ color: 'var(--text-sub)' }}>
                      {item.naturalWidth}×{item.naturalHeight}
                      {item.seeds.length > 0 ? ` • ${item.seeds.length} pt` : ''}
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

      {/* Interactive workspace / dropzone */}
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
            className="dropzone flex min-h-[360px] w-full cursor-pointer flex-col items-center justify-center gap-3 p-10 text-center"
          >
            <div
              className="flex h-14 w-14 items-center justify-center rounded-2xl"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Wand2 className="h-7 w-7" />
            </div>
            <div>
              <div className="text-base font-semibold" style={{ color: 'var(--text-main)' }}>
                Drop an image to make its background transparent
              </div>
              <p className="mt-1 max-w-md text-sm" style={{ color: 'var(--text-sub)' }}>
                Auto-detects border color with live flood-fill, edge feathering, halo defringing,
                and auto-trim. Click enclosed pockets (like inside O or A) to erase them too.
              </p>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2 text-xs">
              <span className="btn-secondary pointer-events-none">Browse Images</span>
              <span className="kbd-hint">Ctrl+V</span>
              <span style={{ color: 'var(--text-sub)' }}>to paste a screenshot</span>
            </div>
          </button>
        ) : (
          <section className="studio-card overflow-hidden">
            {/* Canvas mini-toolbar */}
            <div
              className="flex flex-wrap items-center justify-between gap-2.5 border-b px-3.5 py-2 text-xs"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <div className="segmented" role="group" aria-label="Canvas click tool">
                  <button
                    type="button"
                    className="segmented-btn !px-2.5 !py-1"
                    aria-pressed={clickTool === 'wand'}
                    onClick={() => setClickTool('wand')}
                    title="Click inside enclosed regions to erase them"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    <span>Erase Pocket</span>
                  </button>
                  <button
                    type="button"
                    className="segmented-btn !px-2.5 !py-1"
                    aria-pressed={clickTool === 'eyedropper'}
                    onClick={() => setClickTool('eyedropper')}
                    title="Click any pixel to set the target background color"
                  >
                    <Pipette className="h-3.5 w-3.5" />
                    <span>Pick Color</span>
                  </button>
                </div>

                {activeItem.seeds.length > 0 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="btn-secondary !px-2 !py-1 !text-[11px]"
                      onClick={undoSeed}
                      title="Undo last erase click"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      <span>Undo ({activeItem.seeds.length})</span>
                    </button>
                    <button
                      type="button"
                      className="btn-icon !h-7 !w-7"
                      onClick={resetSeeds}
                      title="Reset all erase clicks"
                      aria-label="Reset erase points"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {/* Backdrop switcher */}
                <div className="flex items-center gap-1" role="group" aria-label="Preview backdrop">
                  {BACKDROPS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      aria-label={b.label}
                      aria-pressed={backdrop === b.id}
                      onClick={() => setBackdrop(b.id)}
                      title={b.label}
                      className={`h-5 w-5 cursor-pointer rounded-full border transition-transform ${b.swatchClass}`}
                      style={{
                        borderColor: backdrop === b.id ? 'var(--accent)' : 'var(--border-strong)',
                        boxShadow: backdrop === b.id ? '0 0 0 2px var(--accent-soft)' : undefined,
                      }}
                    />
                  ))}
                </div>

                <button
                  type="button"
                  className="tool-pill !rounded-lg !px-2.5 !py-1"
                  aria-pressed={splitCompare}
                  onClick={() => setSplitCompare((v) => !v)}
                  title="Toggle draggable before/after divider"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>Compare</span>
                </button>

                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1 !text-xs select-none"
                  onPointerDown={() => setPeekOriginal(true)}
                  onPointerUp={() => setPeekOriginal(false)}
                  onPointerLeave={() => setPeekOriginal(false)}
                  onPointerCancel={() => setPeekOriginal(false)}
                  title="Press and hold to view original"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>Hold Original</span>
                </button>

                <span className="hidden tabular-nums sm:inline" style={{ color: 'var(--text-sub)' }}>
                  <strong style={{ color: 'var(--text-main)' }}>
                    {stats.outWidth}×{stats.outHeight}
                  </strong>
                  {stats.cropped ? ' (trimmed)' : ''} •{' '}
                  <strong style={{ color: 'var(--success)' }}>{stats.transparentPct}%</strong> clear
                </span>
              </div>
            </div>

            {/* Canvas stage */}
            <div
              className={`relative flex min-h-[380px] items-center justify-center overflow-hidden p-6 ${backdropClass}`}
            >
              <div className="relative inline-flex max-h-[58vh] max-w-full items-center justify-center overflow-hidden rounded-md shadow-sm">
                <canvas
                  ref={canvasRef}
                  onClick={handleCanvasClick}
                  className="block max-h-[58vh] max-w-full object-contain"
                  style={{
                    cursor: clickTool === 'eyedropper' ? 'crosshair' : 'cell',
                    opacity: peekOriginal ? 0 : 1,
                  }}
                />

                {/* Aligned original overlay for Split Compare and Hold Original */}
                <canvas
                  ref={origCanvasRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  style={{
                    opacity: peekOriginal || splitCompare ? 1 : 0,
                    clipPath: peekOriginal
                      ? 'inset(0 0 0 0)'
                      : splitCompare
                        ? `inset(0 ${100 - splitPos}% 0 0)`
                        : 'inset(0 100% 0 0)',
                  }}
                />

                {splitCompare && !peekOriginal && (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white shadow"
                      style={{ left: `${splitPos}%` }}
                    >
                      <div
                        className="absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white shadow-md"
                        style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={splitPos}
                      aria-label="Before and after comparison slider"
                      onChange={(e) => setSplitPos(Number(e.target.value))}
                      className="split-compare-range absolute inset-0 z-20 h-full w-full"
                    />
                    <span
                      className="pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                    >
                      Original
                    </span>
                    <span
                      className="pointer-events-none absolute top-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                    >
                      Transparent
                    </span>
                  </>
                )}
              </div>
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-[11px]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-sub)' }}
            >
              <span>
                {clickTool === 'wand'
                  ? 'Tip: Click inside enclosed letters (O, A, e) or gaps to erase extra pockets.'
                  : 'Tip: Click any pixel on the image to set the target background color.'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="kbd-hint">Ctrl+V</span>
                <span>Paste image anytime</span>
              </span>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
