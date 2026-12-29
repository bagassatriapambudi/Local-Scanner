<svelte:head>
	<title>About — LocalScanner</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
	<section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
		<h1 class="text-2xl font-bold tracking-tight text-slate-900">About LocalScanner</h1>
		<p class="mt-3 text-sm leading-relaxed text-slate-600">
			<strong>LocalScanner</strong> is a privacy-first document scanner that runs entirely inside your
			browser. Every step — EXIF orientation normalization, automatic corner detection, perspective rectification,
			shadow removal, adaptive thresholding, watermarking, and PDF/ZIP packaging — executes locally in
			TypeScript and Web Workers without uploading your documents to any server.
		</p>
		<p class="mt-3 text-sm leading-relaxed text-slate-600">
			It was built specifically to benchmark how far <strong>Pure TypeScript</strong> (0 MB WASM assets)
			can match native mobile scanning apps before considering heavier dependencies like OpenCV.js.
		</p>
	</section>

	<section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
		<h2 class="text-lg font-bold text-slate-900">Pure TypeScript Pipeline</h2>
		<div class="mt-4 space-y-3 text-sm text-slate-600">
			<div>
				<h3 class="font-semibold text-slate-900">
					1. Dual-Resolution Image Loader (`exifImage.ts`)
				</h3>
				<p class="mt-0.5 text-xs leading-relaxed">
					Decodes images upright using EXIF orientation, maintaining a fast 1300 px preview proxy
					for interactive corner dragging and a sharper 2400 px working master for exports.
				</p>
			</div>
			<div>
				<h3 class="font-semibold text-slate-900">
					2. 3-Strategy Corner Detector (`autoDetect.ts`)
				</h3>
				<p class="mt-0.5 text-xs leading-relaxed">
					Runs border-seeded desk flood-fill, multi-threshold Otsu bright/dark segmentation, and
					closed RGB Sobel edges. Every candidate quad is scored against actual edge gradients,
					convexity, and interior angles.
				</p>
			</div>
			<div>
				<h3 class="font-semibold text-slate-900">3. Homography & Warp Engine (`homography.ts`)</h3>
				<p class="mt-0.5 text-xs leading-relaxed">
					Solves the 3×3 projective matrix via Gaussian elimination with partial pivoting and uses
					row-incremental inverse bilinear interpolation for crisp text with no pixel holes.
				</p>
			</div>
			<div>
				<h3 class="font-semibold text-slate-900">
					4. Document Filters & Watermark (`docFilters.ts`)
				</h3>
				<p class="mt-0.5 text-xs leading-relaxed">
					Estimates uneven paper lighting using a 90th-percentile tile grid plus two-pass separable
					smoothing so dark text never produces bright halos, followed by levels stretch, unsharp
					masking, or O(1)-per-pixel Bradley–Roth adaptive thresholding.
				</p>
			</div>
			<div>
				<h3 class="font-semibold text-slate-900">5. Exact-Scale PDF 1.4 Writer (`pdfWriter.ts`)</h3>
				<p class="mt-0.5 text-xs leading-relaxed">
					Writes compliant PDF 1.4 streams embedding raw JPEG bytes directly with exact millimeter
					dimensions for A4, F4/Folio (215 × 330 mm), Letter, and ISO ID-1 paired ID cards (85.6 ×
					53.98 mm). ZIP archives use <code>fflate</code> at store level.
				</p>
			</div>
		</div>
	</section>

	<section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
		<h2 class="text-lg font-bold text-slate-900">Companion Tools & Source</h2>
		<p class="mt-2 text-sm leading-relaxed text-slate-600">
			Need to extract editable text from your cleaned scans? Try the companion app
			<a
				href="https://localocrimagetotext.netlify.app/"
				target="_blank"
				rel="noopener noreferrer"
				class="font-semibold text-indigo-600 underline hover:text-indigo-500"
			>
				Local OCR — Image to Text
			</a>
			for client-side Indonesian + English OCR.
		</p>
		<p class="mt-3 text-xs text-slate-500">
			Built by
			<a
				href="https://github.com/bgst-p"
				target="_blank"
				rel="noopener noreferrer"
				class="font-semibold text-slate-700 underline hover:text-slate-900"
			>
				bgst-p
			</a>
			• Licensed under the MIT License.
		</p>
	</section>
</div>
