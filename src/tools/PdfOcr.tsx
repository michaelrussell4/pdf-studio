import { useCallback, useEffect, useRef, useState } from 'react';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { Worker as TesseractWorker } from 'tesseract.js';
import {
  Check,
  Copy,
  Download,
  FileText,
  ScanText,
  Square,
  Upload,
} from 'lucide-react';
import { copyText, downloadBlob, downloadText } from '../utils/download.ts';
import { ensureExtension, isPdfFile, parsePageRange, stripExtension } from '../utils/pdfHelpers.ts';
import { mapOcrWordToPdf, sanitizeForWinAnsi } from '../utils/pdfCoords.ts';
import { canvasToBlob, getPdfPageCount, renderPdfPageToCanvas } from '../utils/pdfRender.ts';
import { usePasteFiles } from '../utils/usePasteFiles.ts';
import { yieldToMain } from '../utils/yieldToMain.ts';
import { useToast } from '../components/Toast.tsx';
import type { HandoffFile } from '../types/handoff.ts';

export interface PdfOcrProps {
  active: boolean;
  incomingFile?: HandoffFile | null;
}

interface OcrWordBox {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

interface OcrPageResult {
  pageNumber: number; // 1-based
  text: string;
  confidence: number;
  imageWidthPx: number;
  imageHeightPx: number;
  pdfWidthPt: number;
  pdfHeightPt: number;
  imagePngBytes: ArrayBuffer;
  words: OcrWordBox[];
}

const LANGUAGES = [
  { code: 'eng', label: 'English (eng)' },
  { code: 'spa', label: 'Spanish (spa)' },
  { code: 'fra', label: 'French (fra)' },
  { code: 'deu', label: 'German (deu)' },
  { code: 'ita', label: 'Italian (ita)' },
  { code: 'por', label: 'Portuguese (por)' },
];

export function PdfOcr({ active, incomingFile }: PdfOcrProps) {
  const { notify } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<TesseractWorker | null>(null);
  const cancelRef = useRef(false);
  const handledNonceRef = useRef<number | null>(null);

  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [isImageSource, setIsImageSource] = useState(false);
  const [pageCount, setPageCount] = useState(0);
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [rangeInput, setRangeInput] = useState('1');
  const [language, setLanguage] = useState('eng');
  const [renderScale, setRenderScale] = useState<2 | 2.5>(2);
  const [isDragOver, setIsDragOver] = useState(false);

  const [running, setRunning] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [completedPages, setCompletedPages] = useState(0);
  const [totalTargetPages, setTotalTargetPages] = useState(0);

  const [results, setResults] = useState<OcrPageResult[]>([]);
  const [combinedText, setCombinedText] = useState('');
  const [copied, setCopied] = useState(false);
  const [buildingPdf, setBuildingPdf] = useState(false);

  const loadFile = useCallback(
    async (file: File) => {
      const pdf = isPdfFile(file);
      const img = file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(file.name);
      if (!pdf && !img) {
        notify('Please select a PDF or image file (PNG, JPG, WebP).', 'error');
        return;
      }
      try {
        setSourceFile(file);
        setResults([]);
        setCombinedText('');
        setCompletedPages(0);
        setProgressPct(0);

        if (pdf) {
          const buffer = await file.arrayBuffer();
          const count = await getPdfPageCount(buffer);
          setPdfBytes(buffer);
          setIsImageSource(false);
          setPageCount(count);
          setRangeInput(count === 1 ? '1' : `1-${Math.min(count, 5)}`);
          notify(`Loaded ${file.name} (${count} page${count === 1 ? '' : 's'}) ready for local OCR.`);
        } else {
          setPdfBytes(null);
          setIsImageSource(true);
          setPageCount(1);
          setScope('all');
          notify(`Loaded image ${file.name} ready for local OCR.`);
        }
      } catch (err) {
        notify(`Could not load file: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!incomingFile || handledNonceRef.current === incomingFile.nonce) return;
    handledNonceRef.current = incomingFile.nonce;
    void loadFile(incomingFile.file);
  }, [incomingFile, loadFile]);

  usePasteFiles(
    active,
    (files) => {
      if (files[0]) void loadFile(files[0]);
    },
    (f) => isPdfFile(f) || f.type.startsWith('image/'),
  );

  useEffect(() => {
    return () => {
      if (workerRef.current) {
        void workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  const targetPageIndices = isImageSource
    ? [0]
    : scope === 'all'
      ? Array.from({ length: pageCount }, (_, i) => i)
      : parsePageRange(rangeInput, pageCount);

  const imageFileToCanvas = async (file: File) => {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decoding failed'));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      return {
        canvas,
        widthPt: img.naturalWidth * 0.75,
        heightPt: img.naturalHeight * 0.75,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const runOcr = async () => {
    if (!sourceFile) return;
    if (targetPageIndices.length === 0) {
      notify('No valid pages match your selected range.', 'error');
      return;
    }

    cancelRef.current = false;
    setRunning(true);
    setResults([]);
    setCombinedText('');
    setCompletedPages(0);
    setTotalTargetPages(targetPageIndices.length);
    setProgressPct(2);
    setStatusLabel('Lazy-loading Tesseract.js WASM engine…');

    try {
      // STRICT lazy import so tesseract.js is never in the initial bundle!
      const { createWorker } = await import('tesseract.js');
      if (cancelRef.current) return;

      const worker = await createWorker(language, 1, {
        logger: (msg) => {
          if (cancelRef.current) return;
          if (msg.status === 'recognizing text') {
            setStatusLabel(`Recognizing text (${Math.round((msg.progress ?? 0) * 100)}%)…`);
          } else if (msg.status) {
            setStatusLabel(`${msg.status}…`);
          }
        },
      });
      workerRef.current = worker;

      const collected: OcrPageResult[] = [];

      for (let idx = 0; idx < targetPageIndices.length; idx++) {
        if (cancelRef.current) break;
        const pageNumber = targetPageIndices[idx] + 1;
        setStatusLabel(`Rendering page ${pageNumber} (${idx + 1}/${targetPageIndices.length})…`);

        const rendered = isImageSource
          ? await imageFileToCanvas(sourceFile)
          : await renderPdfPageToCanvas(pdfBytes!, pageNumber, renderScale, '#ffffff');

        const pngBlob = await canvasToBlob(rendered.canvas, 'image/png');
        const imagePngBytes = await pngBlob.arrayBuffer();

        if (cancelRef.current) break;

        setStatusLabel(`Running OCR on page ${pageNumber} (${idx + 1}/${targetPageIndices.length})…`);
        const recognition = await worker.recognize(
          rendered.canvas,
          {},
          { text: true, blocks: true },
        );

        const words: OcrWordBox[] = [];
        for (const block of recognition.data.blocks ?? []) {
          for (const para of block.paragraphs ?? []) {
            for (const line of para.lines ?? []) {
              for (const word of line.words ?? []) {
                const cleaned = word.text?.trim();
                if (!cleaned) continue;
                words.push({
                  text: cleaned,
                  confidence: word.confidence ?? 0,
                  bbox: {
                    x0: word.bbox.x0,
                    y0: word.bbox.y0,
                    x1: word.bbox.x1,
                    y1: word.bbox.y1,
                  },
                });
              }
            }
          }
        }

        collected.push({
          pageNumber,
          text: (recognition.data.text ?? '').trim(),
          confidence: recognition.data.confidence ?? 0,
          imageWidthPx: rendered.canvas.width,
          imageHeightPx: rendered.canvas.height,
          pdfWidthPt: rendered.widthPt,
          pdfHeightPt: rendered.heightPt,
          imagePngBytes,
          words,
        });

        const done = idx + 1;
        setCompletedPages(done);
        setProgressPct(Math.round((done / targetPageIndices.length) * 100));
        setResults([...collected]);
        setCombinedText(
          collected.map((p) => `--- Page ${p.pageNumber} ---\n${p.text}`).join('\n\n'),
        );
        await yieldToMain();
      }

      if (cancelRef.current) {
        notify('OCR cancelled.', 'info');
      } else {
        notify(`OCR complete across ${collected.length} page${collected.length === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      if (!cancelRef.current) {
        notify(`OCR failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (workerRef.current) {
        await workerRef.current.terminate();
        workerRef.current = null;
      }
      setRunning(false);
      setStatusLabel('');
    }
  };

  const cancelOcr = async () => {
    cancelRef.current = true;
    setStatusLabel('Cancelling…');
    if (workerRef.current) {
      await workerRef.current.terminate();
      workerRef.current = null;
    }
  };

  const handleCopy = async () => {
    const ok = await copyText(combinedText);
    if (ok) {
      setCopied(true);
      notify('Copied OCR text to clipboard.');
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      notify('Could not copy text.', 'error');
    }
  };

  const downloadMarkdown = () => {
    const base = stripExtension(sourceFile?.name ?? 'document');
    const mdBody =
      results.length > 0
        ? [
            `# ${base}`,
            '',
            ...results.flatMap((p) => [`## Page ${p.pageNumber}`, '', p.text || '*(no text detected)*', '']),
          ].join('\n')
        : `# ${base}\n\n${combinedText}\n`;
    downloadText(mdBody, `${base}-ocr.md`, 'text/markdown;charset=utf-8');
  };

  const downloadSearchablePdf = async () => {
    if (results.length === 0) return;
    setBuildingPdf(true);
    try {
      const outDoc = await PDFDocument.create();
      const font = await outDoc.embedFont(StandardFonts.Helvetica);

      for (const pageRes of results) {
        const embedded = await outDoc.embedPng(pageRes.imagePngBytes);
        const page = outDoc.addPage([pageRes.pdfWidthPt, pageRes.pdfHeightPt]);

        // Layer 1: crisp scanned page image
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: pageRes.pdfWidthPt,
          height: pageRes.pdfHeightPt,
        });

        // Layer 2: invisible positioned OCR text words (genuinely selectable & searchable!)
        for (const word of pageRes.words) {
          const safeWord = sanitizeForWinAnsi(word.text);
          if (!safeWord) continue;
          const mapped = mapOcrWordToPdf(
            word.bbox,
            pageRes.imageWidthPx,
            pageRes.imageHeightPx,
            pageRes.pdfWidthPt,
            pageRes.pdfHeightPt,
          );
          const naturalWidth = font.widthOfTextAtSize(safeWord, mapped.fontSize);
          const scaleAdjust = naturalWidth > 0 ? Math.min(2.2, Math.max(0.4, mapped.width / naturalWidth)) : 1;
          const fontSize = Math.max(4, mapped.fontSize * Math.min(scaleAdjust, 1.35));

          page.drawText(safeWord, {
            x: mapped.x,
            y: mapped.y,
            size: fontSize,
            font,
            color: rgb(0, 0, 0),
            opacity: 0,
          });
        }
      }

      const outBytes = await outDoc.save();
      const base = stripExtension(sourceFile?.name ?? 'document');
      const outName = ensureExtension(`${base}-searchable`, '.pdf');
      downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' }), outName);
      notify(`Downloaded searchable PDF: ${outName}.`);
    } catch (err) {
      notify(`Searchable PDF build failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBuildingPdf(false);
    }
  };

  const wordCount = combinedText.trim() ? combinedText.trim().split(/\s+/).length : 0;
  const avgConfidence =
    results.length > 0
      ? Math.round(results.reduce((acc, r) => acc + r.confidence, 0) / results.length)
      : 0;

  return (
    <div className="space-y-4">
      {/* Top toolbar */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" disabled={running} onClick={() => fileRef.current?.click()}>
            <Upload className="h-4 w-4" />
            <span>{sourceFile ? 'Replace File' : 'Open PDF / Scan'}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadFile(f);
              e.target.value = '';
            }}
          />
          {sourceFile && (
            <span className="max-w-xs truncate text-xs font-semibold">
              {sourceFile.name} ({pageCount}p)
            </span>
          )}
        </div>

        <span className="font-mono text-[11px]" style={{ color: 'var(--text-sub)' }}>
          WASM engine lazy-loads only on “Run OCR”
        </span>
      </div>

      {!sourceFile ? (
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
              void loadFile(f);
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
              <ScanText className="h-6 w-6" />
            </div>
            <div className="text-base font-bold">Drop a Scanned PDF or Image for Local OCR</div>
            <p className="max-w-md text-xs" style={{ color: 'var(--text-sub)' }}>
              Powered by Tesseract.js WebAssembly running right in your browser. Extract editable text,
              Markdown, or build a genuinely selectable Searchable PDF with invisible positioned text layers.
            </p>
          </button>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[310px_1fr]">
          {/* Controls */}
          <aside className="space-y-3">
            <div className="studio-card space-y-3.5 p-4 text-xs">
              <span className="swiss-kicker block">OCR Configuration</span>

              <label className="block space-y-1">
                <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                  Language Model
                </span>
                <select
                  value={language}
                  disabled={running}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="field-input w-full"
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>

              {!isImageSource && (
                <>
                  <div className="space-y-1.5">
                    <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                      Page Scope
                    </span>
                    <div className="segmented w-full">
                      <button
                        type="button"
                        disabled={running}
                        aria-pressed={scope === 'all'}
                        onClick={() => setScope('all')}
                        className="segmented-btn flex-1"
                      >
                        All ({pageCount})
                      </button>
                      <button
                        type="button"
                        disabled={running}
                        aria-pressed={scope === 'range'}
                        onClick={() => setScope('range')}
                        className="segmented-btn flex-1"
                      >
                        Range
                      </button>
                    </div>
                    {scope === 'range' && (
                      <input
                        type="text"
                        disabled={running}
                        value={rangeInput}
                        onChange={(e) => setRangeInput(e.target.value)}
                        placeholder={`1-${Math.min(pageCount, 3)}`}
                        className="field-input w-full"
                      />
                    )}
                    <div className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-sub)' }}>
                      {targetPageIndices.length} page{targetPageIndices.length === 1 ? '' : 's'} queued
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="font-semibold" style={{ color: 'var(--text-sub)' }}>
                      Scan DPI Scale
                    </span>
                    <div className="segmented w-full">
                      <button
                        type="button"
                        disabled={running}
                        aria-pressed={renderScale === 2}
                        onClick={() => setRenderScale(2)}
                        className="segmented-btn flex-1 font-mono"
                      >
                        2× (Fast)
                      </button>
                      <button
                        type="button"
                        disabled={running}
                        aria-pressed={renderScale === 2.5}
                        onClick={() => setRenderScale(2.5)}
                        className="segmented-btn flex-1 font-mono"
                      >
                        2.5× (Fine)
                      </button>
                    </div>
                  </div>
                </>
              )}

              {running ? (
                <button type="button" className="btn-danger w-full" onClick={() => void cancelOcr()}>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Cancel OCR</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary w-full"
                  disabled={targetPageIndices.length === 0}
                  onClick={() => void runOcr()}
                >
                  <ScanText className="h-4 w-4" />
                  <span>Run OCR</span>
                </button>
              )}

              {(running || completedPages > 0) && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span>
                      Page {completedPages} / {totalTargetPages || targetPageIndices.length}
                    </span>
                    <span>{progressPct}%</span>
                  </div>
                  <progress className="studio-progress" value={progressPct} max={100} />
                  {statusLabel && (
                    <p className="truncate text-[11px]" style={{ color: 'var(--text-sub)' }}>
                      {statusLabel}
                    </p>
                  )}
                </div>
              )}
            </div>

            {results.length > 0 && (
              <div className="studio-card space-y-2 p-4 text-xs">
                <span className="swiss-kicker block">Extraction Stats</span>
                <div className="grid grid-cols-3 gap-1.5 font-mono">
                  <div className="studio-subtle p-2 text-center">
                    <div className="text-sm font-bold tabular-nums">{results.length}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-sub)' }}>
                      Pages
                    </div>
                  </div>
                  <div className="studio-subtle p-2 text-center">
                    <div className="text-sm font-bold tabular-nums">{wordCount}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-sub)' }}>
                      Words
                    </div>
                  </div>
                  <div className="studio-subtle p-2 text-center">
                    <div className="text-sm font-bold tabular-nums">{avgConfidence}%</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-sub)' }}>
                      Conf.
                    </div>
                  </div>
                </div>
              </div>
            )}
          </aside>

          {/* Editable text output + export actions */}
          <section className="studio-card flex min-h-[500px] flex-col p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <span className="swiss-kicker">Extracted Text (Editable)</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                  disabled={!combinedText}
                  onClick={() => void handleCopy()}
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy Text'}</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                  disabled={!combinedText}
                  onClick={() =>
                    downloadText(
                      combinedText,
                      `${stripExtension(sourceFile.name)}-ocr.txt`,
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>.txt</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                  disabled={!combinedText}
                  onClick={downloadMarkdown}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>.md</span>
                </button>
                <button
                  type="button"
                  className="btn-primary !px-2.5 !py-1.5 !text-xs"
                  disabled={results.length === 0 || buildingPdf}
                  onClick={() => void downloadSearchablePdf()}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{buildingPdf ? 'Building…' : 'Searchable PDF'}</span>
                </button>
              </div>
            </div>

            <textarea
              value={combinedText}
              onChange={(e) => setCombinedText(e.target.value)}
              placeholder={
                running
                  ? 'Recognizing text locally — extracted pages will appear here as they complete…'
                  : 'Click "Run OCR" to extract text locally with Tesseract.js WebAssembly.'
              }
              aria-label="Extracted OCR text"
              className="field-input flex-1 resize-y font-mono text-xs leading-relaxed"
              style={{ minHeight: '420px' }}
            />
          </section>
        </div>
      )}
    </div>
  );
}
