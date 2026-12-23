import { lazy, Suspense, useCallback, useRef, useState, type KeyboardEvent } from 'react';
import {
  FileStack,
  PenLine,
  ScanText,
  ShieldAlert,
  ShieldCheck,
  Stamp,
} from 'lucide-react';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import type { HandoffFile } from './types/handoff.ts';

export type StudioTab = 'organize' | 'sign' | 'redact' | 'watermark' | 'ocr';

const PdfWorkbench = lazy(() =>
  import('./tools/PdfWorkbench.tsx').then((m) => ({ default: m.PdfWorkbench })),
);
const PdfSignFill = lazy(() =>
  import('./tools/PdfSignFill.tsx').then((m) => ({ default: m.PdfSignFill })),
);
const PdfRedactor = lazy(() =>
  import('./tools/PdfRedactor.tsx').then((m) => ({ default: m.PdfRedactor })),
);
const PdfWatermarkScrub = lazy(() =>
  import('./tools/PdfWatermarkScrub.tsx').then((m) => ({ default: m.PdfWatermarkScrub })),
);
const PdfOcr = lazy(() =>
  import('./tools/PdfOcr.tsx').then((m) => ({ default: m.PdfOcr })),
);

const TABS: Array<{
  id: StudioTab;
  index: string;
  label: string;
  title: string;
  description: string;
  icon: typeof FileStack;
}> = [
  {
    id: 'organize',
    index: '01',
    label: 'Organize',
    title: 'Organize & Split',
    description: 'Merge PDFs/images, drag-reorder, rotate, duplicate, extract ranges, split ZIP & flatten',
    icon: FileStack,
  },
  {
    id: 'sign',
    index: '02',
    label: 'Sign & Fill',
    title: 'Sign & Fill',
    description: 'Draw or type signatures, initials, dates, text fields & checkmarks with rotation-aware export',
    icon: PenLine,
  },
  {
    id: 'redact',
    index: '03',
    label: 'True Redact',
    title: 'True Rasterized Redaction',
    description: 'Burn opaque black boxes into 2×–3× page bitmaps to permanently destroy underlying text & vectors',
    icon: ShieldAlert,
  },
  {
    id: 'watermark',
    index: '04',
    label: 'Watermark & Meta',
    title: 'Watermark & Metadata Scrubber',
    description: 'Live diagonal, tiled & header/footer watermarks, Info inspector & 1-click XMP metadata scrub',
    icon: Stamp,
  },
  {
    id: 'ocr',
    index: '05',
    label: 'OCR',
    title: 'Local WASM OCR',
    description: 'Lazy-loaded Tesseract.js text extraction with editable output, TXT/MD & Searchable PDF export',
    icon: ScanText,
  },
];

