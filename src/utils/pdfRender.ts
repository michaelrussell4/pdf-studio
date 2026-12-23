import { pdfjsLib } from './pdfWorkerSetup.ts';

export interface RenderedPage {
  pageNumber: number; // 1-based
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  /** Visual page width in PDF points (at scale = 1, with page rotation applied) */
  widthPt: number;
  /** Visual page height in PDF points (at scale = 1, with page rotation applied) */
  heightPt: number;
  /** PDF intrinsic `/Rotate` angle (0, 90, 180, 270) */
  rotation: number;
}

export async function getPdfPageCount(bytes: ArrayBuffer): Promise<number> {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0) });
  try {
    const doc = await task.promise;
    return doc.numPages;
  } finally {
    await task.destroy();
  }
}

export async function renderPdfPageToCanvas(
  bytes: ArrayBuffer,
  pageNumber: number,
  scale = 1.5,
  background = '#ffffff',
): Promise<{
  canvas: HTMLCanvasElement;
  widthPt: number;
  heightPt: number;
  rotation: number;
}> {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0) });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d')!;
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return {
      canvas,
      widthPt: baseViewport.width,
      heightPt: baseViewport.height,
      rotation: page.rotate ?? 0,
    };
  } finally {
    await task.destroy();
  }
}

export async function renderPdfPageToDataUrl(
  bytes: ArrayBuffer,
  pageNumber: number,
  scale = 1.4,
  mimeType: 'image/png' | 'image/jpeg' = 'image/png',
  quality = 0.92,
): Promise<RenderedPage> {
  const { canvas, widthPt, heightPt, rotation } = await renderPdfPageToCanvas(
    bytes,
    pageNumber,
    scale,
  );
  return {
    pageNumber,
    dataUrl: canvas.toDataURL(mimeType, quality),
    widthPx: canvas.width,
    heightPx: canvas.height,
    widthPt,
    heightPt,
    rotation,
  };
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/png' | 'image/jpeg' = 'image/png',
  quality = 0.92,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Canvas encoding failed'))),
      mimeType,
      quality,
    );
  });
}
