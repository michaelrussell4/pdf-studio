import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { PDFDocument, PDFName } from 'pdf-lib';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { downloadBlob } from '../utils/download.ts';
import { ensureExtension, formatBytes, isPdfFile, stripExtension } from '../utils/pdfHelpers.ts';
import {
  domRectToNormalized,
  normalizedToPixelRect,
  type NormalizedRect,
} from '../utils/pdfCoords.ts';
import {
  canvasToBlob,
  getPdfPageCount,
  renderPdfPageToCanvas,
  renderPdfPageToDataUrl,
  type RenderedPage,
} from '../utils/pdfRender.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { useToast } from '../components/Toast.tsx';
import type { HandoffFile } from '../types/handoff.ts';

export interface PdfRedactorProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
}

interface RedactionBox {
  id: string;
  pageNumber: number; // 1-based
  rect: NormalizedRect;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function PdfRedactor({ active, incomingFile }: PdfRedactorProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const handledNonceRef = useRef<number | null>(null);

  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState('');
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderedPage, setRenderedPage] = useState<RenderedPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [boxes, setBoxes] = useState<RedactionBox[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftRect, setDraftRect] = useState<NormalizedRect | null>(null);
  const drawStartRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const [dpiScale, setDpiScale] = useState<2 | 2.5 | 3>(2);
  const [encoding, setEncoding] = useState<'png' | 'jpeg'>('png');
  const [rasterizeAll, setRasterizeAll] = useState(false);
  const [stripMetadata, setStripMetadata] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [lastExportSummary, setLastExportSummary] = useState<string | null>(null);

  const pageBoxes = boxes.filter((b) => b.pageNumber === currentPage);
  const redactedPageNumbers = Array.from(new Set(boxes.map((b) => b.pageNumber))).sort((a, b) => a - b);

