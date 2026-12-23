import { lazy, Suspense, useCallback, useRef, useState, type KeyboardEvent } from 'react';
import { FileStack, ImageDown, ShieldCheck, Sparkles, Wand2 } from 'lucide-react';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import type { HandoffFile } from './tools/BackgroundRemover.tsx';

export type StudioTab = 'pdf' | 'transparent' | 'svg' | 'compress';

const PdfWorkbench = lazy(() =>
  import('./tools/PdfWorkbench.tsx').then((m) => ({ default: m.PdfWorkbench })),
);
const BackgroundRemover = lazy(() =>
  import('./tools/BackgroundRemover.tsx').then((m) => ({ default: m.BackgroundRemover })),
);
const SvgVectorizer = lazy(() =>
  import('./tools/SvgVectorizer.tsx').then((m) => ({ default: m.SvgVectorizer })),
);
const ImageCompressor = lazy(() =>
  import('./tools/ImageCompressor.tsx').then((m) => ({ default: m.ImageCompressor })),
);

const TABS: Array<{
  id: StudioTab;
  label: string;
  title: string;
  description: string;
  icon: typeof FileStack;
  pasteHint: boolean;
}> = [
  {
    id: 'pdf',
    label: 'PDF',
    title: 'PDF Workbench',
    description: 'Merge, reorder, rotate, duplicate, extract & split PDFs',
    icon: FileStack,
    pasteHint: true,
  },
  {
    id: 'transparent',
    label: 'Transparent BG',
    title: 'Transparent Background',
    description: 'Auto-remove backgrounds, erase pockets, defringe & trim PNG/WebP',
    icon: Wand2,
    pasteHint: true,
  },
  {
    id: 'svg',
    label: 'To SVG',
    title: 'Raster to SVG',
    description: 'Trace PNG/JPG logos & icons into clean vector paths',
    icon: Sparkles,
    pasteHint: true,
  },
  {
    id: 'compress',
    label: 'Compress',
    title: 'Image Compressor',
    description: 'Batch resize, convert (WebP/JPEG/PNG) & shrink images live',
    icon: ImageDown,
    pasteHint: true,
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
      <span>Loading tool…</span>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('pdf');
  const [visitedTabs, setVisitedTabs] = useState<Set<StudioTab>>(() => new Set(['pdf']));
  const [handoff, setHandoff] = useState<{ tab: StudioTab; file: File; nonce: number } | null>(null);
  const handoffNonceRef = useRef(0);
  const tabRefs = useRef<Record<StudioTab, HTMLButtonElement | null>>({
    pdf: null,
    transparent: null,
    svg: null,
    compress: null,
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

  const handleSendFile = useCallback(
    (file: File, target: StudioTab) => {
      handoffNonceRef.current += 1;
      setHandoff({ tab: target, file, nonce: handoffNonceRef.current });
      selectTab(target);
    },
    [selectTab],
  );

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
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 88%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 shrink-0 items-center gap-2.5">
            <img src="./favicon.svg" alt="" className="h-8 w-8 shrink-0 rounded-lg shadow-sm" />
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-bold tracking-tight sm:text-base" style={{ color: 'var(--text-main)' }}>
                PDF &amp; Image Studio
              </h1>
              <span
                className="hidden items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold md:inline-flex"
                style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                title="100% Local • Zero Uploads — all processing stays in your browser"
              >
                <ShieldCheck className="h-3 w-3" />
                <span>Local</span>
              </span>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2">
            <div
              role="tablist"
              aria-label="Studio tools"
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
                    <Icon className="h-4 w-4 shrink-0" />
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
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--text-main)' }}>
              {activeMeta.title}
            </h2>
            <p className="text-xs sm:text-sm" style={{ color: 'var(--text-sub)' }}>
              {activeMeta.description}
            </p>
          </div>
          {activeMeta.pasteHint && (
            <span className="hidden items-center gap-1.5 text-xs sm:inline-flex" style={{ color: 'var(--text-sub)' }}>
              <span className="kbd-hint">Ctrl+V</span>
              <span>Paste file</span>
            </span>
          )}
        </div>

        {/* Lazy-loaded once, then preserved via hidden so loaded files survive tab switches */}
        {visitedTabs.has('pdf') && (
          <div role="tabpanel" aria-labelledby="tab-pdf" hidden={activeTab !== 'pdf'}>
            <Suspense fallback={<ToolFallback />}>
              <PdfWorkbench active={activeTab === 'pdf'} incomingFile={incomingFor('pdf')} />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('transparent') && (
          <div role="tabpanel" aria-labelledby="tab-transparent" hidden={activeTab !== 'transparent'}>
            <Suspense fallback={<ToolFallback />}>
              <BackgroundRemover
                active={activeTab === 'transparent'}
                incomingFile={incomingFor('transparent')}
                onSendFile={handleSendFile}
              />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('svg') && (
          <div role="tabpanel" aria-labelledby="tab-svg" hidden={activeTab !== 'svg'}>
            <Suspense fallback={<ToolFallback />}>
              <SvgVectorizer
                active={activeTab === 'svg'}
                incomingFile={incomingFor('svg')}
                onSendFile={handleSendFile}
              />
            </Suspense>
          </div>
        )}

        {visitedTabs.has('compress') && (
          <div role="tabpanel" aria-labelledby="tab-compress" hidden={activeTab !== 'compress'}>
            <Suspense fallback={<ToolFallback />}>
              <ImageCompressor
                active={activeTab === 'compress'}
                incomingFile={incomingFor('compress')}
                onSendFile={handleSendFile}
              />
            </Suspense>
          </div>
        )}
      </main>

      <footer
        className="border-t py-3.5 text-center text-xs"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-sub)' }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
          <span>All processing runs locally in your browser • Zero uploads • Zero tracking</span>
          <a
            href="https://michaelrussell4.github.io/"
            className="underline-offset-2 hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            michaelrussell4.github.io
          </a>
        </div>
      </footer>
    </div>
  );
}