function ToolFallback() {
  return (
    <div
      className="studio-card flex min-h-[320px] items-center justify-center gap-2.5 p-8 text-sm"
      style={{ color: 'var(--text-sub)' }}
      role="status"
      aria-live="polite"
    >
      <span
        className="h-4 w-4 animate-spin rounded-full border-2 border-t-transparent"
        style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }}
      />
      <span>Loading module…</span>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('organize');
  const [visitedTabs, setVisitedTabs] = useState<Set<StudioTab>>(() => new Set(['organize']));
  const [handoff] = useState<{ tab: StudioTab; file: File; nonce: number } | null>(null);
  const tabRefs = useRef<Record<StudioTab, HTMLButtonElement | null>>({
    organize: null,
    sign: null,
    redact: null,
    watermark: null,
    ocr: null,
  });

  const selectTab = useCallback((tab: StudioTab, focusButton = false) => {
    setActiveTab(tab);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    const el = tabRefs.current[tab];
    if (el) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (focusButton) el.focus();
    }
  }, []);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    if (idx === -1) return;

    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = TABS.length - 1;

    if (nextIdx !== -1) {
      event.preventDefault();
      selectTab(TABS[nextIdx].id, true);
    }
  };

  const activeMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];

  const incomingFor = (tab: StudioTab): HandoffFile | null =>
    handoff && handoff.tab === tab ? { file: handoff.file, nonce: handoff.nonce } : null;

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Swiss hairline signal bar */}
      <div className="h-[3px] w-full" style={{ backgroundColor: 'var(--accent)' }} aria-hidden="true" />

      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 shrink-0 items-center gap-2.5">
            <img src="./favicon.svg" alt="" className="h-8 w-8 shrink-0 rounded-[4px]" />
            <div className="flex items-center gap-2">
              <div className="leading-tight">
                <h1 className="truncate text-sm font-bold tracking-tight sm:text-base" style={{ color: 'var(--text-main)' }}>
                  PDF Studio
                </h1>
                <p className="hidden font-mono text-[10px] tracking-wider uppercase sm:block" style={{ color: 'var(--text-sub)' }}>
                  Precision Print &amp; Archival
                </p>
              </div>
              <span
                className="hidden items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase md:inline-flex"
                style={{
                  backgroundColor: 'var(--success-soft)',
                  color: 'var(--success)',
                  borderColor: 'color-mix(in srgb, var(--success) 35%, transparent)',
                }}
                title="100% Local • Zero Uploads — all processing stays in your browser"
              >
                <ShieldCheck className="h-3 w-3" />
                <span>Zero Upload</span>
              </span>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2">
            <div
              role="tablist"
              aria-label="PDF Studio tools"
              className="studio-tablist min-w-0"
              onKeyDown={handleTabKeyDown}
            >
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    id={`tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectTab(tab.id)}
                    className="studio-tab"
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: selected ? 'var(--accent)' : undefined }} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6">
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="font-mono text-xs font-bold tabular-nums" style={{ color: 'var(--accent)' }}>
              {activeMeta.index}
            </span>
            <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--text-main)' }}>
              {activeMeta.title}
            </h2>
            <p className="text-xs sm:text-sm" style={{ color: 'var(--text-sub)' }}>
              {activeMeta.description}
            </p>
          </div>
          <span className="hidden items-center gap-1.5 text-xs sm:inline-flex" style={{ color: 'var(--text-sub)' }}>
            <span className="kbd-hint">Ctrl+V</span>
            <span>Paste PDF</span>
          </span>
        </div>

        {/* Lazy-loaded once, preserved via hidden so loaded PDFs survive tab switches */}
        {visitedTabs.has('organize') && (
          <div role="tabpanel" aria-labelledby="tab-organize" hidden={activeTab !== 'organize'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfWorkbench active={activeTab === 'organize'} incomingFile={incomingFor('organize')} />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('sign') && (
          <div role="tabpanel" aria-labelledby="tab-sign" hidden={activeTab !== 'sign'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfSignFill active={activeTab === 'sign'} incomingFile={incomingFor('sign')} />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('redact') && (
          <div role="tabpanel" aria-labelledby="tab-redact" hidden={activeTab !== 'redact'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfRedactor active={activeTab === 'redact'} incomingFile={incomingFor('redact')} />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('watermark') && (
          <div role="tabpanel" aria-labelledby="tab-watermark" hidden={activeTab !== 'watermark'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfWatermarkScrub active={activeTab === 'watermark'} incomingFile={incomingFor('watermark')} />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('ocr') && (
          <div role="tabpanel" aria-labelledby="tab-ocr" hidden={activeTab !== 'ocr'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfOcr active={activeTab === 'ocr'} incomingFile={incomingFor('ocr')} />
            </Suspense>
          </div>
        )}
      </main>

      <footer
        className="border-t py-3.5 text-xs"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-sub)' }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
          <span className="font-mono text-[11px]">
            100% client-side · Zero server uploads · Zero telemetry
          </span>
          <a
            href="https://michaelrussell4.github.io/"
            className="font-semibold underline-offset-2 hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            michaelrussell4.github.io
          </a>
        </div>
      </footer>
    </div>
  );
}