  const loadPdf = useCallback(
    async (file: File) => {
      if (!isPdfFile(file)) {
        notify('Please choose a valid PDF file.', 'error');
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const count = await getPdfPageCount(buffer);
        setPdfBytes(buffer);
        setFileName(file.name);
        setPageCount(count);
        setCurrentPage(1);
        setBoxes([]);
        setSelectedId(null);
        setLastExportSummary(null);
        notify(`Loaded ${file.name} (${count} page${count === 1 ? '' : 's'}) for permanent redaction.`);
      } catch (err) {
        notify(`Could not read PDF: ${err instanceof Error ? err.message : String(err)}`, 'error');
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

  // Keyboard delete for selected box
  useEffect(() => {
    if (!active || !selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        setBoxes((prev) => prev.filter((b) => b.id !== selectedId));
        setSelectedId(null);
      } else if (e.key === 'Escape') {
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, selectedId]);

  const onStageDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-redact-box="true"]')) return;
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    setSelectedId(null);
    drawStartRef.current = {
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      w: r.width,
      h: r.height,
    };
    stage.setPointerCapture(e.pointerId);
    setDraftRect({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, width: 0, height: 0 });
  };

  const onStageMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = drawStartRef.current;
    const stage = stageRef.current;
    if (!start || !stage) return;
    const r = stage.getBoundingClientRect();
    const curX = e.clientX - r.left;
    const curY = e.clientY - r.top;
    setDraftRect(
      domRectToNormalized(
        { x: start.x, y: start.y, width: curX - start.x, height: curY - start.y },
        start.w,
        start.h,
      ),
    );
  };

  const onStageUp = () => {
    drawStartRef.current = null;
    if (draftRect && draftRect.width > 0.006 && draftRect.height > 0.006) {
      const box: RedactionBox = {
        id: makeId('red'),
        pageNumber: currentPage,
        rect: draftRect,
      };
      setBoxes((prev) => [...prev, box]);
      setSelectedId(box.id);
    }
    setDraftRect(null);
  };

  const undoLastOnPage = () => {
    setBoxes((prev) => {
      const lastIdx = [...prev].map((b) => b.pageNumber).lastIndexOf(currentPage);
      if (lastIdx === -1) return prev;
      const next = [...prev];
      const [removed] = next.splice(lastIdx, 1);
      if (removed.id === selectedId) setSelectedId(null);
      return next;
    });
  };

  const exportRedactedPdf = async () => {
    if (!pdfBytes) return;
    if (boxes.length === 0 && !rasterizeAll) {
      notify('Draw at least one redaction box (or enable "Rasterize all pages").', 'error');
      return;
    }

    setExporting(true);
    setExportProgress('Initializing secure rasterization…');
    try {
      const srcDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: true });
      const outDoc = await PDFDocument.create();
      let rasterizedCount = 0;

      for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        const pageRedactions = boxes.filter((b) => b.pageNumber === pageNum);
        const shouldRasterize = rasterizeAll || pageRedactions.length > 0;

        if (shouldRasterize) {
          setExportProgress(`Rasterizing & burning page ${pageNum}/${pageCount} at ${dpiScale}×…`);
          const { canvas, widthPt, heightPt } = await renderPdfPageToCanvas(
            pdfBytes,
            pageNum,
            dpiScale,
            '#ffffff',
          );
          const ctx = canvas.getContext('2d')!;
          // Burn solid opaque black rectangles directly into bitmap pixels
          ctx.fillStyle = '#000000';
          for (const box of pageRedactions) {
            const px = normalizedToPixelRect(box.rect, canvas.width, canvas.height);
            ctx.fillRect(
              Math.floor(px.x),
              Math.floor(px.y),
              Math.ceil(px.width),
              Math.ceil(px.height),
            );
          }

          const mime = encoding === 'png' ? 'image/png' : 'image/jpeg';
          const blob = await canvasToBlob(canvas, mime, encoding === 'jpeg' ? 0.92 : undefined);
          const imgBytes = await blob.arrayBuffer();
          const embedded =
            encoding === 'png' ? await outDoc.embedPng(imgBytes) : await outDoc.embedJpg(imgBytes);

          // Brand-new page with ZERO underlying text/vector/annotation streams
          const newPage = outDoc.addPage([widthPt, heightPt]);
          newPage.drawImage(embedded, {
            x: 0,
            y: 0,
            width: widthPt,
            height: heightPt,
          });
          rasterizedCount += 1;
        } else {
          setExportProgress(`Copying unredacted page ${pageNum}/${pageCount}…`);
          const [copied] = await outDoc.copyPages(srcDoc, [pageNum - 1]);
          outDoc.addPage(copied);
        }
        await yieldToMain();
      }

      if (stripMetadata) {
        outDoc.setTitle('');
        outDoc.setAuthor('');
        outDoc.setSubject('');
        outDoc.setKeywords([]);
        outDoc.setCreator('');
        outDoc.setProducer('');
        try {
          outDoc.catalog.delete(PDFName.of('Metadata'));
        } catch {
          // Ignore if absent
        }
      }

