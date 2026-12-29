<script lang="ts">
	import { resolve } from '$app/paths';
	import avatar from '#lib/assets/125743117.webp';

	interface DependencyCredit {
		name: string;
		role: string;
		description: string;
		license: string;
		url: string;
	}

	const developer = {
		description:
			'Most of the code in the project you see here was written by AI, my role was limited to auditing the generated code, spotting mistakes, fixing errors, debugging and ensuring that the code functions as intended according to the initial requirements.',
		ctaText: 'See me more here ↓',
		avatarUrl: avatar,
		websiteUrl: 'https://bagassatriapambudi.github.io/'
	};

	const dependencies: DependencyCredit[] = [
		{
			name: 'fflate',
			role: 'Client-Side ZIP Writer',
			description:
				'Lightweight compression and archiving library used to bundle multi-page scanned outputs into downloadable ZIP archives at store level directly in the browser.',
			license: 'MIT',
			url: 'https://www.npmjs.com/package/fflate'
		},
		{
			name: 'Web Workers & Canvas 2D API',
			role: 'Browser Processing Runtime',
			description:
				'Runs EXIF-normalized image loading, homography warping, shadow removal, adaptive thresholding, watermarking, and PDF 1.4 byte assembly off the main thread with zero WASM downloads.',
			license: 'Web Standard',
			url: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API'
		},
		{
			name: 'SvelteKit & Svelte 5',
			role: 'Application Framework',
			description:
				'Provides fine-grained reactivity and minimal runtime overhead so the workspace stays responsive during interactive corner dragging, live filter tuning, and multi-page exports.',
			license: 'MIT',
			url: 'https://svelte.dev'
		},
		{
			name: 'Tailwind CSS',
			role: 'UI Styling',
			description:
				'Utility-first CSS framework powering the clean, responsive interface and layout components.',
			license: 'MIT',
			url: 'https://tailwindcss.com'
		}
	];
</script>

<svelte:head>
	<title>About — LocalScanner</title>
</svelte:head>

