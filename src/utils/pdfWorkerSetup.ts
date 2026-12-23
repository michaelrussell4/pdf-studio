import * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs';

// Inline the worker onto globalThis so pdf.js runs in-thread without
// external worker URL or CORS issues under GitHub Pages subpaths or file://.
(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

export { pdfjsLib };
