import { useCallback, useEffect, useRef, useState } from 'react';
import { PDFDocument, degrees } from 'pdf-lib';
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FlipHorizontal2,
  FolderArchive,
  GripVertical,
  RotateCcw,
  RotateCw,
  Scissors,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { pdfjsLib } from '../utils/pdfWorkerSetup.ts';
import { downloadBlob, downloadZip, type ZipEntry } from '../utils/download.ts';
import { chunkPages, ensureExtension, parsePageRange, stripExtension } from '../utils/pdfHelpers.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { useToast } from '../components/Toast.tsx';
import { ModalDialog } from '../components/ModalDialog.tsx';
import type { HandoffFile } from '../types/handoff.ts';

export interface PdfWorkbenchProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
}

interface LoadedSource {
  id: string;
  name: string;
  bytes: ArrayBuffer;
}

interface PageCard {
  uid: string;
  sourceId: string;
  sourceName: string;
  pageIndex: number; // 0-based index in source PDF
  rotation: number; // added degrees (0, 90, 180, 270)
  thumbUrl: string;
  selected: boolean;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function imageFileToSinglePagePdf(file: File): Promise<ArrayBuffer> {
  const rawBytes = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.create();

  let embedded;
  const lower = file.name.toLowerCase();
  if (file.type === 'image/jpeg' || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    embedded = await pdfDoc.embedJpg(rawBytes);
  } else if (file.type === 'image/png' || lower.endsWith('.png')) {
    embedded = await pdfDoc.embedPng(rawBytes);
  } else {
    // Convert WebP / other browser-decodable image formats to PNG via Canvas
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`Unable to decode image ${file.name}`));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG conversion failed'))), 'image/png');
      });
      embedded = await pdfDoc.embedPng(await pngBlob.arrayBuffer());
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const page = pdfDoc.addPage([embedded.width, embedded.height]);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: embedded.width,
    height: embedded.height,
  });

  const saved = await pdfDoc.save();
  return saved.slice().buffer as ArrayBuffer;
}

