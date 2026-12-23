import { useCallback, useEffect, useRef, useState } from 'react';
import { PDFDocument, PDFName, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  FileSearch,
  ShieldCheck,
  Stamp,
  Upload,
} from 'lucide-react';
import { downloadBlob } from '../utils/download.ts';
import { ensureExtension, isPdfFile, parsePageRange, stripExtension } from '../utils/pdfHelpers.ts';
import {
  formatPdfDate,
  hexToRgbNormalized,
  parseKeywords,
  sanitizeForWinAnsi,
} from '../utils/pdfCoords.ts';
import { getPdfPageCount, renderPdfPageToDataUrl, type RenderedPage } from '../utils/pdfRender.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { useToast } from '../components/Toast.tsx';
import { RangeSlider } from '../components/RangeSlider.tsx';
import type { HandoffFile } from '../types/handoff.ts';

export interface PdfWatermarkScrubProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
}

type WatermarkStyle = 'diagonal' | 'tiled' | 'header-footer';
type WatermarkScope = 'all' | 'first' | 'range';

interface PdfMetadataSnapshot {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate: string;
  modDate: string;
  hasXmp: boolean;
  xmpBytes: number;
}

const PRESET_TEXTS = [
  'CONFIDENTIAL',
  'DRAFT',
  'FOR MORTGAGE UNDERWRITING ONLY',
  'DO NOT DISTRIBUTE',
  'COPY',
];

const COLOR_SWATCHES = [
  { label: 'Signal Crimson', value: '#D92D20' },
  { label: 'Graphite', value: '#111214' },
  { label: 'Slate Gray', value: '#4B5563' },
  { label: 'Archival Blue', value: '#1D4ED8' },
  { label: 'Forest Green', value: '#047857' },
];

async function readPdfMetadata(bytes: ArrayBuffer): Promise<PdfMetadataSnapshot> {
  const doc = await PDFDocument.load(bytes.slice(0), { ignoreEncryption: true, updateMetadata: false });
  const xmpRef = doc.catalog.get(PDFName.of('Metadata'));
  let hasXmp = false;
  let xmpBytes = 0;
  if (xmpRef) {
    hasXmp = true;
    try {
      const resolved = doc.context.lookup(xmpRef) as { getContents?: () => Uint8Array; contents?: Uint8Array } | undefined;
      const contents = resolved?.getContents?.() ?? resolved?.contents;
      if (contents) xmpBytes = contents.byteLength;
    } catch {
      xmpBytes = 0;
    }
  }

  return {
    title: doc.getTitle() ?? '',
    author: doc.getAuthor() ?? '',
    subject: doc.getSubject() ?? '',
    keywords: doc.getKeywords() ?? '',
    creator: doc.getCreator() ?? '',
    producer: doc.getProducer() ?? '',
    creationDate: formatPdfDate(doc.getCreationDate()),
    modDate: formatPdfDate(doc.getModificationDate()),
    hasXmp,
    xmpBytes,
  };
}

