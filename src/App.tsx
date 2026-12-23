import { useState } from 'react';
import { FileStack, ImageDown, ShieldCheck, Sparkles } from 'lucide-react';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import { PdfWorkbench } from './tools/PdfWorkbench.tsx';
import { SvgVectorizer } from './tools/SvgVectorizer.tsx';
import { ImageCompressor } from './tools/ImageCompressor.tsx';

type StudioTab = 'pdf' | 'svg' | 'compress';

const TABS: Array<{ id: StudioTab; label: string; description: string; icon: typeof FileStack }> = [
  {
    id: 'pdf',
    label: 'PDF Workbench',
    description: 'Merge, reorder, rotate, duplicate, extract & split PDFs',
    icon: FileStack,
  },
  {
    id: 'svg',
    label: 'Raster to SVG',
    description: 'Trace PNG/JPG logos & icons into clean vector paths',
    icon: Sparkles,
  },
  {
    id: 'compress',
    label: 'Image Compressor',
    description: 'Batch resize, convert (WebP/JPEG/PNG) & shrink images',
    icon: ImageDown,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('pdf');

  return (
    <div className="flex min-h-screen flex-col">
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 88%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <img src="./favicon.svg" alt="" className="h-9 w-9 shrink-0 rounded-xl shadow-sm" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold tracking-tight" style={{ color: 'var(--text-main)' }}>
                  PDF &amp; Image Studio
                </h1>
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                >
                  <ShieldCheck className="h-3 w-3" />
                  <span>100% Local • Zero Uploads</span>
                </span>
              </div>
              <p className="text-xs" style={{ color: 'var(--text-sub)' }}>
                Browser-only tools for PDFs, vector tracing, and batch image compression
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <nav
              aria-label="Studio tools"
              className="studio-subtle flex items-center gap-1 p-1"
            >
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-current={active ? 'page' : undefined}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm"
                    style={{
                      backgroundColor: active ? 'var(--accent)' : 'transparent',
                      color: active ? '#ffffff' : 'var(--text-sub)',
                    }}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold tracking-tight" style={{ color: 'var(--text-main)' }}>
              {TABS.find((t) => t.id === activeTab)?.label}
            </h2>
            <p className="text-sm" style={{ color: 'var(--text-sub)' }}>
              {TABS.find((t) => t.id === activeTab)?.description}
            </p>
          </div>
        </div>

        {/* Keep each tab mounted once visited? Using simple display toggle preserves loaded PDFs/images across tabs! */}
        <div hidden={activeTab !== 'pdf'}>
          <PdfWorkbench />
        </div>
        <div hidden={activeTab !== 'svg'}>
          <SvgVectorizer />
        </div>
        <div hidden={activeTab !== 'compress'}>
          <ImageCompressor />
        </div>
      </main>

      <footer
        className="border-t py-4 text-center text-xs"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-sub)' }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
          <span>All processing runs locally in your browser via pdf-lib, pdf.js, imagetracerjs, Canvas &amp; JSZip.</span>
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
