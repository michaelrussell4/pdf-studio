# PDF Studio

A zero-upload, privacy-first browser PDF suite designed with Swiss Precision Print & Archival clarity. Every operation runs entirely inside your browser using `pdf-lib`, `pdfjs-dist`, HTML5 Canvas, `jszip`, and lazy-loaded `tesseract.js` WebAssembly.

**Live site:** [michaelrussell4.github.io/pdf-studio](https://michaelrussell4.github.io/pdf-studio/)

## Features

### 01 · Organize & Split
- Combine multiple PDFs **and** images (PNG, JPG, WebP) into one PDF
- Drag-and-drop thumbnail grid plus accessible **Move Left / Move Right** controls
- Per-page rotate (90° CCW/CW), duplicate, delete, and high-res modal preview
- Bulk selection tools (All, None, Invert, Rotate Selected, Delete Selected, Export Selected, Reverse Order)
- Extract custom page ranges (e.g. `1-3, 5, 8-10`), split 1/page ZIP, or split every `N` pages into a ZIP
- Optional AcroForm flattening on export

### 02 · Sign & Fill
- Draw signatures on a smooth quadratic Bezier canvas pad (Obsidian Black, Archival Navy, Signal Crimson)
- Type signatures rendered to crisp PNG (Editorial Italic, Formal Script, Swiss Mono)
- Quick stamps for **Initials**, **Today's Date** (`M/D/YYYY`, `YYYY-MM-DD`, Long), **Text Fields**, and **Checkmarks (`✓`)**
- Click-to-place or drop directly onto any page, drag to reposition, corner-handle or slider resize, delete selected overlay
- Exports flattened signed PDF with accurate DOM → PDF coordinate mapping (including origin flip and page `/Rotate` angles `0°/90°/180°/270°`)

### 03 · True Rasterized Redaction
- Click and drag opaque black boxes across sensitive text, SSNs, account numbers, or images
- **Irreversible bitmap redaction:** redacted pages are rendered at `2×`, `2.5×`, or `3×` DPI onto HTML5 Canvas, black pixels are burned directly into the raster image, and brand-new image-backed PDF pages are built via `pdf-lib`
- Optional toggle to rasterize **ALL** pages (including unredacted) and strip metadata on export
- Clear audit counter showing boxes placed and pages rasterized

### 04 · Watermark & Metadata Scrubber
- **Watermark:** Custom text + presets (`CONFIDENTIAL`, `DRAFT`, `FOR MORTGAGE UNDERWRITING ONLY`, `DO NOT DISTRIBUTE`, `COPY`), styles (`Diagonal`, `Tiled Grid`, `Header/Footer`), opacity, rotation, font size, color, and page scope (`All`, `First Only`, custom range) with live preview
- **Metadata Inspector & Scrubber:** Reads and displays all PDF Info dictionary fields (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`, `CreationDate`, `ModDate`) and detects XMP catalog `/Metadata` streams
- Edit fields inline or use **1-Click Scrub All Metadata & Save** (clears Info fields and deletes `/Metadata` stream)

### 05 · Local WASM OCR
- Lazy-loads `tesseract.js` WebAssembly **only** when you click **Run OCR** — keeping initial page load fast and lean
- Supports scanned PDFs and image files across English, Spanish, French, German, Italian, and Portuguese
- Live per-page progress indicator with native `<progress>` bar and clean **Cancel** control
- Editable extracted text pane with **Copy Text**, **Download `.txt`**, **Download `.md`**, and **Download Searchable PDF** (overlays invisible positioned OCR words from Tesseract bounding boxes onto page images so exported PDFs are genuinely selectable and searchable)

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

- **Zero backend / zero tracking:** PDF parsing, rendering, signing, redaction, watermarking, metadata scrubbing, and OCR happen locally in browser memory.
- **Theme support:** Follows OS light/dark preference automatically with a manual override synced via `localStorage` and `<meta name="color-scheme">`.
- **Deployment:** Static Vite build published to GitHub Pages via `.github/workflows/deploy.yml`.
