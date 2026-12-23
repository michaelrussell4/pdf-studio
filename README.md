# PDF & Image Studio

A fast, zero-server, privacy-first browser utility for organizing PDFs and processing images entirely on your device. No files are ever uploaded to a backend.

**Live site:** [michaelrussell4.github.io/pdf-studio](https://michaelrussell4.github.io/pdf-studio/)

## Features

### PDF Workbench
- Upload multiple PDFs **and** PNG/JPG images to combine into a single PDF
- Visual thumbnail grid rendered locally with `pdfjs-dist` (in-thread worker, zero external CDN requests)
- Drag-and-drop reordering plus accessible **Move Left / Move Right** keyboard buttons
- Per-page rotate (90° CCW/CW), duplicate, delete, and high-res modal preview
- Bulk selection tools (Select All, Clear, Invert, Rotate Selected, Delete Selected, Export Selected, Reverse Order)
- Split & slice: extract custom page ranges (e.g. `1-3, 5, 8-10`), split into individual 1-page PDFs (`.zip`), or split every `N` pages (`.zip`)
- Optional AcroForm flattening on export via `pdf-lib`

### Transparent Background Maker
- Auto-detects the border background color and removes it instantaneously with live preview
- **Flood Fill** (preserves matching interior details) and **Global** (color-key everywhere) modes
- Interactive **Erase Pocket** click tool to punch out enclosed regions (e.g. inside letters like `O`, `A`, `e`) plus **Pick Color** eyedropper
- Adjustable **Tolerance**, **Edge Softness** feathering, **Defringe** halo removal, and **Auto-Trim** with custom padding
- Backdrop switcher (Checkerboard, Dark, Light, Indigo), draggable **Split Compare** slider, and **Hold Original** peek
- Full-resolution **PNG / WebP** download, **Copy PNG**, batch **ZIP** export, and one-click handoff to **To SVG** or **Compress**

### Raster to SVG Vectorizer
- Drop or paste (`Ctrl+V`) one or multiple PNG, JPG, or WebP images
- Live side-by-side **Original vs. Vectorized SVG** comparison with checkerboard transparency toggle
- Presets (`Posterized`, `Detailed`, `Curvy`, `Sharp`, `Grayscale`, `Silhouette`) plus fine controls for color count, path simplification, smoothness, and trace resolution
- Copy sanitized SVG markup, download individual `.svg`, send directly to **Transparent BG**, or batch-trace & download all as `.zip`

### Batch Image Compressor
- Upload, drop, or paste (`Ctrl+V`) multiple PNG, JPG, WebP, or BMP images
- Live auto-compression with debounced preview updates
- Convert to **WebP**, **JPEG** (customizable background color for transparency), or lossless **PNG**
- Resize with max width/height presets (`Original`, `1920×1080`, `1280×720`, `800×800`) without upscaling
- Quality slider, total savings summary, click-to-inspect preview modal, one-click handoff to **Transparent BG**, individual download, and **Download All (.zip)**

### Fast Local UX
- Each tool is lazy-loaded on demand and stays mounted once visited so loaded files persist across tab switches
- Press `Ctrl+V` (or `Cmd+V`) on any tab to paste images or screenshots directly from your clipboard
- Keyboard-accessible tablist (`ArrowLeft` / `ArrowRight` / `Home` / `End`)

## Local Development

```bash
npm install
npm run dev
```

### Verification

```bash
npm test
npm run build
```

## Architecture & Privacy

- **Zero backend / zero tracking:** All PDF parsing, rendering, merging, image resizing, compression, SVG tracing, and ZIP packaging run inside the browser using `pdf-lib`, `pdfjs-dist`, `imagetracerjs`, HTML5 Canvas, `DOMPurify`, and `jszip`.
- **Theme support:** Follows OS light/dark preference automatically with a manual override persisted in `localStorage`.
- **Deployment:** Static build published to GitHub Pages via `.github/workflows/deploy.yml`.
