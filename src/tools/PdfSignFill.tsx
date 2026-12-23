import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { PDFDocument, degrees } from 'pdf-lib';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  PenLine,
  Trash2,
  Type,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { downloadBlob } from '../utils/download.ts';
import { ensureExtension, isPdfFile, stripExtension } from '../utils/pdfHelpers.ts';
import {
  clampNormalizedRect,
  domRectToNormalized,
  mapDomRectToPdf,
  type NormalizedRect,
} from '../utils/pdfCoords.ts';
import { getPdfPageCount, renderPdfPageToDataUrl, type RenderedPage } from '../utils/pdfRender.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { useToast } from '../components/Toast.tsx';
import { RangeSlider } from '../components/RangeSlider.tsx';
import type { HandoffFile } from '../types/handoff.ts';

export interface PdfSignFillProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
}

type StampKind = 'draw' | 'type' | 'initials' | 'date' | 'text' | 'check';

interface StampTemplate {
  id: string;
  kind: StampKind;
  label: string;
  dataUrl: string;
  aspectRatio: number; // width / height
}

interface PlacedOverlay {
  id: string;
  pageNumber: number; // 1-based
  kind: StampKind;
  label: string;
  dataUrl: string;
  rect: NormalizedRect;
  aspectRatio: number;
}

type StrokePoint = { x: number; y: number };
type Stroke = { points: StrokePoint[]; color: string; width: number };

const INK_COLORS = [
  { label: 'Obsidian Black', value: '#111214' },
  { label: 'Archival Navy', value: '#1E3A8A' },
  { label: 'Signal Crimson', value: '#D92D20' },
];

const TYPE_STYLES = [
  { id: 'serif', label: 'Editorial Italic', font: 'italic 700 84px Georgia, "Times New Roman", serif' },
  { id: 'script', label: 'Formal Script', font: 'italic 500 88px "Brush Script MT", "Segoe Script", "Apple Chancery", Georgia, serif' },
  { id: 'legal', label: 'Swiss Mono', font: '600 58px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
] as const;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function renderStrokesToTrimmedPng(strokes: Stroke[], padWidth = 520, padHeight = 180): { dataUrl: string; aspectRatio: number } | null {
  if (strokes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    const pad = stroke.width * 1.5;
    for (const pt of stroke.points) {
      if (pt.x - pad < minX) minX = pt.x - pad;
      if (pt.y - pad < minY) minY = pt.y - pad;
      if (pt.x + pad > maxX) maxX = pt.x + pad;
      if (pt.y + pad > maxY) maxY = pt.y + pad;
    }
  }

  if (!Number.isFinite(minX)) return null;
  minX = Math.max(0, minX - 10);
  minY = Math.max(0, minY - 10);
  maxX = Math.min(padWidth, maxX + 10);
  maxY = Math.min(padHeight, maxY + 10);

  const w = Math.max(40, maxX - minX);
  const h = Math.max(24, maxY - minY);
  const scale = 3;

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    if (stroke.points.length === 1) {
      ctx.beginPath();
      ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length - 1; i++) {
      const midX = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
      const midY = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
      ctx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, midX, midY);
    }
    const last = stroke.points[stroke.points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }

  return { dataUrl: canvas.toDataURL('image/png'), aspectRatio: w / h };
}

function renderTextStampToPng(
  text: string,
  font: string,
  color: string,
  paddingX = 24,
  paddingY = 18,
): { dataUrl: string; aspectRatio: number } {
  const safeText = text.trim() || ' ';
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;
  mctx.font = font;
  const metrics = mctx.measureText(safeText);
  const textWidth = Math.max(40, metrics.width);
  const ascent = metrics.actualBoundingBoxAscent || 48;
  const descent = metrics.actualBoundingBoxDescent || 16;
  const width = Math.ceil(textWidth + paddingX * 2);
  const height = Math.ceil(ascent + descent + paddingY * 2);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(safeText, paddingX, paddingY + ascent);

  return { dataUrl: canvas.toDataURL('image/png'), aspectRatio: width / height };
}