export function PdfWorkbench({ active, incomingFile }: PdfWorkbenchProps) {
  const { notify, announce } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const handledNonceRef = useRef<number | null>(null);

  const [sources, setSources] = useState<LoadedSource[]>([]);
  const [pages, setPages] = useState<PageCard[]>([]);
  const [outputName, setOutputName] = useState('merged-document.pdf');
  const [flatten, setFlatten] = useState(false);
  const [rangeInput, setRangeInput] = useState('');
  const [splitEvery, setSplitEvery] = useState(2);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [isDragOverZone, setIsDragOverZone] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);

  const [previewCard, setPreviewCard] = useState<PageCard | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);

  const selectedCount = pages.filter((p) => p.selected).length;

  const loadFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const incoming = Array.from(fileList).filter((f) => {
        const lower = f.name.toLowerCase();
        return (
          f.type === 'application/pdf' ||
          lower.endsWith('.pdf') ||
          f.type.startsWith('image/') ||
          /\.(png|jpe?g|webp|bmp)$/i.test(lower)
        );
      });

      if (incoming.length === 0) {
        notify('Please choose PDF or image files (PNG, JPG, WebP).', 'error');
        return;
      }

      setBusy(true);
      setBusyLabel(`Loading ${incoming.length} file${incoming.length === 1 ? '' : 's'}…`);
      try {
        const addedSources: LoadedSource[] = [];
        const addedPages: PageCard[] = [];

        for (const file of incoming) {
          const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
          const buffer = isPdf ? await file.arrayBuffer() : await imageFileToSinglePagePdf(file);
          const sourceId = makeId('src');
          addedSources.push({ id: sourceId, name: file.name, bytes: buffer.slice(0) });

          const loadingTask = pdfjsLib.getDocument({ data: buffer.slice(0) });
          try {
            const doc = await loadingTask.promise;
            for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
              setBusyLabel(`Rendering ${file.name} (${pageNum}/${doc.numPages})…`);
              const page = await doc.getPage(pageNum);
              const viewport = page.getViewport({ scale: 0.35 });
              const canvas = document.createElement('canvas');
              canvas.width = Math.ceil(viewport.width);
              canvas.height = Math.ceil(viewport.height);
              const ctx = canvas.getContext('2d')!;
              await page.render({ canvas, canvasContext: ctx, viewport }).promise;
              addedPages.push({
                uid: makeId('pg'),
                sourceId,
                sourceName: file.name,
                pageIndex: pageNum - 1,
                rotation: 0,
                thumbUrl: canvas.toDataURL('image/png'),
                selected: false,
              });
              if (pageNum % 2 === 0) await yieldToMain();
            }
          } finally {
            await loadingTask.destroy();
          }
        }

        setSources((prev) => [...prev, ...addedSources]);
        setPages((prev) => [...prev, ...addedPages]);
        notify(
          `Added ${addedPages.length} page${addedPages.length === 1 ? '' : 's'} from ${incoming.length} file${incoming.length === 1 ? '' : 's'}.`,
        );
      } catch (err) {
        notify(`Could not read file: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setBusy(false);
        setBusyLabel('');
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!incomingFile || handledNonceRef.current === incomingFile.nonce) return;
    handledNonceRef.current = incomingFile.nonce;
    void loadFiles([incomingFile.file]);
  }, [incomingFile, loadFiles]);

  usePasteFiles(
    active,
    (files) => void loadFiles(files),
    (f) => f.type.startsWith('image/') || f.type === 'application/pdf',
  );

  const buildPdfBytes = useCallback(
    async (cards: PageCard[], shouldFlatten: boolean): Promise<Uint8Array> => {
      const outDoc = await PDFDocument.create();
      const loadedMap = new Map<string, PDFDocument>();
      const neededIds = new Set(cards.map((c) => c.sourceId));

      for (const src of sources) {
        if (neededIds.has(src.id)) {
          loadedMap.set(src.id, await PDFDocument.load(src.bytes.slice(0), { ignoreEncryption: true }));
        }
      }

      for (const card of cards) {
        const srcDoc = loadedMap.get(card.sourceId);
        if (!srcDoc) continue;
        const [copied] = await outDoc.copyPages(srcDoc, [card.pageIndex]);
        if (card.rotation !== 0) {
          const existing = copied.getRotation().angle;
          copied.setRotation(degrees((existing + card.rotation) % 360));
        }
        outDoc.addPage(copied);
      }

      if (shouldFlatten) {
        try {
          outDoc.getForm().flatten();
        } catch {
          // No AcroForm fields present
        }
      }

      return outDoc.save();
    },
    [sources],
  );

  const exportCards = async (cards: PageCard[], filename: string) => {
    if (cards.length === 0) {
      notify('No pages to export.', 'error');
      return;
    }
    setBusy(true);
    setBusyLabel(`Building ${filename}…`);
    try {
      const bytes = await buildPdfBytes(cards, flatten);
      const safeName = ensureExtension(filename, '.pdf');
      downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), safeName);
      notify(`Exported ${cards.length} page${cards.length === 1 ? '' : 's'} to ${safeName}.`);
    } catch (err) {
      notify(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleRangeExport = () => {
    const indices = parsePageRange(rangeInput, pages.length);
    if (indices.length === 0) {
      notify(`No valid pages found in "${rangeInput}".`, 'error');
      return;
    }
    const subset = indices.map((i) => pages[i]).filter(Boolean);
    const base = stripExtension(outputName);
    void exportCards(subset, `${base}-extracted.pdf`);
  };

  const handleSplitZip = async (size: number) => {
    if (pages.length === 0) return;
    const chunks = chunkPages(pages, size);
    const base = stripExtension(outputName);
    setBusy(true);
    setBusyLabel(`Splitting into ${chunks.length} PDF${chunks.length === 1 ? '' : 's'}…`);
    try {
      const entries: ZipEntry[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const partBytes = await buildPdfBytes(chunk, flatten);
        const startPage = i * size + 1;
        const endPage = startPage + chunk.length - 1;
        const partLabel =
          startPage === endPage ? `page-${String(startPage).padStart(3, '0')}` : `pages-${startPage}-${endPage}`;
        entries.push({
          name: `${base}-${partLabel}.pdf`,
          data: partBytes,
        });
        await yieldToMain();
      }
      await downloadZip(entries, `${base}-split.zip`);
      notify(`Downloaded ${chunks.length} PDFs inside ${base}-split.zip.`);
    } catch (err) {
      notify(`Split failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const rotatePage = (uid: string, delta: number) => {
    setPages((prev) =>
      prev.map((p) => (p.uid === uid ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)),
    );
  };

  const rotateSelected = (delta: number) => {
    setPages((prev) =>
      prev.map((p) => (p.selected ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)),
    );
    notify(`Rotated ${selectedCount} selected page${selectedCount === 1 ? '' : 's'}.`, 'info');
  };

  const duplicatePage = (idx: number) => {
    setPages((prev) => {
      const original = prev[idx];
      if (!original) return prev;
      const copy: PageCard = { ...original, uid: makeId('pg'), selected: false };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    announce(`Duplicated page ${idx + 1}`);
  };

  const removePage = (uid: string) => {
    setPages((prev) => prev.filter((p) => p.uid !== uid));
  };

  const removeSelected = () => {
    const count = selectedCount;
    setPages((prev) => prev.filter((p) => !p.selected));
    notify(`Removed ${count} page${count === 1 ? '' : 's'}.`, 'info');
  };

  const movePage = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= pages.length || fromIdx === toIdx) return;
    setPages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
    announce(`Moved page to position ${toIdx + 1} of ${pages.length}`);
  };

  const toggleSelect = (uid: string) => {
    setPages((prev) => prev.map((p) => (p.uid === uid ? { ...p, selected: !p.selected } : p)));
  };

  const openPreview = async (card: PageCard) => {
    setPreviewCard(card);
    setPreviewUrl('');
    setPreviewLoading(true);
    try {
      const src = sources.find((s) => s.id === card.sourceId);
      if (!src) throw new Error('Source document missing');
      const task = pdfjsLib.getDocument({ data: src.bytes.slice(0) });
      try {
        const doc = await task.promise;
        const page = await doc.getPage(card.pageIndex + 1);
        const viewport = page.getViewport({ scale: 1.5, rotation: (page.rotate + card.rotation) % 360 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d')!;
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        setPreviewUrl(canvas.toDataURL('image/png'));
      } finally {
        await task.destroy();
      }
    } catch (err) {
      notify(`Preview failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setPreviewCard(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const clearAll = () => {
    setSources([]);
    setPages([]);
    setRangeInput('');
    notify('Cleared all PDF pages.', 'info');
  };

  return (
    <div className="space-y-4">
      {/* Top action bar */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            <FilePlus2 className="h-4 w-4" />
            <span>Add PDF / Images</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
            multiple
            className="hidden"
            onChange={(e) => {
              void loadFiles(e.target.files);
              e.target.value = '';
            }}
          />

          {pages.length > 0 && (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  setPages((prev) => [...prev].reverse());
                  notify('Reversed page order.', 'info');
                }}
                title="Reverse order of all pages"
              >
                <FlipHorizontal2 className="h-4 w-4" />
                <span>Reverse</span>
              </button>
              <button type="button" className="btn-danger" disabled={busy} onClick={clearAll}>
                <Trash2 className="h-4 w-4" />
                <span>Clear</span>
              </button>
            </>
          )}
        </div>

        {pages.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="sr-only" htmlFor="pdf-output-name">
              Output filename
            </label>
            <input
              id="pdf-output-name"
              type="text"
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              className="field-input w-48 text-xs"
              placeholder="merged-document.pdf"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-xs" style={{ color: 'var(--text-sub)' }}>
              <input
                type="checkbox"
                checked={flatten}
                onChange={(e) => setFlatten(e.target.checked)}
              />
              <span>Flatten forms</span>
            </label>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void exportCards(pages, outputName)}
            >
              <Download className="h-4 w-4" />
              <span className="tabular-nums">Export All ({pages.length})</span>
            </button>
          </div>
        )}
      </div>

      {/* Busy indicator */}
      {busy && (
        <div
          className="studio-subtle flex items-center gap-3 px-4 py-2.5 text-sm"
          role="status"
          aria-live="polite"
        >
          <span
            className="h-4 w-4 animate-spin rounded-full border-2 border-t-transparent"
            style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }}
          />
          <span style={{ color: 'var(--text-sub)' }}>{busyLabel || 'Working…'}</span>
        </div>
      )}

      {/* Bulk selection + Split/Slice bars */}
      {pages.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="studio-card flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-xs">
            <span className="font-semibold" style={{ color: 'var(--text-main)' }}>
              Selection ({selectedCount}/{pages.length}):
            </span>
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1 !text-xs"
              onClick={() => setPages((prev) => prev.map((p) => ({ ...p, selected: true })))}
            >
              All
            </button>
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1 !text-xs"
              onClick={() => setPages((prev) => prev.map((p) => ({ ...p, selected: false })))}
            >
              None
            </button>
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1 !text-xs"
              onClick={() => setPages((prev) => prev.map((p) => ({ ...p, selected: !p.selected })))}
            >
              Invert
            </button>
            {selectedCount > 0 && (
              <>
                <button
                  type="button"
                  className="btn-icon !h-7 !w-7"
                  title="Rotate selected CCW"
                  aria-label="Rotate selected pages counter-clockwise"
                  onClick={() => rotateSelected(-90)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  className="btn-icon !h-7 !w-7"
                  title="Rotate selected CW"
                  aria-label="Rotate selected pages clockwise"
                  onClick={() => rotateSelected(90)}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1 !text-xs"
                  disabled={busy}
                  onClick={() =>
                    void exportCards(
                      pages.filter((p) => p.selected),
                      `${stripExtension(outputName)}-selected.pdf`,
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export Selected</span>
                </button>
                <button
                  type="button"
                  className="btn-danger !px-2.5 !py-1 !text-xs"
                  disabled={busy}
                  onClick={removeSelected}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </>
            )}
          </div>

          <div className="studio-card flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-xs">
            <Scissors className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <input
              type="text"
              value={rangeInput}
              onChange={(e) => setRangeInput(e.target.value)}
              placeholder={`Range e.g. 1-3, 5 (max ${pages.length})`}
              aria-label="Page range to extract"
              className="field-input w-44 !py-1 !text-xs"
            />
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1 !text-xs"
              disabled={busy || !rangeInput.trim()}
              onClick={handleRangeExport}
            >
              Extract PDF
            </button>
            <span className="mx-0.5 hidden h-4 w-px sm:inline-block" style={{ backgroundColor: 'var(--border-strong)' }} />
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1 !text-xs"
              disabled={busy}
              onClick={() => void handleSplitZip(1)}
              title="Download every page as its own PDF in a ZIP"
            >
              <FolderArchive className="h-3.5 w-3.5" />
              <span>1/page ZIP</span>
            </button>
            <div className="flex items-center gap-1">
              <label htmlFor="split-every" style={{ color: 'var(--text-sub)' }}>
                Every
              </label>
              <input
                id="split-every"
                type="number"
                min={2}
                max={Math.max(2, pages.length)}
                value={splitEvery}
                onChange={(e) => setSplitEvery(Math.max(2, Number(e.target.value) || 2))}
                className="field-input w-14 !px-1.5 !py-1 !text-xs tabular-nums"
              />
              <button
                type="button"
                className="btn-secondary !px-2 !py-1 !text-xs"
                disabled={busy}
                onClick={() => void handleSplitZip(splitEvery)}
              >
                ZIP
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dropzone & Thumbnail grid */}
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setIsDragOverZone(true);
          }
        }}
        onDragLeave={() => setIsDragOverZone(false)}
        onDrop={(e) => {
          setIsDragOverZone(false);
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault();
            void loadFiles(e.dataTransfer.files);
          }
        }}
      >
        {pages.length === 0 ? (
          <button
            type="button"
            data-active={isDragOverZone}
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
                Drop PDFs or images here
              </div>
              <p className="mt-1 max-w-md text-sm" style={{ color: 'var(--text-sub)' }}>
                Combine multiple PDFs, PNGs, JPGs, or WebPs. Drag to reorder, rotate, duplicate,
                slice ranges, or split into ZIPs — completely in your browser.
              </p>
            </div>
            <span className="btn-secondary mt-1 pointer-events-none text-xs">
              Browse Files
            </span>
          </button>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between text-xs" style={{ color: 'var(--text-sub)' }}>
              <span>
                {sources.length} source file{sources.length === 1 ? '' : 's'} • {pages.length} page
                {pages.length === 1 ? '' : 's'}
              </span>
              <span>Drag cards or use arrow buttons to reorder</span>
            </div>
            <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {pages.map((page, idx) => {
                const isDropTarget = dropTargetIdx === idx && dragIdx !== null && dragIdx !== idx;
                return (
                  <article
                    key={page.uid}
                    draggable
                    onDragStart={(e) => {
                      setDragIdx(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragOver={(e) => {
                      if (dragIdx !== null) {
                        e.preventDefault();
                        setDropTargetIdx(idx);
                      }
                    }}
                    onDragLeave={() => {
                      if (dropTargetIdx === idx) setDropTargetIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragIdx !== null && dragIdx !== idx) {
                        movePage(dragIdx, idx);
                      }
                      setDragIdx(null);
                      setDropTargetIdx(null);
                    }}
                    onDragEnd={() => {
                      setDragIdx(null);
                      setDropTargetIdx(null);
                    }}
                    className="studio-card pdf-card-item flex flex-col overflow-hidden transition-transform duration-150"
                    style={{
                      borderColor: isDropTarget
                        ? 'var(--accent)'
                        : page.selected
                          ? 'var(--accent)'
                          : 'var(--border-subtle)',
                      boxShadow: isDropTarget
                        ? '0 0 0 2px var(--accent)'
                        : page.selected
                          ? '0 0 0 1px var(--accent)'
                          : undefined,
                      opacity: dragIdx === idx ? 0.55 : 1,
                    }}
                  >
                    {/* Card header */}
                    <div
                      className="flex items-center justify-between gap-1 border-b px-2 py-1.5 text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleSelect(page.uid)}
                        className="flex items-center gap-1 rounded font-semibold tabular-nums"
                        style={{ color: page.selected ? 'var(--accent)' : 'var(--text-main)' }}
                        aria-label={`${page.selected ? 'Deselect' : 'Select'} page ${idx + 1}`}
                        aria-pressed={page.selected}
                      >
                        {page.selected ? (
                          <CheckSquare className="h-3.5 w-3.5" />
                        ) : (
                          <Square className="h-3.5 w-3.5" style={{ color: 'var(--text-dim)' }} />
                        )}
                        <span>#{idx + 1}</span>
                      </button>
                      <span
                        className="truncate text-[10px]"
                        style={{ color: 'var(--text-sub)' }}
                        title={`${page.sourceName} (p. ${page.pageIndex + 1})`}
                      >
                        {page.sourceName}
                      </span>
                      <GripVertical
                        className="h-3.5 w-3.5 shrink-0 cursor-grab"
                        style={{ color: 'var(--text-dim)' }}
                        aria-hidden="true"
                      />
                    </div>

                    {/* Thumbnail */}
                    <div
                      className="relative flex h-44 items-center justify-center overflow-hidden p-2"
                      style={{ backgroundColor: 'var(--bg-canvas)' }}
                    >
                      <img
                        src={page.thumbUrl}
                        alt={`Page ${idx + 1} from ${page.sourceName}`}
                        className="max-h-full max-w-full rounded-sm bg-white shadow transition-transform duration-150"
                        style={{ transform: `rotate(${page.rotation}deg)` }}
                        draggable={false}
                      />
                      {page.rotation !== 0 && (
                        <span
                          className="absolute top-1.5 right-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                          style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                        >
                          {page.rotation}°
                        </span>
                      )}
                    </div>

                    {/* Card actions */}
                    <div
                      className="grid grid-cols-7 items-center border-t px-1 py-1"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        disabled={idx === 0}
                        onClick={() => movePage(idx, idx - 1)}
                        title="Move left"
                        aria-label={`Move page ${idx + 1} left`}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        disabled={idx === pages.length - 1}
                        onClick={() => movePage(idx, idx + 1)}
                        title="Move right"
                        aria-label={`Move page ${idx + 1} right`}
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        onClick={() => rotatePage(page.uid, -90)}
                        title="Rotate CCW"
                        aria-label={`Rotate page ${idx + 1} counter-clockwise`}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        onClick={() => rotatePage(page.uid, 90)}
                        title="Rotate CW"
                        aria-label={`Rotate page ${idx + 1} clockwise`}
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        onClick={() => duplicatePage(idx)}
                        title="Duplicate page"
                        aria-label={`Duplicate page ${idx + 1}`}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        onClick={() => void openPreview(page)}
                        title="Preview page"
                        aria-label={`Preview page ${idx + 1}`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="btn-icon !h-7 !w-full"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => removePage(page.uid)}
                        title="Delete page"
                        aria-label={`Delete page ${idx + 1}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* High-res preview modal */}
      <ModalDialog
        open={previewCard !== null}
        onClose={() => {
          setPreviewCard(null);
          setPreviewUrl('');
        }}
        title={previewCard ? `Page Preview — ${previewCard.sourceName}` : 'Page Preview'}
        subtitle={
          previewCard
            ? `Source page #${previewCard.pageIndex + 1} • Added rotation: ${previewCard.rotation}°`
            : undefined
        }
        footer={
          previewCard ? (
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const updated = { ...previewCard, rotation: (previewCard.rotation - 90 + 360) % 360 };
                  rotatePage(previewCard.uid, -90);
                  void openPreview(updated);
                }}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Rotate CCW</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const updated = { ...previewCard, rotation: (previewCard.rotation + 90) % 360 };
                  rotatePage(previewCard.uid, 90);
                  void openPreview(updated);
                }}
              >
                <RotateCw className="h-4 w-4" />
                <span>Rotate CW</span>
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void exportCards([previewCard], `${stripExtension(previewCard.sourceName)}-p${previewCard.pageIndex + 1}.pdf`)}
              >
                <Download className="h-4 w-4" />
                <span>Download Page</span>
              </button>
            </>
          ) : undefined
        }
      >
        <div className="flex min-h-[300px] items-center justify-center">
          {previewLoading ? (
            <div className="text-sm" style={{ color: 'var(--text-sub)' }}>
              Rendering high-resolution preview…
            </div>
          ) : previewUrl ? (
            <img
              src={previewUrl}
              alt="High resolution PDF page preview"
              className="max-h-[68vh] max-w-full rounded border bg-white shadow"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          ) : null}
        </div>
      </ModalDialog>
    </div>
  );
}
