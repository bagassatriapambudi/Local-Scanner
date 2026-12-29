# LocalScanner

A fast, privacy-first **document scanner, perspective rectifier, and true-scale PDF generator** that runs entirely in your browser using **Pure TypeScript** and **Web Workers**. Auto-detect document corners, remove harsh phone shadows, enhance text and receipts, scan KTP/ID cards to true-scale A4, split book spreads, add verification watermarks, and export crisp PDFs or ZIPs — **zero uploads, zero OpenCV/WASM bloat, zero server storage**.

**Live Demo:** [localscanner.netlify.app](https://localscanner.netlify.app/) 

## Why LocalScanner?

Contracts, invoices, receipts, and ID cards (KTP, SIM, NPWP) are highly sensitive. Online scanning tools upload your photos to remote servers, while mobile apps often lock basic features behind watermarks or subscriptions. **LocalScanner** performs every step locally inside browser memory using native Web APIs (`createImageBitmap`, Canvas / `OffscreenCanvas`, Web Workers) and a built-in PDF 1.4 writer — with **0 MB of WASM** and **no external image or PDF processing libraries**.

It also serves as a real-world benchmark of how far **Pure TypeScript** computer vision can go before introducing heavier dependencies like OpenCV.js. Its core geometry and filter modules (`homography.ts` and `docFilters.ts`) have zero Svelte dependencies so they can be reused directly in companion tools like [Local OCR](https://localocrimagetotext.netlify.app/).

## Key Features

### 1. Flexible Photo Input & Multi-Page Workspace

- **Upload multiple photos** at once (`JPG`, `PNG`, `WebP`, `BMP`, `GIF`, `TIFF`, `AVIF`).
- **Drag & drop** directly onto the viewport with a full-window drop overlay.
- **Paste from clipboard** with `Ctrl+V`.
- **Native mobile camera** (`capture="environment"`) for full resolution, HDR, and sharp autofocus on phones.
- **Desktop webcam modal (`CameraModal`)** with camera switching and toggleable framing guides (`Off`, `A4`, `ID Card`).
- **Built-in procedural samples:** Test immediately with **Try Sample Skewed Invoice** or **Try Sample ID Card Pair (A4)** — zero external image assets required.
- **EXIF-upright dual-resolution pipeline:** Normalizes photo rotation via `createImageBitmap(..., { imageOrientation: 'from-image' })`, keeping a fast `1300 px` preview proxy for smooth live dragging and a sharper `2400 px` working master JPEG for Web Worker exports.
- **Page queue strip (`PageStrip`):** Reorder via drag & drop or arrow buttons, inspect auto-detect status dots and role badges (`ID Front`, `ID Back`, `Book ×2`), quick-rotate `90°`, remove, add, `Clear All`, and protect in-memory work with a leave-page (`beforeunload`) guard.

### 2. Pure TypeScript 3-Strategy Auto-Detection

Runs in a background Web Worker on a `320 px` area-averaged, box-blurred frame with max-channel RGB Sobel gradients:

- **Border-seeded desk flood-fill (`desk-flood`)** across three color tolerances (`22`, `36`, `52`).
- **Multi-threshold Otsu segmentation (`otsu-region`)** handling both bright paper on dark surfaces and dark cards on bright tables.
- **Closed RGB Sobel edges (`edge-close`)** with morphological dilation and outer flood-fill interior extraction.
- Extracts the largest connected component, builds a convex hull, simplifies it to a quadrilateral, and scores edge gradient alignment, solidity, border-hugging penalties, and interior angles (`38°–142°`). If confidence falls below `0.42`, it safely falls back to a `5%` margin frame (`fallback`).

### 3. Precision Perspective Cropper & Homography Warp

- **4-corner & edge dragging:** Generous touch targets (`48 px` diameter hit area) for mobile plus midpoint pills to slide an entire edge at once.
- **Magnifier loupe:** `2.6×` zoom crosshair automatically docked opposite your pointer horizontally so fingers never cover the corner.
- **Perspective-accurate 3×3 grid** aligned with the active homography matrix (plus a dashed center spine line in Book mode).
- **Safety & keyboard controls:** Anti-bowtie convexity validation, per-page **Undo / Redo** (`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`), arrow-key corner nudging (`Shift` for larger steps), `Re-Detect`, and `Full Frame`.
- **Aspect ratio lock:** `Auto`, `A4 (210 × 297)`, `F4 / Folio (215 × 330)`, `Letter (215.9 × 279.4)`, `ID Card / KTP (85.6 × 53.98)`, and `Square (1 : 1)`.
- **3×3 homography engine:** Solves projective transforms via Gaussian elimination with partial pivoting and warps using row-incremental inverse bilinear interpolation for sharp text without pixel holes.

### 4. Shadow Removal, 6 Scan Filters & Compare Mode

Estimates uneven lighting using a **90th-percentile background tile grid** smoothed with two separable blur passes — removing diagonal phone shadows and warm indoor lamp tints without bright halos around dark text.

- **Filter Presets:**
  - `Magic Color` — Shadow removal, percentile levels stretch, saturation boost, and unsharp mask (retains blue ink and red stamps).
  - `Clean Color` — Gentle illumination leveling while preserving original tones.
  - `Grayscale` — Evenly lit shades ideal for forms and photocopying.
  - `Crisp B&W` — O(1)-per-pixel **Bradley–Roth adaptive thresholding** via integral image.
  - `Receipt` — Stronger local contrast rescue tuned for faded thermal receipts.
  - `Original` — Perspective rectification only with raw colors intact.
- **Fine Controls:** `Shadow Removal` (`0–100%`), `B&W Cleanliness` (`0–100%` for B&W/Receipt), `Brightness` (`-60` to `+60`), `Contrast` (`-60` to `+80`), and `Sharpness` (`0–100%`).
- **Workspace Helpers:** **Hold to Compare Original**, **Toggle Original**, and one-click **Apply Filter to All** pages.

### 5. ID Card / KTP Mode, Book Split & Verification Watermark

- **ID Card / KTP Mode (`ID Front`, `ID Back`):** Automatically locks the crop aspect ratio to ISO ID-1 (`85.6 × 53.98 mm`). On PDF export, choose **Paired on 1 A4** (centered front & back with dashed cut guides and labels, auto-rotating portrait crops horizontally) or **Separate A4 Pages**.
- **Book Spread Split (`Book Spread`):** Splits landscape spreads left/right (or portrait spreads top/bottom) with an adjustable **Spine Gutter Overlap** (`0–12%`). Each half is filtered independently after splitting so spine shadows normalize evenly.
- **Verification Watermark:** Live WYSIWYG canvas preview burned directly into PDF, ZIP, and single-page downloads. Includes quick presets (`EN: Verification Only`, `ID: Hanya Untuk Verifikasi`, `Copy / Do Not Distribute`), custom text, opacity (`6–55%`), angle (`-60°` to `+60°`), scale (`1–10`), color picker, and tiled diagonal repeat.

### 6. True-Scale PDF 1.4 & ZIP Export

- **Export Formats:**
  - **PDF Document (`.pdf`)** — Custom Pure TypeScript **PDF 1.4 writer** embedding raw `/DCTDecode` JPEG streams with exact byte `xref` offsets and millimeter-accurate `/MediaBox` dimensions.
  - **ZIP (`.zip`)** — Batch `.JPG` or lossless `.PNG` archive packaged via [`fflate`](https://www.npmjs.com/package/fflate) at store level (`level: 0`).
  - **Single Page** — Instant `Save JPG` or `Save PNG` rendered at up to `2400 px` long edge in the Web Worker.
- **Paper & Layout Options:** `A4 (210 × 297 mm)`, `F4 / Folio (215 × 330 mm)`, `Letter (215.9 × 279.4 mm)`, or `Fit to Image (200 DPI)`; `Auto` / `Portrait` / `Landscape`; adjustable margins (`0–20 mm`); and optional page numbers (`1 / N`).
- **Compression & Size Cap:** JPEG quality slider (`45–96%`) with live estimated output size, plus an optional **Max PDF Size Limit** (`200 KB`, `500 KB`, `1 MB`, `2 MB`, or custom `≥ 30 KB`) that iteratively optimizes quality and resolution in the worker to meet portal upload limits.

> **Printing Tip:** When printing paired ID cards/KTP or physical-scale PDFs, select **Actual Size / 100%** (disable _"Fit to Page"_) so printed dimensions match exact millimeter measurements.

## Tech Stack

- **[SvelteKit](https://svelte.dev) & Svelte 5** — Fine-grained reactivity (`runes`, `SvelteMap`, `SvelteSet`) for live corner dragging, previews, and multi-page state.
- **TypeScript (`strict: true`)** — Type-safe geometry math, image filters, PDF writer, and worker messaging protocols.
- **[Tailwind CSS v4](https://tailwindcss.com)** — Clean, responsive workspace styled for desktop and mobile touch targets.
- **Pure TS + Canvas / `OffscreenCanvas` + Web Workers** — Zero-WASM client-side image processing and PDF 1.4 generation.
- **[`fflate`](https://www.npmjs.com/package/fflate)** — Lightweight client-side ZIP packaging.
- **`@sveltejs/adapter-static`** — Static SPA/prerendered build configured directly in `vite.config.ts`.

_(Note: Background worker exports require `OffscreenCanvas`, supported in modern Chromium, Firefox, and Safari browsers.)_

## Project Structure

```text
LocalScanner/
├── src/
│   ├── lib/
│   │   ├── components/
│   │   │   ├── CameraModal.svelte      # Desktop webcam capture modal & framing guides
│   │   │   ├── ExportModal.svelte      # PDF/ZIP export, paper presets, max-KB & watermark UI
│   │   │   ├── PageStrip.svelte        # Drag-and-drop multi-page queue, reorder & role badges
│   │   │   └── QuadCropper.svelte      # 4-corner/edge drag overlay, 3×3 grid & magnifier loupe
│   │   ├── types/
│   │   │   └── scanner.ts              # Shared types, paper/ID-1 constants, presets & worker protocol
│   │   ├── utils/
│   │   │   ├── autoDetect.ts           # Pure TS 3-strategy automatic corner detector
│   │   │   ├── docFilters.ts           # Shadow removal, 6 filters, Bradley–Roth B&W & watermark
│   │   │   ├── exifImage.ts            # EXIF-upright dual-resolution loader (1300 px / 2400 px)
│   │   │   ├── homography.ts           # 3×3 Gauss solver, inverse bilinear warp, rotate & book split
│   │   │   ├── pdfWriter.ts            # Native PDF 1.4 exact-millimeter writer
│   │   │   └── sampleDocs.ts           # Procedural skewed invoice & dummy ID card pair generators
│   │   ├── workers/
│   │   │   └── scanner.worker.ts       # Background Web Worker (detect, warp/filter, PDF & ZIP)
│   │   └── index.ts
│   └── routes/
│       ├── about/
│       │   └── +page.svelte            # About & pipeline overview page
│       ├── +layout.svelte              # Navigation bar & layout shell
│       ├── +layout.ts                  # ssr = false, prerender = true
│       ├── +page.svelte                # Main LocalScanner workspace
│       └── layout.css                  # Tailwind CSS v4 entry
├── static/
├── tsconfig.json
└── vite.config.ts                      # SvelteKit adapter-static, runes mode & ES worker config
```

## Getting Started

### Prerequisites

- Node.js and `npm`

### Local Development

```bash
# 1. Clone the repository
git clone [https://github.com/bagassatriapambudi/Local-Scanner.git](https://github.com/bagassatriapambudi/Local-Scanner.git)
cd LocalScanner

# 2. Install dependencies
npm install

# 3. Start the development server
npm run dev
```

### Type Check, Lint & Production Build

```bash
npx svelte-kit sync && npx svelte-check && npx eslint . && npm run build
```

Preview the production build locally:

```bash
npm run preview
```

## License

This project is open source under the **MIT License**. See the `LICENSE` file for details.