      const outBytes = await outDoc.save();
      const outName = ensureExtension(`${stripExtension(fileName)}-redacted`, '.pdf');
      downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' }), outName);
      const summary = `Permanently rasterized ${rasterizedCount}/${pageCount} page${pageCount === 1 ? '' : 's'} (${boxes.length} box${boxes.length === 1 ? '' : 'es'}) → ${outName} (${formatBytes(outBytes.byteLength)})`;
      setLastExportSummary(summary);
      notify(summary);
    } catch (err) {
      notify(`Redaction export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExporting(false);
      setExportProgress('');
    }
  };

  return (
    <div className="space-y-4">
      {/* Mandatory security explanation banner */}
      <div
        className="studio-card flex items-start gap-3 px-4 py-3 text-xs"
        style={{
          borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)',
          backgroundColor: 'var(--accent-soft)',
        }}
      >
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
        <div className="space-y-0.5">
          <p className="font-bold" style={{ color: 'var(--text-main)' }}>
            True Irreversible Rasterized Redaction — Text &amp; Vectors Permanently Destroyed
          </p>
          <p style={{ color: 'var(--text-sub)' }}>
            Unlike cosmetic PDF editors that merely lay black rectangles over selectable text, PDF Studio
            flattens every redacted page onto a {dpiScale}× bitmap canvas, burns opaque black pixels directly into the
            image, and rebuilds brand-new image-backed pages. Underlying text, hidden vector layers, annotations,
            and form values on redacted pages <strong>cannot be recovered</strong>.
          </p>
        </div>
      </div>

      {/* Action bar */}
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
            <>
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-xs"
                disabled={pageBoxes.length === 0}
                onClick={undoLastOnPage}
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>Undo Box</span>
              </button>
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-xs"
                disabled={pageBoxes.length === 0}
                onClick={() => {
                  setBoxes((prev) => prev.filter((b) => b.pageNumber !== currentPage));
                  setSelectedId(null);
                }}
              >
                <Eraser className="h-3.5 w-3.5" />
                <span>Clear Page</span>
              </button>
              <button
                type="button"
                className="btn-danger !py-1.5 !text-xs"
                disabled={boxes.length === 0}
                onClick={() => {
                  setBoxes([]);
                  setSelectedId(null);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear All</span>
              </button>
            </>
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
            <button
              type="button"
              className="btn-primary"
              disabled={exporting || (boxes.length === 0 && !rasterizeAll)}
              onClick={() => void exportRedactedPdf()}
            >
              <Download className="h-4 w-4" />
              <span>{exporting ? 'Burning…' : `Redact & Export (${boxes.length})`}</span>
            </button>
          </div>
        )}
      </div>

      {exporting && (
        <div className="studio-subtle flex items-center gap-2.5 px-4 py-2 text-xs" role="status">
          <span
            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-t-transparent"
            style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }}
          />
          <span>{exportProgress}</span>
        </div>
      )}

      {lastExportSummary && (
        <div
          className="studio-card flex items-center gap-2 px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)', borderColor: 'var(--success)' }}
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{lastExportSummary}</span>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        {/* Export settings & audit panel */}
        <aside className="space-y-3">
          <div className="studio-card space-y-3 p-3.5 text-xs">
            <span className="swiss-kicker">Rasterization Settings</span>

            <div className="space-y-1">
              <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                Resolution Scale
              </span>
              <div className="segmented w-full">
                {([2, 2.5, 3] as const).map((scale) => (
                  <button
                    key={scale}
                    type="button"
                    aria-pressed={dpiScale === scale}
                    onClick={() => setDpiScale(scale)}
                    className="segmented-btn flex-1 font-mono"
                  >
                    {scale}×
                  </button>
                ))}
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                {dpiScale === 2 ? '144 DPI — Balanced size & sharpness' : dpiScale === 2.5 ? '180 DPI — High print clarity' : '216 DPI — Archival quality'}
              </p>
            </div>

            <div className="space-y-1">
              <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                Image Encoding
              </span>
              <div className="segmented w-full">
                <button
                  type="button"
                  aria-pressed={encoding === 'png'}
                  onClick={() => setEncoding('png')}
                  className="segmented-btn flex-1"
                >
                  PNG Lossless
                </button>
                <button
                  type="button"
                  aria-pressed={encoding === 'jpeg'}
                  onClick={() => setEncoding('jpeg')}
                  className="segmented-btn flex-1"
                >
                  JPEG Compact
                </button>
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2 pt-1">
              <input
                type="checkbox"
                checked={rasterizeAll}
                onChange={(e) => setRasterizeAll(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <strong className="block" style={{ color: 'var(--text-main)' }}>
                  Rasterize ALL pages
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--text-sub)' }}>
                  Also flatten unredacted pages so every page is uniformly image-backed.
                </span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={stripMetadata}
                onChange={(e) => setStripMetadata(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <strong className="block" style={{ color: 'var(--text-main)' }}>
                  Strip metadata on export
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--text-sub)' }}>
                  Clear Info fields &amp; XMP metadata stream.
                </span>
              </span>
            </label>
          </div>

          <div className="studio-card space-y-2 p-3.5 text-xs">
            <span className="swiss-kicker">Redaction Audit</span>
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="studio-subtle p-2 text-center">
                <div className="text-lg font-bold tabular-nums">{boxes.length}</div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--text-sub)' }}>
                  Boxes
                </div>
              </div>
              <div className="studio-subtle p-2 text-center">
                <div className="text-lg font-bold tabular-nums">
                  {rasterizeAll ? pageCount : redactedPageNumbers.length}
                </div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--text-sub)' }}>
                  Rasterized
                </div>
              </div>
            </div>

            {redactedPageNumbers.length > 0 && (
              <div className="space-y-1 pt-1">
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Jump to redacted page:
                </span>
                <div className="flex flex-wrap gap-1">
                  {redactedPageNumbers.map((pn) => {
                    const cnt = boxes.filter((b) => b.pageNumber === pn).length;
                    return (
                      <button
                        key={pn}
                        type="button"
                        aria-pressed={currentPage === pn}
                        onClick={() => setCurrentPage(pn)}
                        className="tool-pill font-mono"
                      >
                        P.{pn} ({cnt})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Drawing canvas stage */}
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
                <Square className="h-6 w-6 fill-current" />
              </div>
              <div className="text-base font-bold">Drop a PDF for Permanent Redaction</div>
              <p className="max-w-sm text-xs" style={{ color: 'var(--text-sub)' }}>
                Click and drag black rectangles over SSNs, account numbers, names, or sensitive clauses.
                Export permanently rasterizes redacted pages into pure pixels.
              </p>
            </button>
          ) : loadingPage || !renderedPage ? (
            <div className="text-sm" style={{ color: 'var(--text-sub)' }}>
              Rendering page {currentPage}…
            </div>
          ) : (
            <div className="flex w-full flex-col items-center gap-2">
              <div className="text-xs font-medium" style={{ color: 'var(--text-sub)' }}>
                Click and drag across Page {currentPage} to draw black redaction boxes. Click a box to select/delete.
              </div>
              <div
                ref={stageRef}
                onPointerDown={onStageDown}
                onPointerMove={onStageMove}
                onPointerUp={onStageUp}
                onPointerCancel={onStageUp}
                className="relative inline-block max-w-full cursor-crosshair select-none touch-none bg-white shadow-lg"
                style={{ border: '1px solid var(--border-strong)' }}
              >
                <img
                  src={renderedPage.dataUrl}
                  alt={`PDF page ${currentPage} for redaction`}
                  className="pointer-events-none block max-h-[75vh] max-w-full"
                  draggable={false}
                />

                {pageBoxes.map((box) => {
                  const isSel = box.id === selectedId;
                  return (
                    <div
                      key={box.id}
                      data-redact-box="true"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedId(isSel ? null : box.id);
                      }}
                      className="absolute cursor-pointer bg-black"
                      style={{
                        left: `${box.rect.x * 100}%`,
                        top: `${box.rect.y * 100}%`,
                        width: `${box.rect.width * 100}%`,
                        height: `${box.rect.height * 100}%`,
                        outline: isSel ? '2px solid #D92D20' : 'none',
                        outlineOffset: '1px',
                      }}
                      title="Click to select, Delete to remove"
                    >
                      {isSel && (
                        <button
                          type="button"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setBoxes((prev) => prev.filter((item) => item.id !== box.id));
                            setSelectedId(null);
                          }}
                          aria-label="Remove redaction box"
                          className="absolute -top-3 -right-3 flex h-5 w-5 items-center justify-center rounded-[2px] text-white"
                          style={{ backgroundColor: '#D92D20' }}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {draftRect && draftRect.width > 0 && draftRect.height > 0 && (
                  <div
                    className="pointer-events-none absolute bg-black/80"
                    style={{
                      left: `${draftRect.x * 100}%`,
                      top: `${draftRect.y * 100}%`,
                      width: `${draftRect.width * 100}%`,
                      height: `${draftRect.height * 100}%`,
                      outline: '1.5px solid #D92D20',
                    }}
                  />
                )}
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-sub)' }}>
                <span>Page {currentPage} boxes: {pageBoxes.length}</span>
                <span>Export: {dpiScale}× {encoding.toUpperCase()}</span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