function renderCheckmarkPng(color: string): { dataUrl: string; aspectRatio: number } {
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.strokeStyle = color;
  ctx.lineWidth = 20;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(28, 86);
  ctx.lineTo(66, 124);
  ctx.lineTo(132, 36);
  ctx.stroke();
  return { dataUrl: canvas.toDataURL('image/png'), aspectRatio: 1 };
}

function formatToday(format: 'iso' | 'us' | 'long'): string {
  const now = new Date();
  if (format === 'iso') {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (format === 'us') {
    return `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
  }
  return now.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function PdfSignFill({ active, incomingFile }: PdfSignFillProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const padRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const handledNonceRef = useRef<number | null>(null);

  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState('');
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderedPage, setRenderedPage] = useState<RenderedPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  // Stamp builder
  const [toolTab, setToolTab] = useState<StampKind>('draw');
  const [inkColor, setInkColor] = useState(INK_COLORS[0].value);
  const [strokeWidth, setStrokeWidth] = useState(3.2);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const isDrawingRef = useRef(false);

  const [typedName, setTypedName] = useState('');
  const [typeStyleId, setTypeStyleId] = useState<(typeof TYPE_STYLES)[number]['id']>('serif');
  const [initialsText, setInitialsText] = useState('');
  const [dateFormat, setDateFormat] = useState<'iso' | 'us' | 'long'>('us');
  const [fieldText, setFieldText] = useState('');
  const [fieldFontSize, setFieldFontSize] = useState(44);

  const [savedStamps, setSavedStamps] = useState<StampTemplate[]>([]);
  const [armedStamp, setArmedStamp] = useState<StampTemplate | null>(null);

  const [overlays, setOverlays] = useState<PlacedOverlay[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const dragStateRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startClientX: number;
    startClientY: number;
    origRect: NormalizedRect;
    stageW: number;
    stageH: number;
    aspectRatio: number;
  } | null>(null);

  const pageOverlays = overlays.filter((o) => o.pageNumber === currentPage);
  const selectedOverlay = overlays.find((o) => o.id === selectedId) ?? null;

  const loadPdf = useCallback(
    async (file: File) => {
      if (!isPdfFile(file)) {
        notify('Please select a valid PDF file.', 'error');
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const count = await getPdfPageCount(buffer);
        setPdfBytes(buffer);
        setFileName(file.name);
        setPageCount(count);
        setCurrentPage(1);
        setOverlays([]);
        setSelectedId(null);
        notify(`Loaded ${file.name} (${count} page${count === 1 ? '' : 's'}).`);
      } catch (err) {
        notify(`Failed to open PDF: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!incomingFile || handledNonceRef.current === incomingFile.nonce) return;
    handledNonceRef.current = incomingFile.nonce;
    void loadPdf(incomingFile.file);
  }, [incomingFile, loadPdf]);

  usePasteFiles(active, (files) => {
    const pdf = files.find(isPdfFile);
    if (pdf) void loadPdf(pdf);
  }, isPdfFile);

  // Render active page
  useEffect(() => {
    if (!pdfBytes || currentPage < 1 || currentPage > pageCount) {
      setRenderedPage(null);
      return;
    }
    let cancelled = false;
    setLoadingPage(true);
    void renderPdfPageToDataUrl(pdfBytes, currentPage, 1.75)
      .then((res) => {
        if (!cancelled) setRenderedPage(res);
      })
      .catch((err) => {
        if (!cancelled) notify(`Render failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      })
      .finally(() => {
        if (!cancelled) setLoadingPage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfBytes, currentPage, pageCount, notify]);

  // Repaint signature drawing pad
  const repaintPad = useCallback((list: Stroke[], current: Stroke | null) => {
    const canvas = padRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Subtle baseline guide
    ctx.save();
    ctx.strokeStyle = 'rgba(156, 163, 175, 0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(20, canvas.height - 40);
    ctx.lineTo(canvas.width - 20, canvas.height - 40);
    ctx.stroke();
    ctx.restore();

    const drawStroke = (stroke: Stroke) => {
      if (stroke.points.length === 0) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      if (stroke.points.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (let i = 1; i < stroke.points.length - 1; i++) {
          const midX = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
          const midY = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
          ctx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, midX, midY);
        }
        const last = stroke.points[stroke.points.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    for (const s of list) drawStroke(s);
    if (current) drawStroke(current);
  }, []);

  useEffect(() => {
    if (toolTab === 'draw') repaintPad(strokes, null);
  }, [toolTab, strokes, repaintPad]);

  const getPadCoords = (e: ReactPointerEvent<HTMLCanvasElement>): StrokePoint => {
    const canvas = padRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const onPadDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const stroke: Stroke = { points: [getPadCoords(e)], color: inkColor, width: strokeWidth };
    activeStrokeRef.current = stroke;
    repaintPad(strokes, stroke);
  };

  const onPadMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !activeStrokeRef.current) return;
    activeStrokeRef.current.points.push(getPadCoords(e));
    repaintPad(strokes, activeStrokeRef.current);
  };

  const onPadUp = () => {
    if (!isDrawingRef.current || !activeStrokeRef.current) return;
    isDrawingRef.current = false;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, finished]);
  };

  const placeStampAt = useCallback(
    (stamp: StampTemplate, centerXNorm = 0.5, centerYNorm = 0.5) => {
      if (!renderedPage) {
        notify('Load a PDF first to place stamps.', 'info');
        return;
      }
      const pageAspect = renderedPage.widthPt / renderedPage.heightPt;
      const defaultW =
        stamp.kind === 'check'
          ? 0.045
          : stamp.kind === 'initials'
            ? 0.1
            : stamp.kind === 'date'
              ? 0.16
              : stamp.kind === 'text'
                ? 0.24
                : 0.28;
      const wNorm = Math.min(0.65, defaultW);
      const hNorm = Math.min(0.45, (wNorm * pageAspect) / stamp.aspectRatio);
      const rect = clampNormalizedRect({
        x: centerXNorm - wNorm / 2,
        y: centerYNorm - hNorm / 2,
        width: wNorm,
        height: hNorm,
      });
      const overlay: PlacedOverlay = {
        id: makeId('ovl'),
        pageNumber: currentPage,
        kind: stamp.kind,
        label: stamp.label,
        dataUrl: stamp.dataUrl,
        rect,
        aspectRatio: stamp.aspectRatio,
      };
      setOverlays((prev) => [...prev, overlay]);
      setSelectedId(overlay.id);
    },
    [renderedPage, currentPage, notify],
  );

  const createStampFromCurrentTool = (placeImmediately: boolean) => {
    let stamp: StampTemplate | null = null;
    if (toolTab === 'draw') {
      const result = renderStrokesToTrimmedPng(strokes);
      if (!result) {
        notify('Draw your signature in the pad first.', 'error');
        return;
      }
      stamp = { id: makeId('sig'), kind: 'draw', label: 'Drawn Signature', ...result };
    } else if (toolTab === 'type') {
      if (!typedName.trim()) {
        notify('Type your signature name first.', 'error');
        return;
      }
      const style = TYPE_STYLES.find((s) => s.id === typeStyleId) ?? TYPE_STYLES[0];
      const result = renderTextStampToPng(typedName.trim(), style.font, inkColor);
      stamp = { id: makeId('sig'), kind: 'type', label: typedName.trim(), ...result };
    } else if (toolTab === 'initials') {
      if (!initialsText.trim()) {
        notify('Enter initials first.', 'error');
        return;
      }
      const result = renderTextStampToPng(
        initialsText.trim().toUpperCase(),
        'italic 700 72px Georgia, "Times New Roman", serif',
        inkColor,
      );
      stamp = { id: makeId('init'), kind: 'initials', label: initialsText.trim().toUpperCase(), ...result };
    } else if (toolTab === 'date') {
      const label = formatToday(dateFormat);
      const result = renderTextStampToPng(label, '600 44px "Helvetica Neue", Arial, sans-serif', inkColor, 16, 12);
      stamp = { id: makeId('date'), kind: 'date', label, ...result };
    } else if (toolTab === 'text') {
      if (!fieldText.trim()) {
        notify('Enter field text first.', 'error');
        return;
      }
      const result = renderTextStampToPng(
        fieldText.trim(),
        `500 ${fieldFontSize}px "Helvetica Neue", Arial, sans-serif`,
        inkColor,
        16,
        12,
      );
      stamp = { id: makeId('txt'), kind: 'text', label: fieldText.trim().slice(0, 24), ...result };
    } else if (toolTab === 'check') {
      const result = renderCheckmarkPng(inkColor);
      stamp = { id: makeId('chk'), kind: 'check', label: 'Checkmark ✓', ...result };
    }

    if (!stamp) return;
    setSavedStamps((prev) => [stamp!, ...prev.slice(0, 7)]);
    setArmedStamp(stamp);
    if (placeImmediately && renderedPage) {
      placeStampAt(stamp, 0.5, 0.5);
      setArmedStamp(null);
      notify(`Placed "${stamp.label}" — drag to reposition or resize.`);
    } else {
      notify(`Ready to place "${stamp.label}" — click anywhere on the page.`);
    }
  };

  // Delete selected with keyboard
  useEffect(() => {
    if (!active || !selectedId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        setOverlays((prev) => prev.filter((o) => o.id !== selectedId));
        setSelectedId(null);
      } else if (e.key === 'Escape') {
        setSelectedId(null);
        setArmedStamp(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, selectedId]);

  // Stage pointer click to place armed stamp
  const onStageClick = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!armedStamp || !stageRef.current) return;
    if ((e.target as HTMLElement).closest('[data-overlay-item="true"]')) return;
    const r = stageRef.current.getBoundingClientRect();
    const norm = domRectToNormalized({ x: e.clientX - r.left, y: e.clientY - r.top, width: 0, height: 0 }, r.width, r.height);
    placeStampAt(armedStamp, norm.x, norm.y);
    setArmedStamp(null);
  };

  const startOverlayDrag = (
    e: ReactPointerEvent<HTMLElement>,
    overlay: PlacedOverlay,
    mode: 'move' | 'resize',
  ) => {
    e.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    setSelectedId(overlay.id);
    dragStateRef.current = {
      id: overlay.id,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origRect: overlay.rect,
      stageW: r.width,
      stageH: r.height,
      aspectRatio: overlay.aspectRatio,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onOverlayPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const ds = dragStateRef.current;
    if (!ds || !renderedPage) return;
    const dx = (e.clientX - ds.startClientX) / ds.stageW;
    const dy = (e.clientY - ds.startClientY) / ds.stageH;
    const pageAspect = renderedPage.widthPt / renderedPage.heightPt;

    setOverlays((prev) =>
      prev.map((ov) => {
        if (ov.id !== ds.id) return ov;
        if (ds.mode === 'move') {
          return {
            ...ov,
            rect: clampNormalizedRect({
              x: ds.origRect.x + dx,
              y: ds.origRect.y + dy,
              width: ds.origRect.width,
              height: ds.origRect.height,
            }),
          };
        }
        const nextW = Math.min(0.95 - ds.origRect.x, Math.max(0.025, ds.origRect.width + dx));
        const nextH = Math.min(0.95 - ds.origRect.y, (nextW * pageAspect) / ds.aspectRatio);
        return {
          ...ov,
          rect: clampNormalizedRect({
            x: ds.origRect.x,
            y: ds.origRect.y,
            width: nextW,
            height: Math.max(0.018, nextH),
          }),
        };
      }),
    );
  };

  const onOverlayPointerUp = () => {
    dragStateRef.current = null;
  };

  const resizeSelectedBySlider = (widthPct: number) => {
    if (!selectedOverlay || !renderedPage) return;
    const pageAspect = renderedPage.widthPt / renderedPage.heightPt;
    const wNorm = Math.min(0.9, Math.max(0.025, widthPct / 100));
    const hNorm = Math.min(0.85, (wNorm * pageAspect) / selectedOverlay.aspectRatio);
    setOverlays((prev) =>
      prev.map((o) =>
        o.id === selectedOverlay.id
          ? { ...o, rect: clampNormalizedRect({ ...o.rect, width: wNorm, height: hNorm }) }
          : o,
      ),
    );
  };

  const exportSignedPdf = async () => {
    if (!pdfBytes) return;
    setExporting(true);
    try {
      const pdfDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: true });
      const pages = pdfDoc.getPages();
      const imageCache = new Map<string, Awaited<ReturnType<typeof pdfDoc.embedPng>>>();

      for (const ov of overlays) {
        const page = pages[ov.pageNumber - 1];
        if (!page) continue;

        let embedded = imageCache.get(ov.dataUrl);
        if (!embedded) {
          const resp = await fetch(ov.dataUrl);
          const pngBytes = await resp.arrayBuffer();
          embedded = await pdfDoc.embedPng(pngBytes);
          imageCache.set(ov.dataUrl, embedded);
        }

        const { width: rawW, height: rawH } = page.getSize();
        const rotationAngle = page.getRotation().angle;
        const placement = mapDomRectToPdf(ov.rect, rawW, rawH, rotationAngle);

        page.drawImage(embedded, {
          x: placement.x,
          y: placement.y,
          width: placement.width,
          height: placement.height,
          rotate: degrees(placement.rotationDeg),
        });
      }

      const outBytes = await pdfDoc.save();
      const outName = ensureExtension(`${stripExtension(fileName)}-signed`, '.pdf');
      downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' }), outName);
      notify(`Exported signed PDF with ${overlays.length} overlay${overlays.length === 1 ? '' : 's'} to ${outName}.`);
    } catch (err) {
      notify(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top bar */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" onClick={() => fileRef.current?.click()}>
            <Upload className="h-4 w-4" />
            <span>{pdfBytes ? 'Replace PDF' : 'Open PDF'}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadPdf(f);
              e.target.value = '';
            }}
          />
          {pdfBytes && (
            <span className="max-w-xs truncate text-xs font-semibold" style={{ color: 'var(--text-main)' }}>
              {fileName}
            </span>
          )}
        </div>

        {pdfBytes && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="btn-icon"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-1.5 font-mono text-xs font-semibold tabular-nums">
                {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                className="btn-icon"
                disabled={currentPage >= pageCount}
                onClick={() => setCurrentPage((p) => Math.min(pageCount, p + 1))}
                aria-label="Next page"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <span className="h-4 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
            <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--text-sub)' }}>
              {overlays.length} placed
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={exporting || overlays.length === 0}
              onClick={() => void exportSignedPdf()}
            >
              <Download className="h-4 w-4" />
              <span>{exporting ? 'Exporting…' : 'Export Signed PDF'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Main workspace grid */}
      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        {/* Left panel: Stamp studio */}
        <aside className="space-y-3">
          <div className="studio-card space-y-3 p-3.5">
            <div className="flex items-center justify-between">
              <span className="swiss-kicker">Signature &amp; Field Builder</span>
              <div className="flex items-center gap-1.5">
                {INK_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setInkColor(c.value)}
                    title={c.label}
                    aria-label={c.label}
                    aria-pressed={inkColor === c.value}
                    className="h-5 w-5 rounded-[2px] border"
                    style={{
                      backgroundColor: c.value,
                      borderColor: inkColor === c.value ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: inkColor === c.value ? '0 0 0 2px var(--bg-surface), 0 0 0 3.5px var(--accent)' : undefined,
                    }}
                  />
                ))}
              </div>
            </div>

            {/* Stamp type switcher */}
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'draw', label: 'Draw', icon: PenLine },
                  { id: 'type', label: 'Type', icon: Type },
                  { id: 'initials', label: 'Initials', icon: PenLine },
                  { id: 'date', label: 'Date', icon: Calendar },
                  { id: 'text', label: 'Text', icon: Type },
                  { id: 'check', label: 'Check ✓', icon: Check },
                ] as Array<{ id: StampKind; label: string; icon: typeof PenLine }>
              ).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={toolTab === item.id}
                    onClick={() => setToolTab(item.id)}
                    className="tool-pill justify-center !py-1.5"
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Builder input area */}
            {toolTab === 'draw' && (
              <div className="space-y-2.5">
                <div className="relative overflow-hidden rounded-[2px] border bg-white" style={{ borderColor: 'var(--border-strong)' }}>
                  <canvas
                    ref={padRef}
                    width={520}
                    height={180}
                    onPointerDown={onPadDown}
                    onPointerMove={onPadMove}
                    onPointerUp={onPadUp}
                    onPointerCancel={onPadUp}
                    className="block h-32 w-full cursor-crosshair touch-none"
                    aria-label="Draw signature canvas"
                  />
                  {strokes.length === 0 && (
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-gray-400">
                      Sign here with mouse, trackpad, or touch
                    </span>
                  )}
                </div>
                <RangeSlider
                  label="Pen Weight"
                  min={1.5}
                  max={7}
                  step={0.5}
                  value={strokeWidth}
                  displayValue={`${strokeWidth.toFixed(1)} px`}
                  onChange={setStrokeWidth}
                />
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="btn-secondary flex-1 !py-1.5 !text-xs"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span>Undo</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary flex-1 !py-1.5 !text-xs"
                    disabled={strokes.length === 0}
                    onClick={() => setStrokes([])}
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Clear</span>
                  </button>
                </div>
              </div>
            )}

            {toolTab === 'type' && (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder="Full legal name"
                  className="field-input w-full"
                />
                <div className="segmented w-full">
                  {TYPE_STYLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={typeStyleId === s.id}
                      onClick={() => setTypeStyleId(s.id)}
                      className="segmented-btn flex-1 !text-[11px]"
                    >
                      {s.label.split(' ')[0]}
                    </button>
                  ))}
                </div>
                <div
                  className="flex min-h-[72px] items-center justify-center rounded-[2px] border bg-white px-3 text-center"
                  style={{ borderColor: 'var(--border-subtle)', color: inkColor }}
                >
                  <span
                    style={{
                      fontFamily:
                        typeStyleId === 'legal'
                          ? 'ui-monospace, Menlo, Consolas, monospace'
                          : typeStyleId === 'script'
                            ? '"Brush Script MT", "Segoe Script", Georgia, serif'
                            : 'Georgia, "Times New Roman", serif',
                      fontStyle: typeStyleId === 'legal' ? 'normal' : 'italic',
                      fontWeight: typeStyleId === 'script' ? 500 : 700,
                      fontSize: typeStyleId === 'legal' ? '1.3rem' : '1.75rem',
                    }}
                  >
                    {typedName.trim() || 'Signature Preview'}
                  </span>
                </div>
              </div>
            )}

            {toolTab === 'initials' && (
              <div className="space-y-2">
                <input
                  type="text"
                  maxLength={6}
                  value={initialsText}
                  onChange={(e) => setInitialsText(e.target.value)}
                  placeholder="e.g. MR"
                  className="field-input w-full uppercase"
                />
                <p className="text-[11px]" style={{ color: 'var(--text-sub)' }}>
                  Rendered as crisp italic serif initials on transparent PNG.
                </p>
              </div>
            )}

            {toolTab === 'date' && (
              <div className="space-y-2">
                <div className="segmented w-full">
                  {(
                    [
                      { id: 'us', label: 'M/D/YYYY' },
                      { id: 'iso', label: 'YYYY-MM-DD' },
                      { id: 'long', label: 'Long' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={dateFormat === f.id}
                      onClick={() => setDateFormat(f.id)}
                      className="segmented-btn flex-1"
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div
                  className="rounded-[2px] border bg-white px-3 py-2 text-center font-mono text-sm font-semibold"
                  style={{ borderColor: 'var(--border-subtle)', color: inkColor }}
                >
                  {formatToday(dateFormat)}
                </div>
              </div>
            )}

            {toolTab === 'text' && (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={fieldText}
                  onChange={(e) => setFieldText(e.target.value)}
                  placeholder="Enter text field value…"
                  className="field-input w-full"
                />
                <RangeSlider
                  label="Stamp Resolution Size"
                  min={28}
                  max={72}
                  step={2}
                  value={fieldFontSize}
                  displayValue={`${fieldFontSize} px`}
                  onChange={setFieldFontSize}
                />
              </div>
            )}

            {toolTab === 'check' && (
              <div
                className="flex items-center justify-center rounded-[2px] border bg-white py-4"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Check className="h-10 w-10" style={{ color: inkColor }} strokeWidth={3} />
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                className="btn-primary flex-1 !py-1.5 !text-xs"
                onClick={() => createStampFromCurrentTool(false)}
              >
                Click-to-Place
              </button>
              <button
                type="button"
                className="btn-secondary flex-1 !py-1.5 !text-xs"
                disabled={!renderedPage}
                onClick={() => createStampFromCurrentTool(true)}
              >
                Drop on Page
              </button>
            </div>
          </div>

          {/* Saved stamps */}
          {savedStamps.length > 0 && (
            <div className="studio-card space-y-2 p-3.5">
              <span className="swiss-kicker">Saved Stamps</span>
              <div className="grid grid-cols-2 gap-1.5">
                {savedStamps.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={armedStamp?.id === s.id}
                    onClick={() => setArmedStamp(armedStamp?.id === s.id ? null : s)}
                    className="flex flex-col items-center gap-1 rounded-[2px] border bg-white p-1.5 text-center transition"
                    style={{
                      borderColor: armedStamp?.id === s.id ? 'var(--accent)' : 'var(--border-subtle)',
                    }}
                  >
                    <img src={s.dataUrl} alt={s.label} className="h-8 max-w-full object-contain" />
                    <span className="w-full truncate text-[10px] font-medium text-gray-600">{s.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Selected overlay inspector */}
          {selectedOverlay && (
            <div className="studio-card space-y-2.5 p-3.5" style={{ borderColor: 'var(--accent)' }}>
              <div className="flex items-center justify-between">
                <span className="swiss-kicker" style={{ color: 'var(--accent)' }}>
                  Selected Overlay
                </span>
                <button
                  type="button"
                  className="btn-danger !px-2 !py-1 !text-[11px]"
                  onClick={() => {
                    setOverlays((prev) => prev.filter((o) => o.id !== selectedOverlay.id));
                    setSelectedId(null);
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Delete</span>
                </button>
              </div>
              <p className="truncate text-xs font-semibold">{selectedOverlay.label}</p>
              <RangeSlider
                label="Width (% of page)"
                min={3}
                max={80}
                step={1}
                value={Math.round(selectedOverlay.rect.width * 100)}
                displayValue={`${Math.round(selectedOverlay.rect.width * 100)}%`}
                onChange={resizeSelectedBySlider}
              />
              <div className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-sub)' }}>
                x: {(selectedOverlay.rect.x * 100).toFixed(1)}% · y: {(selectedOverlay.rect.y * 100).toFixed(1)}%
              </div>
            </div>
          )}
        </aside>

        {/* Right panel: Interactive PDF stage */}
        <section
          className="studio-canvas-stage flex min-h-[540px] flex-col items-center justify-center p-4"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setIsDragOver(true);
            }
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            setIsDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) {
              e.preventDefault();
              void loadPdf(f);
            }
          }}
        >
          {!pdfBytes ? (
            <button
              type="button"
              data-active={isDragOver}
              onClick={() => fileRef.current?.click()}
              className="dropzone flex min-h-[420px] w-full max-w-xl cursor-pointer flex-col items-center justify-center gap-3 p-8 text-center"
            >
              <div
                className="flex h-12 w-12 items-center justify-center rounded-[2px] border"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent)' }}
              >
                <PenLine className="h-6 w-6" />
              </div>
              <div className="text-base font-bold">Drop a PDF to Sign &amp; Fill</div>
              <p className="max-w-sm text-xs" style={{ color: 'var(--text-sub)' }}>
                Draw or type signatures, add initials, dates, text fields, and checkmarks.
                Exports flattened PDF with exact rotation-aware coordinate mapping.
              </p>
            </button>
          ) : loadingPage || !renderedPage ? (
            <div className="text-sm" style={{ color: 'var(--text-sub)' }}>
              Rendering page {currentPage}…
            </div>
          ) : (
            <div className="flex w-full flex-col items-center gap-2">
              {armedStamp && (
                <div
                  className="flex items-center gap-2 rounded-[2px] border px-3 py-1.5 text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent)',
                    color: 'var(--accent)',
                  }}
                >
                  <span>Click anywhere on Page {currentPage} to place “{armedStamp.label}”</span>
                  <button
                    type="button"
                    onClick={() => setArmedStamp(null)}
                    className="underline"
                  >
                    Cancel
                  </button>
                </div>
              )}

              <div
                ref={stageRef}
                onPointerDown={onStageClick}
                className="relative inline-block max-w-full select-none bg-white shadow-lg"
                style={{
                  border: '1px solid var(--border-strong)',
                  cursor: armedStamp ? 'crosshair' : 'default',
                }}
              >
                <img
                  src={renderedPage.dataUrl}
                  alt={`PDF page ${currentPage}`}
                  className="block max-h-[75vh] max-w-full"
                  draggable={false}
                />

                {pageOverlays.map((ov) => {
                  const isSel = ov.id === selectedId;
                  return (
                    <div
                      key={ov.id}
                      data-overlay-item="true"
                      onPointerDown={(e) => startOverlayDrag(e, ov, 'move')}
                      onPointerMove={onOverlayPointerMove}
                      onPointerUp={onOverlayPointerUp}
                      onPointerCancel={onOverlayPointerUp}
                      className="absolute cursor-move touch-none"
                      style={{
                        left: `${ov.rect.x * 100}%`,
                        top: `${ov.rect.y * 100}%`,
                        width: `${ov.rect.width * 100}%`,
                        height: `${ov.rect.height * 100}%`,
                        outline: isSel ? '2px solid #D92D20' : '1px dashed rgba(17,18,20,0.35)',
                        backgroundColor: isSel ? 'rgba(217, 45, 32, 0.05)' : 'transparent',
                      }}
                    >
                      <img
                        src={ov.dataUrl}
                        alt={ov.label}
                        className="pointer-events-none h-full w-full object-fill"
                        draggable={false}
                      />
                      {isSel && (
                        <>
                          <button
                            type="button"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setOverlays((prev) => prev.filter((item) => item.id !== ov.id));
                              setSelectedId(null);
                            }}
                            aria-label="Delete selected overlay"
                            className="absolute -top-3 -right-3 flex h-5 w-5 items-center justify-center rounded-[2px] text-white"
                            style={{ backgroundColor: '#D92D20' }}
                          >
                            <X className="h-3 w-3" />
                          </button>
                          <div
                            onPointerDown={(e) => startOverlayDrag(e, ov, 'resize')}
                            onPointerMove={onOverlayPointerMove}
                            onPointerUp={onOverlayPointerUp}
                            onPointerCancel={onOverlayPointerUp}
                            title="Drag to resize"
                            className="absolute -right-1.5 -bottom-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-[1px] border border-white"
                            style={{ backgroundColor: '#D92D20' }}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-sub)' }}>
                <span>{Math.round(renderedPage.widthPt)} × {Math.round(renderedPage.heightPt)} pt</span>
                <span>Rotate: {renderedPage.rotation}°</span>
                <span>Page overlays: {pageOverlays.length}</span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
