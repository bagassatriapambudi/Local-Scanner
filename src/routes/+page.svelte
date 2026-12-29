<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import CameraModal from '#lib/components/CameraModal.svelte';
	import ExportModal from '#lib/components/ExportModal.svelte';
	import PageStrip from '#lib/components/PageStrip.svelte';
	import QuadCropper from '#lib/components/QuadCropper.svelte';
	import {
		DEFAULT_EXPORT_SETTINGS,
		DEFAULT_FILTERS,
		DEFAULT_QUAD,
		FILTER_PRESETS,
		type AspectLock,
		type ExportJobPage,
		type ExportSettings,
		type ExportResultInfo,
		type FilterMode,
		type OutputRotation,
		type Quad,
		type ScanPage,
		type ScanRole,
		type WorkerRequest,
		type WorkerResponse
	} from '#lib/types/scanner.ts';
	import { drawWatermarkOnCanvas } from '#lib/utils/docFilters.ts';
	import {
		formatBytes,
		imageDataToBlob,
		loadScanImageFile,
		readPreviewImageData,
		sanitizeBaseFilename
	} from '#lib/utils/exifImage.ts';
	import { cloneQuad, estimateOutputDimensions } from '#lib/utils/homography.ts';
	import { createSampleDocumentFile, createSampleIdCardFiles } from '#lib/utils/sampleDocs.ts';

	const PREVIEW_OUTPUT_MAX = 1200;
	const EXPORT_OUTPUT_MAX = 2400;
	const FILTER_ORDER: FilterMode[] = ['magic', 'color', 'grayscale', 'bw', 'receipt', 'original'];
	const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif|tiff?|avif)$/i;

	let pages = $state<ScanPage[]>([]);
	let activeId = $state<string | null>(null);
	let viewMode = $state<'crop' | 'enhanced'>('crop');
	let compareOriginal = $state(false);
	let cameraOpen = $state(false);
	let exportOpen = $state(false);
	let dragOverWindow = $state(false);
	let loadingFiles = $state(false);
	let loadingSample = $state(false);
	let singleDownloading = $state(false);

	let processingIds = $state<Record<string, boolean>>({});
	let exportSettings = $state<ExportSettings>({
		...DEFAULT_EXPORT_SETTINGS,
		watermark: { ...DEFAULT_EXPORT_SETTINGS.watermark }
	});
	let exporting = $state(false);
	let exportProgress = $state<{ current: number; total: number; message: string } | null>(null);
	let lastExportResult = $state<ExportResultInfo | null>(null);

	let toast = $state<{ message: string; kind: 'info' | 'success' | 'warning' | 'error' } | null>(
		null
	);
	let toastTimer: ReturnType<typeof setTimeout> | null = null;

	let fileInputEl = $state<HTMLInputElement | null>(null);
	let mobileCamInputEl = $state<HTMLInputElement | null>(null);
	let previewCanvasEl = $state<HTMLCanvasElement | null>(null);
	let activeOutputImg = $state<HTMLImageElement | null>(null);

	// Non-reactive worker bookkeeping
	let worker: Worker | null = null;
	let jobCounter = 0;
	let dragDepth = 0;
	const detectJobs = new SvelteMap<string, string>();
	const processJobs = new SvelteMap<
		string,
		{ pageId: string; seq: number; purpose: 'preview' | 'download-jpg' | 'download-png' }
	>();
	const latestProcessSeq = new SvelteMap<string, number>();
	const manuallyAdjustedIds = new SvelteSet<string>();
	const debounceTimers = new SvelteMap<string, ReturnType<typeof setTimeout>>();
	const dragStartQuads = new SvelteMap<string, Quad>();

	let activeExportJobId: string | null = null;

	let activePage = $derived(pages.find((p) => p.id === activeId) ?? pages[0] ?? null);
	let idFrontCount = $derived(pages.filter((p) => p.role === 'id-front').length);
	let idBackCount = $derived(pages.filter((p) => p.role === 'id-back').length);

	function showToast(
		message: string,
		kind: 'info' | 'success' | 'warning' | 'error' = 'info',
		durationMs = 3400
	) {
		if (toastTimer) clearTimeout(toastTimer);
		toast = { message, kind };
		toastTimer = setTimeout(() => {
			toast = null;
			toastTimer = null;
		}, durationMs);
	}

	function triggerDownloadBlob(blob: Blob, filename: string) {
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1800);
	}

	function setPageBusy(pageId: string, busy: boolean) {
		if (busy) {
			processingIds = { ...processingIds, [pageId]: true };
		} else {
			const next = { ...processingIds };
			delete next[pageId];
			processingIds = next;
		}
	}

	function makeJobId(prefix: string): string {
		jobCounter += 1;
		return `${prefix}-${jobCounter}`;
	}

	function ensureWorker(): Worker {
		if (worker) return worker;
		worker = new Worker(new URL('../lib/workers/scanner.worker.ts', import.meta.url), {
			type: 'module'
		});
		worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
			void handleWorkerMessage(event.data);
		};
		worker.onerror = (err) => {
			showToast(err.message || 'Background worker crashed.', 'error', 5000);
			exporting = false;
			exportProgress = null;
			singleDownloading = false;
		};
		return worker;
	}

	async function handleWorkerMessage(msg: WorkerResponse) {
		if (msg.type === 'detect-result') {
			const pageId = detectJobs.get(msg.id);
			detectJobs.delete(msg.id);
			if (!pageId) return;

			const idx = pages.findIndex((p) => p.id === pageId);
			if (idx < 0) return;

			const target = pages[idx];
			const userMoved = manuallyAdjustedIds.has(pageId);

			pages[idx] = {
				...target,
				detection: msg.result,
				quad: userMoved ? target.quad : cloneQuad(msg.result.quad),
				dirty: true
			};

			if (!userMoved && msg.result.detected) {
				showToast(
					`Auto-detected corners (${msg.result.strategy} • ${Math.round(msg.result.confidence * 100)}%)`,
					'success',
					2400
				);
			}
			scheduleProcessPage(pageId, 0);
			return;
		}

		if (msg.type === 'process-result') {
			const meta = processJobs.get(msg.id);
			processJobs.delete(msg.id);
			if (!meta) return;

			if (meta.purpose !== 'preview') {
				singleDownloading = false;
				try {
					const page = pages.find((p) => p.id === meta.pageId);
					const imgData = new ImageData(new Uint8ClampedArray(msg.pixels), msg.width, msg.height);
					const canvas = document.createElement('canvas');
					canvas.width = msg.width;
					canvas.height = msg.height;
					const ctx = canvas.getContext('2d');
					if (!ctx) throw new Error('Canvas context unavailable.');
					ctx.putImageData(imgData, 0, 0);
					if (exportSettings.watermark.enabled) {
						drawWatermarkOnCanvas(ctx, msg.width, msg.height, exportSettings.watermark);
					}
					const isPng = meta.purpose === 'download-png';
					const mime = isPng ? 'image/png' : 'image/jpeg';
					const ext = isPng ? 'png' : 'jpg';
					const blob = await new Promise<Blob>((resolve, reject) => {
						canvas.toBlob(
							(b) => (b ? resolve(b) : reject(new Error('Encoding failed.'))),
							mime,
							isPng ? undefined : exportSettings.jpegQuality
						);
					});
					const base = sanitizeBaseFilename(page?.name ?? 'LocalScanner-Page');
					triggerDownloadBlob(blob, `${base}-scanned.${ext}`);
					showToast(`Saved ${base}-scanned.${ext} (${formatBytes(blob.size)})`, 'success');
				} catch (err) {
					showToast(
						err instanceof Error ? err.message : 'Failed to save single page.',
						'error'
					);
				}
				return;
			}

			// Ignore stale preview responses superseded by newer slider/drag jobs
			if (meta.seq !== latestProcessSeq.get(meta.pageId)) return;

			try {
				const imgData = new ImageData(new Uint8ClampedArray(msg.pixels), msg.width, msg.height);
				const blob = await imageDataToBlob(imgData, 'image/jpeg', 0.82);

				const idx = pages.findIndex((p) => p.id === meta.pageId);
				if (idx < 0) return;

				const current = pages[idx];
				if (current.outputUrl) URL.revokeObjectURL(current.outputUrl);
				const nextUrl = URL.createObjectURL(blob);

				const fullEstDims = estimateOutputDimensions(
					current.quad,
					current.masterWidth,
					current.masterHeight,
					current.aspectLock,
					EXPORT_OUTPUT_MAX
				);
				const previewArea = Math.max(1, msg.width * msg.height);
				const fullArea = Math.max(previewArea, fullEstDims.width * fullEstDims.height);
				const estimatedBytes = Math.round(blob.size * Math.pow(fullArea / previewArea, 0.78));

				pages[idx] = {
					...current,
					outputUrl: nextUrl,
					outputWidth: msg.width,
					outputHeight: msg.height,
					estimatedBytes,
					dirty: false
				};
			} finally {
				if (meta.seq === latestProcessSeq.get(meta.pageId)) {
					setPageBusy(meta.pageId, false);
				}
			}
			return;
		}

		if (msg.type === 'export-progress') {
			if (msg.id === activeExportJobId) {
				exportProgress = { current: msg.current, total: msg.total, message: msg.message };
			}
			return;
		}

		if (msg.type === 'export-result') {
			if (msg.id !== activeExportJobId) return;
			activeExportJobId = null;
			exporting = false;
			exportProgress = null;

			const blob = new Blob([msg.buffer], { type: msg.mimeType });
			triggerDownloadBlob(blob, msg.filename);
			lastExportResult = {
				filename: msg.filename,
				bytes: blob.size,
				pageCount: msg.pageCount,
				usedQuality: msg.usedQuality,
				warning: msg.warning
			};
			showToast(
				msg.warning
					? msg.warning
					: `Exported ${msg.filename} (${formatBytes(blob.size)})`,
				msg.warning ? 'warning' : 'success',
				msg.warning ? 5500 : 3800
			);
			return;
		}

		if (msg.type === 'error') {
			if (msg.id === activeExportJobId) {
				activeExportJobId = null;
				exporting = false;
				exportProgress = null;
			}
			const procMeta = processJobs.get(msg.id);
			if (procMeta) {
				processJobs.delete(msg.id);
				if (procMeta.purpose === 'preview') setPageBusy(procMeta.pageId, false);
				else singleDownloading = false;
			}
			detectJobs.delete(msg.id);
			showToast(msg.error, 'error', 5000);
		}
	}

	async function dispatchProcessNow(pageId: string) {
		const page = pages.find((p) => p.id === pageId);
		if (!page) return;

		const seq = (latestProcessSeq.get(pageId) ?? 0) + 1;
		latestProcessSeq.set(pageId, seq);
		setPageBusy(pageId, true);

		try {
			const srcImg = await readPreviewImageData(page.previewUrl);
			if (seq !== latestProcessSeq.get(pageId)) return;

			const buf = srcImg.data.buffer.slice(
				srcImg.data.byteOffset,
				srcImg.data.byteOffset + srcImg.data.byteLength
			);

			const jobId = makeJobId('proc');
			processJobs.set(jobId, { pageId, seq, purpose: 'preview' });

			const payload: WorkerRequest = {
				type: 'process',
				id: jobId,
				width: srcImg.width,
				height: srcImg.height,
				pixels: buf,
				quad: cloneQuad(page.quad),
				aspectLock: page.aspectLock,
				rotation: page.rotation,
				filters: { ...page.filters },
				maxOutputSide: PREVIEW_OUTPUT_MAX
			};
			ensureWorker().postMessage(payload, [buf]);
		} catch (err) {
			setPageBusy(pageId, false);
			showToast(
				err instanceof Error ? err.message : 'Preview processing failed.',
				'error'
			);
		}
	}

	function scheduleProcessPage(pageId: string, delayMs = 80) {
		const existing = debounceTimers.get(pageId);
		if (existing) clearTimeout(existing);
		if (delayMs <= 0) {
			debounceTimers.delete(pageId);
			void dispatchProcessNow(pageId);
			return;
		}
		const timer = setTimeout(() => {
			debounceTimers.delete(pageId);
			void dispatchProcessNow(pageId);
		}, delayMs);
		debounceTimers.set(pageId, timer);
	}

	async function dispatchAutoDetect(pageId: string, imageData?: ImageData) {
		const page = pages.find((p) => p.id === pageId);
		if (!page) return;

		try {
			const src = imageData ?? (await readPreviewImageData(page.previewUrl));
			const buf = src.data.buffer.slice(
				src.data.byteOffset,
				src.data.byteOffset + src.data.byteLength
			);

			const jobId = makeJobId('det');
			detectJobs.set(jobId, pageId);
			const payload: WorkerRequest = {
				type: 'detect',
				id: jobId,
				width: src.width,
				height: src.height,
				pixels: buf
			};
			ensureWorker().postMessage(payload, [buf]);
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Auto-detect failed.', 'error');
		}
	}

	function isSupportedImageFile(file: File): boolean {
		return file.type.startsWith('image/') || IMAGE_EXT_RE.test(file.name);
	}

	async function addFiles(
		files: File[],
		options?: { role?: ScanRole; aspectLock?: AspectLock; switchToEnhanced?: boolean }
	) {
		const valid = files.filter(isSupportedImageFile);
		const skipped = files.length - valid.length;
		if (valid.length === 0) {
			if (skipped > 0) showToast('No supported image files found.', 'warning');
			return;
		}

		loadingFiles = true;
		let addedCount = 0;

		try {
			for (let i = 0; i < valid.length; i++) {
				const file = valid[i];
				const loaded = await loadScanImageFile(file);
				const id =
					typeof crypto !== 'undefined' && 'randomUUID' in crypto
						? crypto.randomUUID()
						: `page-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

				const role: ScanRole = options?.role ?? 'document';
				const aspectLock: AspectLock =
					options?.aspectLock ?? (role === 'id-front' || role === 'id-back' ? 'id-card' : 'auto');

				const newPage: ScanPage = {
					id,
					name: file.name || `Scan ${pages.length + 1}`,
					role,
					previewUrl: loaded.previewUrl,
					previewWidth: loaded.previewWidth,
					previewHeight: loaded.previewHeight,
					masterBlob: loaded.masterBlob,
					masterWidth: loaded.masterWidth,
					masterHeight: loaded.masterHeight,
					outputUrl: null,
					outputWidth: loaded.previewWidth,
					outputHeight: loaded.previewHeight,
					quad: cloneQuad(DEFAULT_QUAD),
					quadHistory: [],
					quadFuture: [],
					aspectLock,
					rotation: 0,
					filters: { ...DEFAULT_FILTERS },
					detection: null,
					bookOverlap: 0.03,
					dirty: true,
					estimatedBytes: null
				};

				pages = [...pages, newPage];
				if (!activeId || addedCount === 0) {
					activeId = id;
				}
				addedCount++;

				void dispatchAutoDetect(id, loaded.previewImageData);
			}

			if (options?.switchToEnhanced) viewMode = 'enhanced';
			if (skipped > 0) {
				showToast(
					`Added ${addedCount} image${addedCount === 1 ? '' : 's'} (skipped ${skipped} unsupported file${skipped === 1 ? '' : 's'}).`,
					'warning'
				);
			} else if (addedCount > 1) {
				showToast(`Added ${addedCount} pages to queue.`, 'success', 2400);
			}
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Failed to load image.', 'error', 4800);
		} finally {
			loadingFiles = false;
		}
	}

	async function loadSampleInvoice() {
		loadingSample = true;
		try {
			const file = await createSampleDocumentFile();
			await addFiles([file]);
			viewMode = 'crop';
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Failed to generate sample.', 'error');
		} finally {
			loadingSample = false;
		}
	}

	async function loadSampleIdPair() {
		loadingSample = true;
		try {
			const [front, back] = await createSampleIdCardFiles();
			await addFiles([front], { role: 'id-front', aspectLock: 'id-card' });
			await addFiles([back], { role: 'id-back', aspectLock: 'id-card' });
			exportSettings = {
				...exportSettings,
				filename: 'Sample-ID-Card-A4',
				idCardLayout: 'paired-a4'
			};
			showToast('Loaded dummy front & back ID cards (try Export → Paired A4).', 'info', 4000);
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Failed to generate ID sample.', 'error');
		} finally {
			loadingSample = false;
		}
	}

	function handleFileInputChange(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		if (input.files && input.files.length > 0) {
			void addFiles(Array.from(input.files));
		}
		input.value = '';
	}

	function handlePaste(event: ClipboardEvent) {
		const target = event.target as HTMLElement | null;
		if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
		const items = event.clipboardData?.items;
		if (!items) return;
		const imageFiles: File[] = [];
		for (const item of Array.from(items)) {
			if (item.type.startsWith('image/')) {
				const f = item.getAsFile();
				if (f) {
					const named = new File([f], `clipboard-${Date.now().toString().slice(-6)}.png`, {
						type: f.type
					});
					imageFiles.push(named);
				}
			}
		}
		if (imageFiles.length > 0) {
			event.preventDefault();
			void addFiles(imageFiles);
			showToast('Pasted image from clipboard.', 'success', 2200);
		}
	}

	// Global drag & drop onto viewport
	function handleWindowDragEnter(event: DragEvent) {
		if (!event.dataTransfer?.types?.includes('Files')) return;
		event.preventDefault();
		dragDepth++;
		dragOverWindow = true;
	}

	function handleWindowDragOver(event: DragEvent) {
		if (!event.dataTransfer?.types?.includes('Files')) return;
		event.preventDefault();
	}

	function handleWindowDragLeave() {
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) dragOverWindow = false;
	}

	function handleWindowDrop(event: DragEvent) {
		if (!event.dataTransfer?.files?.length) {
			dragDepth = 0;
			dragOverWindow = false;
			return;
		}
		event.preventDefault();
		dragDepth = 0;
		dragOverWindow = false;
		void addFiles(Array.from(event.dataTransfer.files));
	}

	// Page mutations
	function updateActivePage(mutator: (p: ScanPage) => ScanPage) {
		if (!activePage) return;
		const idx = pages.findIndex((p) => p.id === activePage.id);
		if (idx < 0) return;
		pages[idx] = mutator(pages[idx]);
	}

	function handleQuadChange(nextQuad: Quad) {
		if (!activePage) return;
		manuallyAdjustedIds.add(activePage.id);
		if (!dragStartQuads.has(activePage.id)) {
			dragStartQuads.set(activePage.id, cloneQuad(activePage.quad));
		}
		updateActivePage((p) => ({ ...p, quad: nextQuad, dirty: true }));
	}

	function handleQuadCommit(finalQuad: Quad) {
		if (!activePage) return;
		const pageId = activePage.id;
		const startQuad = dragStartQuads.get(pageId) ?? activePage.quad;
		dragStartQuads.delete(pageId);

		updateActivePage((p) => {
			const changed = p.quad.some(
				(pt, i) =>
					Math.abs(pt.x - startQuad[i].x) > 1e-4 || Math.abs(pt.y - startQuad[i].y) > 1e-4
			);
			const nextHistory = changed
				? [...p.quadHistory.slice(-29), cloneQuad(startQuad)]
				: p.quadHistory;
			return {
				...p,
				quad: cloneQuad(finalQuad),
				quadHistory: nextHistory,
				quadFuture: changed ? [] : p.quadFuture,
				dirty: true
			};
		});

		scheduleProcessPage(pageId, 40);
	}

	function undoQuad() {
		if (!activePage || activePage.quadHistory.length === 0) return;
		const pageId = activePage.id;
		manuallyAdjustedIds.add(pageId);
		updateActivePage((p) => {
			const prev = p.quadHistory[p.quadHistory.length - 1];
			return {
				...p,
				quad: cloneQuad(prev),
				quadHistory: p.quadHistory.slice(0, -1),
				quadFuture: [...p.quadFuture, cloneQuad(p.quad)],
				dirty: true
			};
		});
		scheduleProcessPage(pageId, 20);
	}

	function redoQuad() {
		if (!activePage || activePage.quadFuture.length === 0) return;
		const pageId = activePage.id;
		manuallyAdjustedIds.add(pageId);
		updateActivePage((p) => {
			const next = p.quadFuture[p.quadFuture.length - 1];
			return {
				...p,
				quad: cloneQuad(next),
				quadHistory: [...p.quadHistory, cloneQuad(p.quad)],
				quadFuture: p.quadFuture.slice(0, -1),
				dirty: true
			};
		});
		scheduleProcessPage(pageId, 20);
	}

	function resetFullFrame() {
		if (!activePage) return;
		const pageId = activePage.id;
		manuallyAdjustedIds.add(pageId);
		const full: Quad = [
			{ x: 0.01, y: 0.01 },
			{ x: 0.99, y: 0.01 },
			{ x: 0.99, y: 0.99 },
			{ x: 0.01, y: 0.99 }
		];
		updateActivePage((p) => ({
			...p,
			quadHistory: [...p.quadHistory.slice(-29), cloneQuad(p.quad)],
			quadFuture: [],
			quad: full,
			dirty: true
		}));
		scheduleProcessPage(pageId, 10);
	}

	function rerunAutoDetect() {
		if (!activePage) return;
		manuallyAdjustedIds.delete(activePage.id);
		updateActivePage((p) => ({
			...p,
			quadHistory: [...p.quadHistory.slice(-29), cloneQuad(p.quad)],
			quadFuture: []
		}));
		void dispatchAutoDetect(activePage.id);
	}

	function rotatePageById(pageId: string, delta: 90 | -90) {
		const idx = pages.findIndex((p) => p.id === pageId);
		if (idx < 0) return;
		const nextRot = (((pages[idx].rotation + delta) % 360) + 360) % 360;
		pages[idx] = { ...pages[idx], rotation: nextRot as OutputRotation, dirty: true };
		scheduleProcessPage(pageId, 10);
	}

	function setPageRole(role: ScanRole) {
		if (!activePage) return;
		const pageId = activePage.id;
		updateActivePage((p) => {
			let aspectLock = p.aspectLock;
			if ((role === 'id-front' || role === 'id-back') && aspectLock === 'auto') {
				aspectLock = 'id-card';
			} else if ((role === 'document' || role === 'book') && aspectLock === 'id-card') {
				aspectLock = 'auto';
			}
			return { ...p, role, aspectLock, dirty: true };
		});
		scheduleProcessPage(pageId, 20);
	}

	function setAspectLock(lock: AspectLock) {
		if (!activePage) return;
		const pageId = activePage.id;
		updateActivePage((p) => ({ ...p, aspectLock: lock, dirty: true }));
		scheduleProcessPage(pageId, 20);
	}

	function selectFilterPreset(mode: FilterMode) {
		if (!activePage) return;
		const pageId = activePage.id;
		const preset = FILTER_PRESETS[mode].defaults;
		updateActivePage((p) => ({
			...p,
			filters: {
				...p.filters,
				mode,
				brightness: preset.brightness ?? 0,
				contrast: preset.contrast ?? 0,
				sharpness: preset.sharpness ?? 0,
				shadowStrength: preset.shadowStrength ?? 0,
				bwSensitivity: preset.bwSensitivity ?? p.filters.bwSensitivity
			},
			dirty: true
		}));
		scheduleProcessPage(pageId, 10);
	}

	function updateFilterField(
		field: 'brightness' | 'contrast' | 'sharpness' | 'shadowStrength' | 'bwSensitivity',
		value: number
	) {
		if (!activePage) return;
		const pageId = activePage.id;
		updateActivePage((p) => ({
			...p,
			filters: { ...p.filters, [field]: value },
			dirty: true
		}));
		scheduleProcessPage(pageId, 95);
	}

	function resetCurrentFilter() {
		if (!activePage) return;
		selectFilterPreset(activePage.filters.mode);
	}

	function applyFilterToAllPages() {
		if (!activePage || pages.length < 2) return;
		const template = { ...activePage.filters };
		pages = pages.map((p) => ({ ...p, filters: { ...template }, dirty: true }));
		for (const p of pages) {
			scheduleProcessPage(p.id, 15);
		}
		showToast(
			`Applied ${FILTER_PRESETS[template.mode].label} settings to all ${pages.length} pages.`,
			'success'
		);
	}

	function movePage(fromIndex: number, toIndex: number) {
		if (toIndex < 0 || toIndex >= pages.length || fromIndex === toIndex) return;
		const copy = [...pages];
		const [moved] = copy.splice(fromIndex, 1);
		copy.splice(toIndex, 0, moved);
		pages = copy;
	}

	function removePage(pageId: string) {
		const idx = pages.findIndex((p) => p.id === pageId);
		if (idx < 0) return;
		const target = pages[idx];
		URL.revokeObjectURL(target.previewUrl);
		if (target.outputUrl) URL.revokeObjectURL(target.outputUrl);
		manuallyAdjustedIds.delete(pageId);
		const timer = debounceTimers.get(pageId);
		if (timer) {
			clearTimeout(timer);
			debounceTimers.delete(pageId);
		}

		const next = pages.filter((p) => p.id !== pageId);
		pages = next;
		if (activeId === pageId) {
			activeId = next[Math.min(idx, next.length - 1)]?.id ?? null;
		}
	}

	function clearAllPages() {
		if (pages.length === 0) return;
		if (!window.confirm(`Remove all ${pages.length} scanned page(s) from memory?`)) return;
		for (const p of pages) {
			URL.revokeObjectURL(p.previewUrl);
			if (p.outputUrl) URL.revokeObjectURL(p.outputUrl);
		}
		for (const t of debounceTimers.values()) clearTimeout(t);
		debounceTimers.clear();
		manuallyAdjustedIds.clear();
		pages = [];
		activeId = null;
		lastExportResult = null;
		viewMode = 'crop';
	}

	async function downloadActiveSingle(format: 'jpg' | 'png') {
		if (!activePage || singleDownloading) return;
		singleDownloading = true;
		try {
			const buf = await activePage.masterBlob.arrayBuffer();
			const bitmap = await createImageBitmap(activePage.masterBlob);
			const canvas = document.createElement('canvas');
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) throw new Error('Canvas context unavailable.');
			ctx.drawImage(bitmap, 0, 0);
			bitmap.close();
			void buf;

			const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
			const rawBuf = imgData.data.buffer.slice(
				imgData.data.byteOffset,
				imgData.data.byteOffset + imgData.data.byteLength
			);

			const jobId = makeJobId('dl');
			processJobs.set(jobId, {
				pageId: activePage.id,
				seq: 0,
				purpose: format === 'png' ? 'download-png' : 'download-jpg'
			});

			const payload: WorkerRequest = {
				type: 'process',
				id: jobId,
				width: imgData.width,
				height: imgData.height,
				pixels: rawBuf,
				quad: cloneQuad(activePage.quad),
				aspectLock: activePage.aspectLock,
				rotation: activePage.rotation,
				filters: { ...activePage.filters },
				maxOutputSide: EXPORT_OUTPUT_MAX
			};
			ensureWorker().postMessage(payload, [rawBuf]);
		} catch (err) {
			singleDownloading = false;
			showToast(err instanceof Error ? err.message : 'Failed to export page.', 'error');
		}
	}

	async function runFullExport() {
		if (pages.length === 0 || exporting) return;
		exporting = true;
		lastExportResult = null;
		exportProgress = { current: 0, total: pages.length, message: 'Preparing high-res scans...' };

		try {
			const jobPages: ExportJobPage[] = [];
			const transferables: ArrayBuffer[] = [];

			for (const p of pages) {
				const buffer = await p.masterBlob.arrayBuffer();
				transferables.push(buffer);
				jobPages.push({
					id: p.id,
					name: p.name,
					role: p.role,
					buffer,
					mimeType: p.masterBlob.type || 'image/jpeg',
					quad: cloneQuad(p.quad),
					aspectLock: p.aspectLock,
					rotation: p.rotation,
					filters: { ...p.filters },
					bookOverlap: p.bookOverlap
				});
			}

			const jobId = makeJobId('exp');
			activeExportJobId = jobId;
			const payload: WorkerRequest = {
				type: 'export',
				id: jobId,
				pages: jobPages,
				settings: {
					...exportSettings,
					watermark: { ...exportSettings.watermark }
				},
				maxOutputSide: EXPORT_OUTPUT_MAX
			};
			ensureWorker().postMessage(payload, transferables);
		} catch (err) {
			exporting = false;
			exportProgress = null;
			activeExportJobId = null;
			showToast(err instanceof Error ? err.message : 'Export failed.', 'error', 5000);
		}
	}

	// Render enhanced preview canvas (including live WYSIWYG watermark & book spine guide)
	$effect(() => {
		const url = activePage?.outputUrl ?? null;
		if (!url) {
			activeOutputImg = null;
			return;
		}
		const img = new Image();
		img.onload = () => {
			if (url === activePage?.outputUrl) activeOutputImg = img;
		};
		img.src = url;
	});

	$effect(() => {
		const canvas = previewCanvasEl;
		const img = activeOutputImg;
		const page = activePage;
		const wm = exportSettings.watermark;
		const wmKey = `${wm.enabled}|${wm.text}|${wm.opacity}|${wm.angleDeg}|${wm.size}|${wm.color}|${wm.tiled}`;
		void wmKey;

		if (!canvas || !img || !page || viewMode !== 'enhanced' || compareOriginal) return;

		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		ctx.drawImage(img, 0, 0);

		if (wm.enabled) {
			drawWatermarkOnCanvas(ctx, canvas.width, canvas.height, wm);
		}

		// Visualize Book Split line & overlap strip matching homography.ts
		if (page.role === 'book') {
			ctx.save();
			const w = canvas.width;
			const h = canvas.height;
			const overlap = Math.max(0, Math.min(0.12, page.bookOverlap));
			if (w >= h) {
				const half = w / 2;
				const pad = w * overlap * 0.5;
				ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
				ctx.fillRect(half - pad, 0, pad * 2, h);
				ctx.strokeStyle = '#f59e0b';
				ctx.lineWidth = Math.max(2, Math.round(w / 320));
				ctx.setLineDash([12, 8]);
				ctx.beginPath();
				ctx.moveTo(half, 0);
				ctx.lineTo(half, h);
				ctx.stroke();
			} else {
				const half = h / 2;
				const pad = h * overlap * 0.5;
				ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
				ctx.fillRect(0, half - pad, w, pad * 2);
				ctx.strokeStyle = '#f59e0b';
				ctx.lineWidth = Math.max(2, Math.round(h / 320));
				ctx.setLineDash([12, 8]);
				ctx.beginPath();
				ctx.moveTo(0, half);
				ctx.lineTo(w, half);
				ctx.stroke();
			}
			ctx.restore();
		}
	});

	function handleKeydown(event: KeyboardEvent) {
		if (exportOpen || cameraOpen) return;
		const target = event.target as HTMLElement | null;
		if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
			return;
		}
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
			if (viewMode === 'crop' && activePage) {
				event.preventDefault();
				if (event.shiftKey) redoQuad();
				else undoQuad();
			}
		} else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
			if (viewMode === 'crop' && activePage) {
				event.preventDefault();
				redoQuad();
			}
		}
	}

	function handleBeforeUnload(event: BeforeUnloadEvent) {
		if (pages.length > 0) {
			event.preventDefault();
			event.returnValue = '';
		}
	}

	onMount(() => {
		// Warm worker lazily on first page load rather than blocking initial paint
	});

	onDestroy(() => {
		if (toastTimer) clearTimeout(toastTimer);
		for (const t of debounceTimers.values()) clearTimeout(t);
		debounceTimers.clear();
		for (const p of pages) {
			URL.revokeObjectURL(p.previewUrl);
			if (p.outputUrl) URL.revokeObjectURL(p.outputUrl);
		}
		if (worker) {
			worker.terminate();
			worker = null;
		}
	});
</script>

<svelte:head>
	<title>LocalScanner — Privacy-First Document Scanner</title>
	<meta
		name="description"
		content="Flatten skewed document photos, remove shadows, scan KTP/ID cards to true-scale A4, and export crisp PDFs or ZIPs directly in your browser using Pure TypeScript."
	/>
</svelte:head>

<svelte:window
	onpaste={handlePaste}
	onkeydown={handleKeydown}
	onbeforeunload={handleBeforeUnload}
	ondragenter={handleWindowDragEnter}
	ondragover={handleWindowDragOver}
	ondragleave={handleWindowDragLeave}
	ondrop={handleWindowDrop}
/>

<!-- Hidden file inputs -->
<input
	bind:this={fileInputEl}
	type="file"
	accept="image/*"
	multiple
	class="sr-only"
	onchange={handleFileInputChange}
/>
<input
	bind:this={mobileCamInputEl}
	type="file"
	accept="image/*"
	capture="environment"
	class="sr-only"
	onchange={handleFileInputChange}
/>

<!-- Full-window drop overlay -->
{#if dragOverWindow}
	<div
		class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-950/65 p-6 backdrop-blur-xs"
	>
		<div
			class="rounded-3xl border-4 border-dashed border-indigo-300 bg-slate-900/90 px-10 py-12 text-center text-white shadow-2xl"
		>
			<p class="text-xl font-bold">Drop document photos here</p>
			<p class="mt-1 text-sm text-indigo-200">Processed 100% locally in your browser</p>
		</div>
	</div>
{/if}

<!-- Toast Notification -->
{#if toast}
	<div
		class="fixed right-4 bottom-4 z-50 max-w-sm rounded-xl border px-4 py-2.5 text-xs font-semibold shadow-lg transition {toast.kind ===
		'success'
			? 'border-emerald-200 bg-emerald-600 text-white'
			: toast.kind === 'warning'
				? 'border-amber-200 bg-amber-500 text-slate-950'
				: toast.kind === 'error'
					? 'border-rose-200 bg-rose-600 text-white'
					: 'border-slate-700 bg-slate-900 text-white'}"
		role="status"
	>
		{toast.message}
	</div>
{/if}

<div class="mx-auto max-w-360 space-y-4 px-4 py-5 sm:px-6">
	{#if pages.length === 0}
		<!-- Empty State / Hero Upload Zone -->
		<section class="mx-auto max-w-3xl py-6 sm:py-10">
			<div
				class="rounded-3xl border-2 border-dashed border-slate-300 bg-white p-7 text-center shadow-xs transition hover:border-indigo-300 sm:p-12"
			>
				<div
					class="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600"
				>
					<svg
						class="h-7 w-7"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
						<polyline points="14 2 14 8 20 8" />
						<path d="M8 13h8" />
						<path d="M8 17h5" />
					</svg>
				</div>

				<h1 class="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
					Scan documents privately in your browser
				</h1>
				<p class="mx-auto mt-2.5 max-w-xl text-sm leading-relaxed text-slate-600">
					Drop skewed photos, receipts, book spreads, or KTP/ID cards. Auto-detect corners, remove
					harsh phone shadows, apply crisp filters, and export true-scale PDFs —
					<strong class="font-semibold text-slate-800">zero uploads, zero watermarks, zero WASM.</strong>
				</p>

				<div class="mt-7 flex flex-wrap items-center justify-center gap-2.5">
					<button
						type="button"
						disabled={loadingFiles}
						onclick={() => fileInputEl?.click()}
						class="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
					>
						<span>{loadingFiles ? 'Loading...' : 'Select Photos'}</span>
					</button>

					<!-- Mobile native camera (full resolution, HDR & sharp autofocus) -->
					<button
						type="button"
						onclick={() => mobileCamInputEl?.click()}
						class="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 transition hover:bg-slate-50 md:hidden"
					>
						<span>Take Photo</span>
					</button>

					<button
						type="button"
						onclick={() => (cameraOpen = true)}
						class="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
					>
						<span class="md:hidden">Webcam</span>
						<span class="hidden md:inline">Use Camera</span>
					</button>
				</div>

				<p class="mt-4 text-xs text-slate-400">
					Drag & drop anywhere • Paste screenshots with <kbd class="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">Ctrl+V</kbd> • Supports JPG, PNG, WebP, BMP, GIF, TIFF
				</p>

				<div class="mt-7 border-t border-slate-100 pt-5">
					<p class="mb-2.5 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
						Test Pure TypeScript Engine Instantly
					</p>
					<div class="flex flex-wrap items-center justify-center gap-2">
						<button
							type="button"
							disabled={loadingSample}
							onclick={loadSampleInvoice}
							class="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50"
						>
							Try Sample Skewed Invoice
						</button>
						<button
							type="button"
							disabled={loadingSample}
							onclick={loadSampleIdPair}
							class="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
						>
							Try Sample ID Card Pair (A4)
						</button>
					</div>
				</div>
			</div>

			<div class="mt-6 grid gap-3 sm:grid-cols-3">
				<div class="rounded-2xl border border-slate-200 bg-white p-4">
					<h2 class="text-xs font-bold text-slate-900">3-Strategy Auto-Detect</h2>
					<p class="mt-1 text-xs leading-relaxed text-slate-500">
						Combines desk flood-fill, Otsu region segmentation, and RGB Sobel edge closure with a
						magnifier loupe for fast manual tweaks.
					</p>
				</div>
				<div class="rounded-2xl border border-slate-200 bg-white p-4">
					<h2 class="text-xs font-bold text-slate-900">Shadow Removal & Magic Color</h2>
					<p class="mt-1 text-xs leading-relaxed text-slate-500">
						90th-percentile background estimation evens out phone shadows and warm indoor lighting
						while preserving ink, stamps, and signatures.
					</p>
				</div>
				<div class="rounded-2xl border border-slate-200 bg-white p-4">
					<h2 class="text-xs font-bold text-slate-900">Exact-Scale PDF Writer</h2>
					<p class="mt-1 text-xs leading-relaxed text-slate-500">
						Supports A4, F4/Folio, Letter, paired ISO ID-1 KTP cards, book splitting, verification
						watermarks, and max-KB compression.
					</p>
				</div>
			</div>
		</section>
	{:else if activePage}
		<!-- Top Action Bar -->
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 shadow-xs"
		>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					onclick={() => fileInputEl?.click()}
					class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
				>
					<span>+ Add Photos</span>
				</button>
				<button
					type="button"
					onclick={() => mobileCamInputEl?.click()}
					class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 md:hidden"
				>
					Camera
				</button>
				<button
					type="button"
					onclick={() => (cameraOpen = true)}
					class="hidden rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 md:inline-flex"
				>
					Webcam
				</button>

				{#if activePage.detection}
					<span
						class="hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold sm:inline-flex {activePage
							.detection.detected
							? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
							: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'}"
					>
						<span
							class="h-1.5 w-1.5 rounded-full {activePage.detection.detected
								? 'bg-emerald-500'
								: 'bg-amber-500'}"
						></span>
						{activePage.detection.detected
							? `Auto: ${activePage.detection.strategy} (${Math.round(activePage.detection.confidence * 100)}%)`
							: 'Fallback frame — drag corners'}
					</span>
				{/if}

				{#if idFrontCount > 0 && idBackCount === 0}
					<span class="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700">
						Tip: add back side & set role to ID Back for paired A4
					</span>
				{/if}
			</div>

			<div class="flex items-center gap-2">
				{#if pages.length > 1}
					<button
						type="button"
						onclick={applyFilterToAllPages}
						class="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
					>
						Apply Filter to All
					</button>
				{/if}
				<button
					type="button"
					onclick={() => (exportOpen = true)}
					class="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500"
				>
					<span>Export ({pages.length})</span>
				</button>
			</div>
		</div>

		<!-- Main Two-Column Workspace -->
		<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
			<!-- Left / Center Stage -->
			<div class="flex flex-col gap-3">
				<!-- Mode Switcher Bar -->
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
						<button
							type="button"
							onclick={() => {
								viewMode = 'crop';
								compareOriginal = false;
							}}
							class="rounded-lg px-3.5 py-1.5 text-xs font-semibold transition {viewMode === 'crop'
								? 'bg-indigo-600 text-white shadow-xs'
								: 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}"
						>
							1. Adjust Corners
						</button>
						<button
							type="button"
							onclick={() => {
								viewMode = 'enhanced';
								compareOriginal = false;
								if (activePage.dirty) scheduleProcessPage(activePage.id, 0);
							}}
							class="rounded-lg px-3.5 py-1.5 text-xs font-semibold transition {viewMode ===
							'enhanced'
								? 'bg-indigo-600 text-white shadow-xs'
								: 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}"
						>
							2. Enhanced Preview
						</button>
					</div>

					<div class="flex items-center gap-2 text-xs text-slate-500">
						{#if processingIds[activePage.id]}
							<span class="inline-flex items-center gap-1.5 font-medium text-indigo-600">
								<span
									class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600"
								></span>
								Processing...
							</span>
						{:else if activePage.estimatedBytes}
							<span class="font-medium">
								{activePage.outputWidth} × {activePage.outputHeight} px • est.
								{formatBytes(activePage.estimatedBytes)}
							</span>
						{/if}
					</div>
				</div>

				<!-- Canvas Viewport -->
				<div class="relative h-[52vh] min-h-90 max-h-170 w-full overflow-hidden rounded-2xl bg-slate-950 shadow-sm lg:h-[62vh]">
					{#if viewMode === 'crop'}
						<QuadCropper
							imageUrl={activePage.previewUrl}
							imageWidth={activePage.previewWidth}
							imageHeight={activePage.previewHeight}
							quad={activePage.quad}
							showBookSplitGuide={activePage.role === 'book'}
							onchange={handleQuadChange}
							oncommit={handleQuadCommit}
						/>
					{:else if compareOriginal}
						<div class="relative flex h-full w-full items-center justify-center p-4">
							<img
								src={activePage.previewUrl}
								alt="Original uncropped input"
								class="max-h-full max-w-full rounded object-contain"
							/>
							<span
								class="absolute top-3 left-3 rounded-md bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-xs"
							>
								Original Photo
							</span>
						</div>
					{:else if activePage.outputUrl}
						<div class="relative flex h-full w-full items-center justify-center p-4">
							<canvas
								bind:this={previewCanvasEl}
								class="max-h-full max-w-full rounded bg-white object-contain shadow-2xl"
							></canvas>
							{#if exportSettings.watermark.enabled}
								<span
									class="absolute top-3 left-3 rounded-md bg-indigo-600/90 px-2.5 py-1 text-[11px] font-semibold text-white shadow-xs"
								>
									Watermark Preview Active
								</span>
							{/if}
							{#if activePage.role === 'book'}
								<span
									class="absolute top-3 right-3 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 shadow-xs"
								>
									Splits into 2 pages on export
								</span>
							{/if}
						</div>
					{:else}
						<div class="flex h-full items-center justify-center text-sm text-slate-400">
							Rendering enhanced preview...
						</div>
					{/if}
				</div>

				<!-- Stage Bottom Toolbar -->
				<div
					class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-xs"
				>
					<div class="flex flex-wrap items-center gap-1.5">
						{#if viewMode === 'crop'}
							<button
								type="button"
								disabled={activePage.quadHistory.length === 0}
								onclick={undoQuad}
								title="Undo corner move (Ctrl+Z)"
								class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-35"
							>
								Undo
							</button>
							<button
								type="button"
								disabled={activePage.quadFuture.length === 0}
								onclick={redoQuad}
								title="Redo corner move (Ctrl+Y)"
								class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-35"
							>
								Redo
							</button>
							<button
								type="button"
								onclick={rerunAutoDetect}
								class="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
							>
								Re-Detect
							</button>
							<button
								type="button"
								onclick={resetFullFrame}
								class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
							>
								Full Frame
							</button>
						{:else}
							<button
								type="button"
								onpointerdown={() => (compareOriginal = true)}
								onpointerup={() => (compareOriginal = false)}
								onpointerleave={() => (compareOriginal = false)}
								onpointercancel={() => (compareOriginal = false)}
								onclick={() => {}}
								class="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 select-none transition hover:bg-slate-100 active:bg-slate-200"
							>
								Hold to Compare Original
							</button>
							<button
								type="button"
								onclick={() => (compareOriginal = !compareOriginal)}
								class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium transition {compareOriginal
									? 'border-indigo-500 bg-indigo-50 text-indigo-700'
									: 'text-slate-600 hover:bg-slate-50'}"
							>
								{compareOriginal ? 'Show Enhanced' : 'Toggle Original'}
							</button>
						{/if}
					</div>

					<div class="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							onclick={() => rotatePageById(activePage.id, -90)}
							title="Rotate 90° counter-clockwise"
							class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
						>
							↺ 90°
						</button>
						<button
							type="button"
							onclick={() => rotatePageById(activePage.id, 90)}
							title="Rotate 90° clockwise"
							class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
						>
							↻ 90°
						</button>

						<span class="mx-0.5 hidden h-5 w-px bg-slate-200 sm:inline-block"></span>

						<button
							type="button"
							disabled={singleDownloading}
							onclick={() => downloadActiveSingle('jpg')}
							class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
						>
							{singleDownloading ? 'Saving...' : 'Save JPG'}
						</button>
						<button
							type="button"
							disabled={singleDownloading}
							onclick={() => downloadActiveSingle('png')}
							class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
						>
							Save PNG
						</button>
					</div>
				</div>
			</div>

			<!-- Right Inspector Panel -->
			<aside class="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
				<!-- Page Type / Role & Geometry -->
				<div>
					<span class="mb-2 block text-[11px] font-bold tracking-wide text-slate-500 uppercase">
						Page Type & Geometry
					</span>
					<div class="grid grid-cols-2 gap-1.5">
						{#each [
							{ id: 'document', label: 'Document' },
							{ id: 'book', label: 'Book Spread' },
							{ id: 'id-front', label: 'ID Front (KTP)' },
							{ id: 'id-back', label: 'ID Back (KTP)' }
						] as r (r.id)}
							<button
								type="button"
								onclick={() => setPageRole(r.id as ScanRole)}
								class="rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition {activePage.role ===
								r.id
									? 'border-indigo-600 bg-indigo-50 text-indigo-700'
									: 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}"
							>
								{r.label}
							</button>
						{/each}
					</div>

					<div class="mt-3">
						<label for="aspect-lock" class="mb-1 block text-xs font-semibold text-slate-700">
							Crop Aspect Ratio
						</label>
						<select
							id="aspect-lock"
							value={activePage.aspectLock}
							onchange={(e) =>
								setAspectLock((e.currentTarget).value as AspectLock)}
							class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
						>
							<option value="auto">Auto (From Selected Corners)</option>
							<option value="a4">A4 (210 × 297)</option>
							<option value="f4">F4 / Folio (215 × 330)</option>
							<option value="letter">Letter (215.9 × 279.4)</option>
							<option value="id-card">ID Card / KTP (85.6 × 53.98)</option>
							<option value="square">Square (1 : 1)</option>
						</select>
					</div>

					{#if activePage.role === 'book'}
						<div class="mt-3 rounded-lg border border-amber-200 bg-amber-50/80 p-2.5">
							<div class="mb-1 flex justify-between text-[11px] font-semibold text-amber-900">
								<label for="book-overlap">Spine Gutter Overlap</label>
								<span>{Math.round(activePage.bookOverlap * 100)}%</span>
							</div>
							<input
								id="book-overlap"
								type="range"
								min="0"
								max="0.12"
								step="0.01"
								value={activePage.bookOverlap}
								oninput={(e) =>
									updateActivePage((p) => ({
										...p,
										bookOverlap: Number((e.currentTarget).value)
									}))}
								class="w-full accent-amber-600"
							/>
							<p class="mt-1 text-[10px] text-amber-800">
								Splits down the center on PDF/ZIP export and normalizes lighting per half.
							</p>
						</div>
					{/if}
				</div>

				<hr class="border-slate-100" />

				<!-- Filter Presets -->
				<div>
					<div class="mb-2 flex items-center justify-between">
						<span class="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
							Scan Filter
						</span>
						<button
							type="button"
							onclick={resetCurrentFilter}
							class="text-[11px] font-medium text-indigo-600 hover:underline"
						>
							Reset
						</button>
					</div>

					<div class="grid grid-cols-2 gap-1.5">
						{#each FILTER_ORDER as mode (mode)}
							{const info = FILTER_PRESETS[mode]}
							<button
								type="button"
								title={info.description}
								onclick={() => {
									selectFilterPreset(mode);
									if (viewMode === 'crop') viewMode = 'enhanced';
								}}
								class="rounded-lg border px-2.5 py-2 text-left transition {activePage.filters.mode ===
								mode
									? 'border-indigo-600 bg-indigo-50 text-indigo-800 ring-1 ring-indigo-600/30'
									: 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}"
							>
								<span class="block text-xs font-semibold">{info.label}</span>
							</button>
						{/each}
					</div>
					<p class="mt-2 text-[11px] leading-snug text-slate-500">
						{FILTER_PRESETS[activePage.filters.mode].description}
					</p>
				</div>

				<!-- Fine Sliders -->
				<div class="space-y-3">
					{#if activePage.filters.mode !== 'original'}
						<div>
							<div class="mb-1 flex justify-between text-xs font-medium text-slate-700">
								<label for="f-shadow">Shadow Removal</label>
								<span class="font-mono text-[11px] text-slate-500">
									{activePage.filters.shadowStrength}%
								</span>
							</div>
							<input
								id="f-shadow"
								type="range"
								min="0"
								max="100"
								step="1"
								value={activePage.filters.shadowStrength}
								oninput={(e) =>
									updateFilterField(
										'shadowStrength',
										Number((e.currentTarget).value)
									)}
								class="w-full accent-indigo-600"
							/>
						</div>
					{/if}

					{#if activePage.filters.mode === 'bw' || activePage.filters.mode === 'receipt'}
						<div>
							<div class="mb-1 flex justify-between text-xs font-medium text-slate-700">
								<label for="f-bw">B&W Cleanliness</label>
								<span class="font-mono text-[11px] text-slate-500">
									{activePage.filters.bwSensitivity}%
								</span>
							</div>
							<input
								id="f-bw"
								type="range"
								min="0"
								max="100"
								step="1"
								value={activePage.filters.bwSensitivity}
								oninput={(e) =>
									updateFilterField(
										'bwSensitivity',
										Number((e.currentTarget).value)
									)}
								class="w-full accent-indigo-600"
							/>
						</div>
					{/if}

					<div>
						<div class="mb-1 flex justify-between text-xs font-medium text-slate-700">
							<label for="f-bright">Brightness</label>
							<span class="font-mono text-[11px] text-slate-500">
								{activePage.filters.brightness}
							</span>
						</div>
						<input
							id="f-bright"
							type="range"
							min="-60"
							max="60"
							step="1"
							value={activePage.filters.brightness}
							oninput={(e) =>
								updateFilterField(
									'brightness',
									Number((e.currentTarget).value)
								)}
							class="w-full accent-indigo-600"
						/>
					</div>

					<div>
						<div class="mb-1 flex justify-between text-xs font-medium text-slate-700">
							<label for="f-contrast">Contrast</label>
							<span class="font-mono text-[11px] text-slate-500">
								{activePage.filters.contrast}
							</span>
						</div>
						<input
							id="f-contrast"
							type="range"
							min="-60"
							max="80"
							step="1"
							value={activePage.filters.contrast}
							oninput={(e) =>
								updateFilterField(
									'contrast',
									Number((e.currentTarget).value)
								)}
							class="w-full accent-indigo-600"
						/>
					</div>

					{#if activePage.filters.mode !== 'bw' && activePage.filters.mode !== 'receipt'}
						<div>
							<div class="mb-1 flex justify-between text-xs font-medium text-slate-700">
								<label for="f-sharp">Sharpness</label>
								<span class="font-mono text-[11px] text-slate-500">
									{activePage.filters.sharpness}%
								</span>
							</div>
							<input
								id="f-sharp"
								type="range"
								min="0"
								max="100"
								step="1"
								value={activePage.filters.sharpness}
								oninput={(e) =>
									updateFilterField(
										'sharpness',
										Number((e.currentTarget).value)
									)}
								class="w-full accent-indigo-600"
							/>
						</div>
					{/if}
				</div>

				<hr class="border-slate-100" />

				<!-- Quick Verification Watermark Toggle -->
				<div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
					<div class="flex items-center justify-between gap-2">
						<span class="text-xs font-semibold text-slate-800">Verification Watermark</span>
						<input
							type="checkbox"
							aria-label="Toggle verification watermark"
							checked={exportSettings.watermark.enabled}
							onchange={(e) => {
								exportSettings = {
									...exportSettings,
									watermark: {
										...exportSettings.watermark,
										enabled: (e.currentTarget).checked
									}
								};
								if ((e.currentTarget).checked) viewMode = 'enhanced';
							}}
							class="h-4 w-4 accent-indigo-600"
						/>
					</div>
					{#if exportSettings.watermark.enabled}
						<input
							type="text"
							aria-label="Quick watermark text"
							value={exportSettings.watermark.text}
							oninput={(e) => {
								exportSettings = {
									...exportSettings,
									watermark: {
										...exportSettings.watermark,
										text: (e.currentTarget).value
									}
								};
							}}
							class="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
						/>
						<button
							type="button"
							onclick={() => (exportOpen = true)}
							class="mt-1.5 text-[11px] font-semibold text-indigo-600 hover:underline"
						>
							Customize opacity, angle & layout →
						</button>
					{/if}
				</div>

				<button
					type="button"
					onclick={() => (exportOpen = true)}
					class="mt-auto w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-500"
				>
					Export PDF / ZIP ({pages.length})
				</button>
			</aside>
		</div>

		<!-- Bottom Queue Strip -->
		<PageStrip
			{pages}
			activeId={activePage.id}
			{processingIds}
			onselect={(id: string) => {
				activeId = id;
				compareOriginal = false;
			}}
			onmove={movePage}
			onrotate={(id: string) => rotatePageById(id, 90)}
			onremove={removePage}
			onadd={() => fileInputEl?.click()}
			onclear={clearAllPages}
		/>

	{/if}
</div>

<CameraModal
	open={cameraOpen}
	onclose={() => (cameraOpen = false)}
	oncapture={(file: File) => {
		cameraOpen = false;
		void addFiles([file]);
	}}
/>

<ExportModal
	open={exportOpen}
	{pages}
	settings={exportSettings}
	{exporting}
	progress={exportProgress}
	lastResult={lastExportResult}
	onchange={(next: ExportSettings) => (exportSettings = next)}
	onexport={runFullExport}
	onclose={() => (exportOpen = false)}
/>

