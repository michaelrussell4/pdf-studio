declare module 'imagetracerjs' {
  export interface TraceOptions {
    corsenabled?: boolean;
    ltres?: number;
    qtres?: number;
    pathomit?: number;
    rightangleenhance?: boolean;
    colorsampling?: number;
    numberofcolors?: number;
    mincolorratio?: number;
    colorquantcycles?: number;
    layering?: number;
    strokewidth?: number;
    linefilter?: boolean;
    scale?: number;
    roundcoords?: number;
    viewbox?: boolean;
    desc?: boolean;
    lcpr?: number;
    qcpr?: number;
    blurradius?: number;
    blurdelta?: number;
    pal?: Array<{ r: number; g: number; b: number; a: number }>;
  }

  interface ImageTracerStatic {
    imagedataToSVG(imageData: ImageData, options?: TraceOptions | string): string;
    optionpresets: Record<string, TraceOptions>;
  }

  const ImageTracer: ImageTracerStatic;
  export default ImageTracer;
}

declare module 'pdfjs-dist/build/pdf.worker.min.mjs' {
  const worker: Record<string, unknown>;
  export default worker;
  export const WorkerMessageHandler: unknown;
}