<div class="mx-auto max-w-4xl px-4 py-10">
	<header class="mb-8">
		<h1 class="text-3xl font-bold tracking-tight text-slate-900">
			About LocalScanner (Document Scanner)
		</h1>
		<p class="mt-2 text-base text-slate-600">
			A fast, privacy-first document scanner built to run entirely inside your web browser.
		</p>
	</header>

	<section class="mb-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
		<h2 class="text-lg font-semibold text-slate-900">How It Works &amp; Key Features</h2>
		<p class="mt-2 text-sm leading-relaxed text-slate-600">
			<strong>LocalScanner</strong> processes everything locally on your device using
			<strong>Pure TypeScript</strong> (0 MB WASM assets) and background
			<strong>Web Workers</strong>. It was built to benchmark how far native TypeScript can match
			mobile scanning apps before considering heavier dependencies like OpenCV.js — your photos,
			receipts, books, and ID cards never leave your device.
		</p>

		<div class="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
			<div class="rounded-xl border border-slate-100 bg-slate-50/80 p-4">
				<h3 class="text-sm font-semibold text-slate-900">100% Private &amp; Dual-Res Loader</h3>
				<p class="mt-1 text-xs leading-relaxed text-slate-600">
					<code>exifImage.ts</code> decodes images upright using EXIF orientation, keeping a fast
					1300 px preview proxy for smooth corner dragging and a sharp 2400 px working master for
					exports — strictly in browser memory.
				</p>
			</div>

			<div class="rounded-xl border border-slate-100 bg-slate-50/80 p-4">
				<h3 class="text-sm font-semibold text-slate-900">3-Strategy Corner Detection</h3>
				<p class="mt-1 text-xs leading-relaxed text-slate-600">
					<code>autoDetect.ts</code> combines border-seeded desk flood-fill, multi-threshold Otsu
					segmentation, and closed RGB Sobel edges. Every candidate quad is scored against edge
					gradients, convexity, and interior angles.
				</p>
			</div>

			<div class="rounded-xl border border-slate-100 bg-slate-50/80 p-4">
				<h3 class="text-sm font-semibold text-slate-900">Homography, Shadows &amp; Filters</h3>
				<p class="mt-1 text-xs leading-relaxed text-slate-600">
					<code>homography.ts</code> solves a 3×3 projective warp with bilinear interpolation, while
					<code>docFilters.ts</code> removes uneven lighting via a 90th-percentile tile grid,
					unsharp masking, Bradley–Roth adaptive B/W, and verification watermarks.
				</p>
			</div>

			<div class="rounded-xl border border-slate-100 bg-slate-50/80 p-4">
				<h3 class="text-sm font-semibold text-slate-900">Exact-Scale PDF 1.4 &amp; Book Split</h3>
				<p class="mt-1 text-xs leading-relaxed text-slate-600">
					<code>pdfWriter.ts</code> embeds raw JPEG streams with exact millimeter dimensions for A4,
					F4/Folio (215 × 330 mm), Letter, and paired ISO ID-1 KTP cards (85.6 × 53.98 mm), plus
					center book splitting and max-KB compression.
				</p>
			</div>
		</div>
	</section>

	<section class="mb-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
		<h2 class="text-lg font-semibold text-slate-900">Open-Source Credits &amp; Dependencies</h2>
		<p class="mt-1 text-sm text-slate-600">
			This project is made possible by open web standards and the following libraries created by the
			developer community:
		</p>

		<div class="mt-5 divide-y divide-slate-100">
			{#each dependencies as dep (dep.name)}
				<div class="py-4 first:pt-0 last:pb-0">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex items-center gap-2">
							<a
								href={dep.url}
								target="_blank"
								rel="noopener noreferrer"
								class="font-semibold text-indigo-600 hover:text-indigo-700 hover:underline"
							>
								{dep.name}
							</a>
							<span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
								{dep.role}
							</span>
						</div>
						<span class="text-xs text-slate-400">License: {dep.license}</span>
					</div>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-600">
						{dep.description}
					</p>
				</div>
			{/each}
		</div>

		<p class="mt-5 rounded-xl bg-indigo-50/70 p-3 text-xs leading-relaxed text-indigo-900">
			Need to extract editable text from your cleaned scans? Try the companion app
			<a
				href="https://localocrimagetotext.netlify.app/"
				target="_blank"
				rel="noopener noreferrer"
				class="font-medium underline hover:text-indigo-700"
			>
				Local OCR — Image to Text
			</a>
			for 100% client-side Indonesian + English OCR. Source code is maintained under the MIT License
			on
			<a
				href="https://github.com/bgst-p"
				target="_blank"
				rel="noopener noreferrer"
				class="font-medium underline hover:text-indigo-700"
			>
				GitHub
			</a>.
		</p>
	</section>

	<section class="mb-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
		<h2 class="text-lg font-semibold text-slate-900">About Me</h2>

		<div class="mt-4 flex flex-col items-center gap-6 sm:flex-row sm:items-start">
			<div
				class="h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 shadow-xs"
			>
				<img src={developer.avatarUrl} alt="developer" class="h-full w-full object-cover" />
			</div>

			<div class="flex-1 text-center sm:text-left">
				<p class="text-sm leading-relaxed text-slate-600">
					{developer.description}
				</p>

				<p class="mt-3 text-xs font-medium text-slate-500">
					{developer.ctaText}
				</p>

				<div class="mt-2.5 flex flex-wrap justify-center gap-2.5 sm:justify-start">
					<a
						href={developer.websiteUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-slate-800"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-4 w-4"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="10" />
							<path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
							<path d="M2 12h20" />
						</svg>
						<span>Visit My Links</span>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-3.5 w-3.5 opacity-75"
							aria-hidden="true"
						>
							<path d="M15 3h6v6" />
							<path d="M10 14 21 3" />
							<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
						</svg>
					</a>
				</div>
			</div>
		</div>
	</section>

	<div>
		<a
			href={resolve('/')}
			class="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
		>
			<span>← Back to Scanner</span>
		</a>
	</div>
</div>