export function PdfWatermarkScrub({ active, incomingFile }: PdfWatermarkScrubProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const handledNonceRef = useRef<number | null>(null);

  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState('');
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderedPage, setRenderedPage] = useState<RenderedPage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [mode, setMode] = useState<'watermark' | 'metadata'>('watermark');

  // Watermark settings
  const [wmText, setWmText] = useState('CONFIDENTIAL');
  const [wmStyle, setWmStyle] = useState<WatermarkStyle>('diagonal');
  const [wmOpacity, setWmOpacity] = useState(0.22);
  const [wmRotation, setWmRotation] = useState(40);
  const [wmFontSize, setWmFontSize] = useState(48);
  const [wmColor, setWmColor] = useState('#D92D20');
  const [wmScope, setWmScope] = useState<WatermarkScope>('all');
  const [wmRange, setWmRange] = useState('');
  const [scrubXmpWithWm, setScrubXmpWithWm] = useState(false);

  // Metadata state
  const [meta, setMeta] = useState<PdfMetadataSnapshot | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editKeywords, setEditKeywords] = useState('');
  const [removeXmp, setRemoveXmp] = useState(true);
  const [busy, setBusy] = useState(false);

  const targetPageIndices = (() => {
    if (pageCount <= 0) return [];
    if (wmScope === 'first') return [0];
    if (wmScope === 'range') return parsePageRange(wmRange, pageCount);
    return Array.from({ length: pageCount }, (_, i) => i);
  })();

  const isPreviewWatermarked = targetPageIndices.includes(currentPage - 1);

  const loadPdf = useCallback(
    async (file: File) => {
      if (!isPdfFile(file)) {
        notify('Please select a valid PDF file.', 'error');
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const [count, snapshot] = await Promise.all([
          getPdfPageCount(buffer),
          readPdfMetadata(buffer),
        ]);
        setPdfBytes(buffer);
        setFileName(file.name);
        setPageCount(count);
        setCurrentPage(1);
        setMeta(snapshot);
        setEditTitle(snapshot.title);
        setEditAuthor(snapshot.author);
        setEditSubject(snapshot.subject);
        setEditKeywords(snapshot.keywords);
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

  useEffect(() => {
    if (!pdfBytes || currentPage < 1 || currentPage > pageCount) {
      setRenderedPage(null);
      return;
    }
    let cancelled = false;
    setLoadingPage(true);
    void renderPdfPageToDataUrl(pdfBytes, currentPage, 1.5)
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

  const exportWatermarkedPdf = async () => {
    if (!pdfBytes) return;
    const text = sanitizeForWinAnsi(wmText.trim());
    if (!text) {
      notify('Enter watermark text (Latin characters).', 'error');
      return;
    }
    if (targetPageIndices.length === 0) {
      notify('No pages match the selected scope.', 'error');
      return;
    }

    setBusy(true);
    try {
      const pdfDoc = await PDFDocument.load(pdfBytes.slice(0), {
        ignoreEncryption: true,
        updateMetadata: false,
      });
      const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      const { r, g, b } = hexToRgbNormalized(wmColor);
      const color = rgb(r, g, b);
      const pages = pdfDoc.getPages();

      for (const idx of targetPageIndices) {
        const page = pages[idx];
        if (!page) continue;
        const { width, height } = page.getSize();
        const textWidth = font.widthOfTextAtSize(text, wmFontSize);
        const textHeight = font.heightAtSize(wmFontSize);

        if (wmStyle === 'diagonal') {
          const rad = (wmRotation * Math.PI) / 180;
          const cx = width / 2;
          const cy = height / 2;
          // Center rotated text block around page center
          const x = cx - (textWidth / 2) * Math.cos(rad) + (textHeight / 4) * Math.sin(rad);
          const y = cy - (textWidth / 2) * Math.sin(rad) - (textHeight / 4) * Math.cos(rad);
          page.drawText(text, {
            x,
            y,
            size: wmFontSize,
            font,
            color,
            opacity: wmOpacity,
            rotate: degrees(wmRotation),
          });
        } else if (wmStyle === 'tiled') {
          const tileSize = Math.max(12, Math.round(wmFontSize * 0.55));
          const tw = font.widthOfTextAtSize(text, tileSize);
          const stepX = Math.max(tw + 72, width / 3);
          const stepY = Math.max(tileSize * 5, height / 5);
          for (let y = -stepY * 0.5; y <= height + stepY * 0.5; y += stepY) {
            for (let x = -stepX * 0.5; x <= width + stepX * 0.5; x += stepX) {
              page.drawText(text, {
                x,
                y,
                size: tileSize,
                font,
                color,
                opacity: wmOpacity,
                rotate: degrees(wmRotation),
              });
            }
          }
        } else {
          // Header & Footer centered horizontal stamps
          const hfSize = Math.max(9, Math.min(24, Math.round(wmFontSize * 0.32)));
          const hfWidth = font.widthOfTextAtSize(text, hfSize);
          const x = (width - hfWidth) / 2;
          page.drawText(text, {
            x,
            y: height - hfSize - 18,
            size: hfSize,
            font,
            color,
            opacity: wmOpacity,
          });
          page.drawText(text, {
            x,
            y: 18,
            size: hfSize,
            font,
            color,
            opacity: wmOpacity,
          });
        }
      }

      if (scrubXmpWithWm) {
        pdfDoc.setTitle('');
        pdfDoc.setAuthor('');
        pdfDoc.setSubject('');
        pdfDoc.setKeywords([]);
        pdfDoc.setCreator('');
        pdfDoc.setProducer('');
        const infoRef = pdfDoc.context.trailerInfo.Info;
        if (infoRef) {
          const infoDict = pdfDoc.context.lookup(infoRef) as {
            delete?: (key: PDFName) => void;
          } | undefined;
          if (infoDict?.delete) {
            for (const key of [
              'Title',
              'Author',
              'Subject',
              'Keywords',
              'Creator',
              'Producer',
              'CreationDate',
              'ModDate',
              'Trapped',
            ]) {
              infoDict.delete(PDFName.of(key));
            }
          }
        }
        pdfDoc.catalog.delete(PDFName.of('Metadata'));
      }

      const outBytes = await pdfDoc.save();
      const outName = ensureExtension(`${stripExtension(fileName)}-watermarked`, '.pdf');
      downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' }), outName);
      notify(`Applied watermark to ${targetPageIndices.length} page${targetPageIndices.length === 1 ? '' : 's'} → ${outName}.`);
    } catch (err) {
      notify(`Watermark export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const exportScrubbedMetadata = async (scrubAll: boolean) => {
    if (!pdfBytes) return;
    setBusy(true);
    try {
      const pdfDoc = await PDFDocument.load(pdfBytes.slice(0), {
        ignoreEncryption: true,
        updateMetadata: false,
      });

      if (scrubAll) {
        pdfDoc.setTitle('');
        pdfDoc.setAuthor('');
        pdfDoc.setSubject('');
        pdfDoc.setKeywords([]);
        pdfDoc.setCreator('');
        pdfDoc.setProducer('');
        // Attempt to clear raw Info dictionary date/text keys
        const infoRef = pdfDoc.context.trailerInfo.Info;
        if (infoRef) {
          const infoDict = pdfDoc.context.lookup(infoRef) as {
            delete?: (key: PDFName) => void;
          } | undefined;
          if (infoDict?.delete) {
            for (const key of [
              'Title',
              'Author',
              'Subject',
              'Keywords',
              'Creator',
              'Producer',
              'CreationDate',
              'ModDate',
              'Trapped',
            ]) {
              infoDict.delete(PDFName.of(key));
            }
          }
        }
        if (removeXmp) {
          pdfDoc.catalog.delete(PDFName.of('Metadata'));
        }
      } else {
        pdfDoc.setTitle(editTitle);
        pdfDoc.setAuthor(editAuthor);
        pdfDoc.setSubject(editSubject);
        pdfDoc.setKeywords(parseKeywords(editKeywords));
        if (removeXmp) {
          pdfDoc.catalog.delete(PDFName.of('Metadata'));
        }
      }

      const outBytes = await pdfDoc.save();
      const suffix = scrubAll ? '-clean' : '-metadata';
      const outName = ensureExtension(`${stripExtension(fileName)}${suffix}`, '.pdf');
      downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' }), outName);

      // Update displayed snapshot from the newly saved bytes
      const nextSnap = await readPdfMetadata(outBytes.slice().buffer as ArrayBuffer);
      setMeta(nextSnap);
      setEditTitle(nextSnap.title);
      setEditAuthor(nextSnap.author);
      setEditSubject(nextSnap.subject);
      setEditKeywords(nextSnap.keywords);
      notify(scrubAll ? `All metadata scrubbed and saved to ${outName}.` : `Updated metadata saved to ${outName}.`);
    } catch (err) {
      notify(`Metadata save failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const metadataRows = meta
    ? [
        { label: 'Title', value: meta.title || '—' },
        { label: 'Author', value: meta.author || '—' },
        { label: 'Subject', value: meta.subject || '—' },
        { label: 'Keywords', value: meta.keywords || '—' },
        { label: 'Creator App', value: meta.creator || '—' },
        { label: 'PDF Producer', value: meta.producer || '—' },
        { label: 'Creation Date', value: meta.creationDate },
        { label: 'Modified Date', value: meta.modDate },
        {
          label: 'XMP Stream',
          value: meta.hasXmp
            ? `Present${meta.xmpBytes ? ` (${meta.xmpBytes} bytes)` : ''}`
            : 'Absent (clean)',
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      {/* Top toolbar */}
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
          <div className="segmented">
            <button
              type="button"
              aria-pressed={mode === 'watermark'}
              onClick={() => setMode('watermark')}
              className="segmented-btn"
            >
              <Stamp className="h-3.5 w-3.5" />
              <span>Watermark</span>
            </button>
            <button
              type="button"
              aria-pressed={mode === 'metadata'}
              onClick={() => setMode('metadata')}
              className="segmented-btn"
            >
              <FileSearch className="h-3.5 w-3.5" />
              <span>Metadata Scrubber</span>
            </button>
          </div>
        </div>

        {pdfBytes && (
          <div className="flex items-center gap-2">
            <span className="max-w-[200px] truncate text-xs font-semibold">{fileName}</span>
            <span className="h-4 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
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
              <span className="px-1 font-mono text-xs font-semibold tabular-nums">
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
          </div>
        )}
      </div>

      {!pdfBytes ? (
        <div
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
          <button
            type="button"
            data-active={isDragOver}
            onClick={() => fileRef.current?.click()}
            className="dropzone flex min-h-[360px] w-full cursor-pointer flex-col items-center justify-center gap-3 p-10 text-center"
          >
            <div
              className="flex h-12 w-12 items-center justify-center rounded-[2px] border"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent)' }}
            >
              <Stamp className="h-6 w-6" />
            </div>
            <div className="text-base font-bold">Drop a PDF to Watermark or Scrub Metadata</div>
            <p className="max-w-md text-xs" style={{ color: 'var(--text-sub)' }}>
              Stamp diagonal, tiled, or header/footer watermarks with live preview, inspect hidden Info
              fields &amp; XMP streams, and strip all identifying metadata in one click.
            </p>
          </button>
        </div>
      ) : mode === 'watermark' ? (
        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          {/* Watermark controls */}
          <aside className="studio-card space-y-3.5 p-4 text-xs">
            <div className="space-y-1.5">
              <label htmlFor="wm-text" className="swiss-kicker block">
                Watermark Text
              </label>
              <input
                id="wm-text"
                type="text"
                value={wmText}
                onChange={(e) => setWmText(e.target.value)}
                className="field-input w-full"
                placeholder="CONFIDENTIAL"
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {PRESET_TEXTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setWmText(p)}
                    aria-pressed={wmText === p}
                    className="tool-pill !py-0.5 !text-[10px]"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="swiss-kicker block">Layout Style</span>
              <div className="segmented w-full">
                {(
                  [
                    { id: 'diagonal', label: 'Diagonal' },
                    { id: 'tiled', label: 'Tiled Grid' },
                    { id: 'header-footer', label: 'Header/Footer' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={wmStyle === s.id}
                    onClick={() => setWmStyle(s.id)}
                    className="segmented-btn flex-1 !px-2 !text-[11px]"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <RangeSlider
              label="Opacity"
              min={0.05}
              max={0.85}
              step={0.01}
              value={wmOpacity}
              displayValue={`${Math.round(wmOpacity * 100)}%`}
              onChange={setWmOpacity}
            />

            <RangeSlider
              label="Rotation Angle"
              min={-75}
              max={75}
              step={1}
              disabled={wmStyle === 'header-footer'}
              value={wmRotation}
              displayValue={`${wmRotation}°`}
              onChange={setWmRotation}
            />

            <RangeSlider
              label="Font Size"
              min={18}
              max={96}
              step={2}
              value={wmFontSize}
              displayValue={`${wmFontSize} pt`}
              onChange={setWmFontSize}
            />

            <div className="space-y-1.5">
              <span className="swiss-kicker block">Ink Color</span>
              <div className="flex items-center gap-2">
                {COLOR_SWATCHES.map((sw) => (
                  <button
                    key={sw.value}
                    type="button"
                    onClick={() => setWmColor(sw.value)}
                    title={sw.label}
                    aria-label={sw.label}
                    className="h-6 w-6 rounded-[2px] border"
                    style={{
                      backgroundColor: sw.value,
                      borderColor: wmColor === sw.value ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: wmColor === sw.value ? '0 0 0 2px var(--bg-surface), 0 0 0 3.5px var(--accent)' : undefined,
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={wmColor}
                  onChange={(e) => setWmColor(e.target.value)}
                  aria-label="Custom watermark color"
                  className="h-6 w-8 cursor-pointer rounded-[2px] border p-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="swiss-kicker block">Page Scope</span>
              <div className="segmented w-full">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'first', label: 'First Only' },
                    { id: 'range', label: 'Custom' },
                  ] as const
                ).map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    aria-pressed={wmScope === sc.id}
                    onClick={() => setWmScope(sc.id)}
                    className="segmented-btn flex-1"
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
              {wmScope === 'range' && (
                <input
                  type="text"
                  value={wmRange}
                  onChange={(e) => setWmRange(e.target.value)}
                  placeholder={`e.g. 1-3, 5 (max ${pageCount})`}
                  className="field-input w-full"
                />
              )}
              <div className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-sub)' }}>
                Matches {targetPageIndices.length} of {pageCount} page{pageCount === 1 ? '' : 's'}
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={scrubXmpWithWm}
                onChange={(e) => setScrubXmpWithWm(e.target.checked)}
              />
              <span>Also scrub metadata on export</span>
            </label>

            <button
              type="button"
              className="btn-primary w-full"
              disabled={busy || targetPageIndices.length === 0 || !wmText.trim()}
              onClick={() => void exportWatermarkedPdf()}
            >
              <Download className="h-4 w-4" />
              <span>{busy ? 'Applying…' : 'Export Watermarked PDF'}</span>
            </button>
          </aside>

          {/* Live preview stage */}
          <section className="studio-canvas-stage flex min-h-[540px] flex-col items-center justify-center p-4">
            {loadingPage || !renderedPage ? (
              <div className="text-sm" style={{ color: 'var(--text-sub)' }}>
                Rendering preview…
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div
                  className="relative inline-block overflow-hidden bg-white shadow-lg"
                  style={{ border: '1px solid var(--border-strong)' }}
                >
                  <img
                    src={renderedPage.dataUrl}
                    alt={`Watermark preview on page ${currentPage}`}
                    className="block max-h-[74vh] max-w-full"
                  />
                  {isPreviewWatermarked && wmText.trim() && (
                    <div className="pointer-events-none absolute inset-0 overflow-hidden select-none">
                      {wmStyle === 'diagonal' && (
                        <div className="flex h-full w-full items-center justify-center">
                          <span
                            className="whitespace-nowrap font-bold tracking-tight"
                            style={{
                              color: wmColor,
                              opacity: wmOpacity,
                              fontSize: `${Math.max(12, wmFontSize * 0.9)}px`,
                              transform: `rotate(${-wmRotation}deg)`,
                              lineHeight: 1,
                            }}
                          >
                            {wmText}
                          </span>
                        </div>
                      )}
                      {wmStyle === 'tiled' && (
                        <div
                          className="grid h-[140%] w-[140%] -translate-x-[15%] -translate-y-[15%] grid-cols-3 place-items-center"
                          style={{ transform: `translate(-15%, -15%)` }}
                        >
                          {Array.from({ length: 15 }, (_, i) => (
                            <span
                              key={i}
                              className="whitespace-nowrap font-bold"
                              style={{
                                color: wmColor,
                                opacity: wmOpacity,
                                fontSize: `${Math.max(9, wmFontSize * 0.42)}px`,
                                transform: `rotate(${-wmRotation}deg)`,
                              }}
                            >
                              {wmText}
                            </span>
                          ))}
                        </div>
                      )}
                      {wmStyle === 'header-footer' && (
                        <>
                          <div
                            className="absolute inset-x-0 top-3 text-center font-bold"
                            style={{
                              color: wmColor,
                              opacity: wmOpacity,
                              fontSize: `${Math.max(8, wmFontSize * 0.28)}px`,
                            }}
                          >
                            {wmText}
                          </div>
                          <div
                            className="absolute inset-x-0 bottom-3 text-center font-bold"
                            style={{
                              color: wmColor,
                              opacity: wmOpacity,
                              fontSize: `${Math.max(8, wmFontSize * 0.28)}px`,
                            }}
                          >
                            {wmText}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-sub)' }}>
                  {isPreviewWatermarked ? `Previewing watermark on Page ${currentPage}` : `Page ${currentPage} excluded by scope`}
                </span>
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Metadata Inspector & Scrubber */
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="studio-card space-y-3 p-4">
            <div className="flex items-center justify-between">
              <span className="swiss-kicker">Detected PDF Metadata</span>
              {meta?.hasXmp ? (
                <span
                  className="rounded-[2px] px-2 py-0.5 text-[10px] font-bold uppercase"
                  style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
                >
                  XMP Stream Detected
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-[2px] px-2 py-0.5 text-[10px] font-bold uppercase"
                  style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                >
                  <ShieldCheck className="h-3 w-3" />
                  No XMP Stream
                </span>
              )}
            </div>

            <div className="overflow-hidden border" style={{ borderColor: 'var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {metadataRows.map((row, idx) => (
                    <tr
                      key={row.label}
                      style={{
                        borderTop: idx > 0 ? '1px solid var(--border-subtle)' : undefined,
                        backgroundColor: idx % 2 === 1 ? 'var(--bg-subtle)' : 'transparent',
                      }}
                    >
                      <th
                        scope="row"
                        className="w-36 px-3 py-2 text-left font-semibold"
                        style={{ color: 'var(--text-sub)' }}
                      >
                        {row.label}
                      </th>
                      <td className="break-all px-3 py-2 font-mono text-[11px]" style={{ color: 'var(--text-main)' }}>
                        {row.value}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div
              className="flex items-center justify-between gap-3 border p-3"
              style={{
                borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)',
                backgroundColor: 'var(--accent-soft)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <div className="text-xs">
                <div className="font-bold" style={{ color: 'var(--text-main)' }}>
                  1-Click Archival Scrub
                </div>
                <p style={{ color: 'var(--text-sub)' }}>
                  Clears all Info fields, creation/mod dates, creator app, producer, and XMP catalog stream.
                </p>
              </div>
              <button
                type="button"
                className="btn-primary shrink-0"
                disabled={busy}
                onClick={() => void exportScrubbedMetadata(true)}
              >
                <Eraser className="h-4 w-4" />
                <span>Scrub All Metadata &amp; Save</span>
              </button>
            </div>
          </div>

          <div className="studio-card space-y-3.5 p-4 text-xs">
            <span className="swiss-kicker block">Edit Info Fields &amp; Save</span>
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Title
                </span>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="field-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Author
                </span>
                <input
                  type="text"
                  value={editAuthor}
                  onChange={(e) => setEditAuthor(e.target.value)}
                  className="field-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Subject
                </span>
                <input
                  type="text"
                  value={editSubject}
                  onChange={(e) => setEditSubject(e.target.value)}
                  className="field-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Keywords (comma-separated)
                </span>
                <input
                  type="text"
                  value={editKeywords}
                  onChange={(e) => setEditKeywords(e.target.value)}
                  className="field-input w-full"
                  placeholder="finance, quarterly, internal"
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  checked={removeXmp}
                  onChange={(e) => setRemoveXmp(e.target.checked)}
                />
                <span>Remove XMP `/Metadata` stream from PDF catalog</span>
              </label>
            </div>
            <button
              type="button"
              className="btn-secondary w-full"
              disabled={busy}
              onClick={() => void exportScrubbedMetadata(false)}
            >
              <Download className="h-4 w-4" />
              <span>Save Updated Metadata PDF</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
