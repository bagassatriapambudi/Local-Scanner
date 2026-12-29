<script lang="ts">
	import { onDestroy } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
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
		type ExportResultInfo,
		type ExportSettings,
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

	type ControlTab = 'filter' | 'page';

	const PREVIEW_OUTPUT_MAX = 1200;
	const EXPORT_OUTPUT_MAX = 2400;
	const FILTER_ORDER: FilterMode[] = ['magic', 'color', 'grayscale', 'bw', 'receipt', 'original'];
	const FILTER_HINTS: Record<FilterMode, string> = {
		magic: 'Crisp & bright',
		color: 'True colors',
		grayscale: 'Clean gray',
		bw: 'Sharp B/W',
		receipt: 'High contrast',
		original: 'As captured'
	};
	const PAGE_ROLES: { id: ScanRole; label: string }[] = [
		{ id: 'document', label: 'Document' },
		{ id: 'book', label: 'Book Spread' },
		{ id: 'id-front', label: 'ID Front (KTP)' },
		{ id: 'id-back', label: 'ID Back (KTP)' }
	];
	const FORMAT_CHIPS = ['JPG', 'PNG', 'WebP', 'BMP', 'GIF', 'TIFF', 'AVIF'];
	const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif|tiff?|avif)$/i;

	// Queue & view state
	let pages = $state<ScanPage[]>([]);
	let activeId = $state<string | null>(null);
	let viewMode = $state<'crop' | 'enhanced'>('crop');
	let controlTab = $state<ControlTab>('page');
	let compareOriginal = $state(false);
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

	// Modals & feedback
	let cameraOpen = $state(false);
	let exportOpen = $state(false);
	let showClearModal = $state(false);
	let showLeaveModal = $state(false);
	let pendingTarget = $state<URL | null>(null);
	let bypassLeaveGuard = false;

	let statusToast = $state<{ message: string; kind: 'info' | 'success' | 'warning' } | null>(null);
	let errorMessage = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | null = null;

	// Element refs
	let fileInputEl = $state<HTMLInputElement | null>(null);
	let mobileCamInputEl = $state<HTMLInputElement | null>(null);
	let previewCanvasEl = $state<HTMLCanvasElement | null>(null);
	let activeOutputImg = $state<HTMLImageElement | null>(null);

	// Worker bookkeeping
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

	// Derived helpers
	let activePage = $derived(pages.find((p) => p.id === activeId) ?? pages[0] ?? null);
	let idFrontCount = $derived(pages.filter((p) => p.role === 'id-front').length);
	let idBackCount = $derived(pages.filter((p) => p.role === 'id-back').length);
	let filterModified = $derived.by(() => {
		if (!activePage) return false;
		const f = activePage.filters;
		const preset = FILTER_PRESETS[f.mode].defaults;
		return (
			f.mode !== DEFAULT_FILTERS.mode ||
			f.brightness !== (preset.brightness ?? 0) ||
			f.contrast !== (preset.contrast ?? 0) ||
			f.sharpness !== (preset.sharpness ?? 0) ||
			f.shadowStrength !== (preset.shadowStrength ?? 0)
		);
	});
	let slidersModified = $derived.by(() => {
		if (!activePage) return false;
		const f = activePage.filters;
		const preset = FILTER_PRESETS[f.mode].defaults;
		return (
			f.brightness !== (preset.brightness ?? 0) ||
			f.contrast !== (preset.contrast ?? 0) ||
			f.sharpness !== (preset.sharpness ?? 0) ||
			f.shadowStrength !== (preset.shadowStrength ?? 0) ||
			((f.mode === 'bw' || f.mode === 'receipt') &&
				f.bwSensitivity !== (preset.bwSensitivity ?? DEFAULT_FILTERS.bwSensitivity))
		);
	});

	function goToCrop() {
		viewMode = 'crop';
		controlTab = 'page';
		compareOriginal = false;
	}

	function goToEnhanced() {
		if (!activePage) return;
		viewMode = 'enhanced';
		controlTab = 'filter';
		compareOriginal = false;
		if (activePage.dirty) scheduleProcessPage(activePage.id, 0);
	}

	function roleLabel(role: ScanRole): string {
		switch (role) {
			case 'book':
				return 'Book';
			case 'id-front':
				return 'ID Front';
			case 'id-back':
				return 'ID Back';
			default:
				return 'Document';
		}
	}

	function showToast(
		message: string,
		kind: 'info' | 'success' | 'warning' | 'error' = 'info',
		durationMs = 3400
	) {
		if (kind === 'error') {
			errorMessage = message;
			return;
		}
		if (toastTimer) clearTimeout(toastTimer);
		statusToast = { message, kind };
		toastTimer = setTimeout(() => {
			statusToast = null;
			toastTimer = null;
		}, durationMs);
	}

	function dismissToast() {
		statusToast = null;
		if (toastTimer) {
			clearTimeout(toastTimer);
			toastTimer = null;
		}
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
			showToast(err.message || 'Background worker crashed.', 'error');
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
					`Auto-detected corners (${msg.result.strategy} · ${Math.round(msg.result.confidence * 100)}%).`,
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
					const targetPage = pages.find((p) => p.id === meta.pageId);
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
					const base = sanitizeBaseFilename(targetPage?.name ?? 'LocalScanner-Page');
					triggerDownloadBlob(blob, `${base}-scanned.${ext}`);
					showToast(`Saved ${base}-scanned.${ext} (${formatBytes(blob.size)}).`, 'success');
				} catch (err) {
					showToast(
						err instanceof Error ? err.message : 'Failed to save single page.',
						'error'
					);
				}
				return;
			}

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
				msg.warning ? msg.warning : `Exported ${msg.filename} (${formatBytes(blob.size)}).`,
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
			showToast(msg.error, 'error');
		}
	}

	async function dispatchProcessNow(pageId: string) {
		const targetPage = pages.find((p) => p.id === pageId);
		if (!targetPage) return;

		const seq = (latestProcessSeq.get(pageId) ?? 0) + 1;
		latestProcessSeq.set(pageId, seq);
		setPageBusy(pageId, true);

		try {
			const srcImg = await readPreviewImageData(targetPage.previewUrl);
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
				quad: cloneQuad(targetPage.quad),
				aspectLock: targetPage.aspectLock,
				rotation: targetPage.rotation,
				filters: { ...targetPage.filters },
				maxOutputSide: PREVIEW_OUTPUT_MAX
			};
			ensureWorker().postMessage(payload, [buf]);
		} catch (err) {
			setPageBusy(pageId, false);
			showToast(err instanceof Error ? err.message : 'Preview processing failed.', 'error');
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
		const targetPage = pages.find((p) => p.id === pageId);
		if (!targetPage) return;

		try {
			const src = imageData ?? (await readPreviewImageData(targetPage.previewUrl));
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
		errorMessage = null;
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

			if (options?.switchToEnhanced) {
				viewMode = 'enhanced';
				controlTab = 'filter';
			}
			if (skipped > 0) {
				showToast(
					`Added ${addedCount} image(s); skipped ${skipped} unsupported file(s).`,
					'warning'
				);
			} else if (addedCount > 1) {
				showToast(`Added ${addedCount} page(s) to the queue.`, 'success', 2400);
			}
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Failed to load image.', 'error');
		} finally {
			loadingFiles = false;
		}
	}

	async function loadSampleInvoice() {
		loadingSample = true;
		try {
			const file = await createSampleDocumentFile();
			await addFiles([file]);
			goToCrop();
			showToast(
				'Sample invoice loaded — adjust corners if needed, then click Enhanced Preview.',
				'info',
				3600
			);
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
			goToCrop();
			showToast('Loaded sample front & back ID cards (try Export → Paired A4).', 'info', 4000);
		} catch (err) {
			showToast(err instanceof Error ? err.message : 'Failed to generate ID sample.', 'error');
		} finally {
			loadingSample = false;
		}
	}

	function handlePaste(event: ClipboardEvent) {
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
		) {
			return;
		}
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

	function hasFilesInDrag(e: DragEvent): boolean {
		return Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files'));
	}

	function handleWindowDragEnter(event: DragEvent) {
		if (!hasFilesInDrag(event)) return;
		event.preventDefault();
		dragDepth++;
		dragOverWindow = true;
	}

	function handleWindowDragOver(event: DragEvent) {
		if (!hasFilesInDrag(event)) return;
		event.preventDefault();
	}

	function handleWindowDragLeave(event: DragEvent) {
		if (!hasFilesInDrag(event)) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) dragOverWindow = false;
	}

	function handleWindowDrop(event: DragEvent) {
		if (!hasFilesInDrag(event)) return;
		event.preventDefault();
		dragDepth = 0;
		dragOverWindow = false;
		if (event.dataTransfer?.files?.length) {
			void addFiles(Array.from(event.dataTransfer.files));
		}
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
		const raw = (((pages[idx].rotation + delta) % 360) + 360) % 360;
		const nextRot: OutputRotation = raw === 90 ? 90 : raw === 180 ? 180 : raw === 270 ? 270 : 0;
		pages[idx] = { ...pages[idx], rotation: nextRot, dirty: true };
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
			`Applied ${FILTER_PRESETS[template.mode].label} filter to all ${pages.length} pages.`,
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

	function requestClearAll() {
		if (pages.length === 0) return;
		showClearModal = true;
	}

	function executeClearAll() {
		showClearModal = false;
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
		goToCrop();
		errorMessage = null;
		dismissToast();
	}

	async function downloadActiveSingle(format: 'jpg' | 'png') {
		if (!activePage || singleDownloading) return;
		singleDownloading = true;
		errorMessage = null;
		try {
			const bitmap = await createImageBitmap(activePage.masterBlob);
			const canvas = document.createElement('canvas');
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) throw new Error('Canvas context unavailable.');
			ctx.drawImage(bitmap, 0, 0);
			bitmap.close();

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
		errorMessage = null;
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
			showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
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
		const currentPage = activePage;
		const wm = exportSettings.watermark;
		const wmKey = `${wm.enabled}|${wm.text}|${wm.opacity}|${wm.angleDeg}|${wm.size}|${wm.color}|${wm.tiled}`;
		void wmKey;

		if (!canvas || !img || !currentPage || viewMode !== 'enhanced' || compareOriginal) return;

		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		ctx.drawImage(img, 0, 0);

		if (wm.enabled) {
			drawWatermarkOnCanvas(ctx, canvas.width, canvas.height, wm);
		}

		if (currentPage.role === 'book') {
			ctx.save();
			const w = canvas.width;
			const h = canvas.height;
			const overlap = Math.max(0, Math.min(0.12, currentPage.bookOverlap));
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
		if (event.key === 'Escape') {
			if (showLeaveModal) {
				cancelLeave();
				return;
			}
			if (showClearModal) {
				showClearModal = false;
				return;
			}
		}

		if (exportOpen || cameraOpen || showLeaveModal || showClearModal) return;
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
		) {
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

	function cancelLeave() {
		showLeaveModal = false;
		pendingTarget = null;
	}

	async function confirmLeave() {
		const target = pendingTarget;
		showLeaveModal = false;
		pendingTarget = null;
		if (!target) return;

		bypassLeaveGuard = true;
		try {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			await goto(target);
		} finally {
			bypassLeaveGuard = false;
		}
	}

	beforeNavigate(({ to, willUnload, cancel }) => {
		if (bypassLeaveGuard || pages.length === 0) return;
		if (willUnload) {
			cancel();
			return;
		}
		if (to && to.url.pathname !== page.url.pathname) {
			cancel();
			pendingTarget = to.url;
			showLeaveModal = true;
		}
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

<svelte:window
	onpaste={handlePaste}
	onkeydown={handleKeydown}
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
	onchange={(e) => {
		if (e.currentTarget.files && e.currentTarget.files.length > 0) {
			void addFiles(Array.from(e.currentTarget.files));
		}
		e.currentTarget.value = '';
	}}
/>
<input
	bind:this={mobileCamInputEl}
	type="file"
	accept="image/*"
	capture="environment"
	class="sr-only"
	onchange={(e) => {
		if (e.currentTarget.files && e.currentTarget.files.length > 0) {
			void addFiles(Array.from(e.currentTarget.files));
		}
		e.currentTarget.value = '';
	}}
/>

<!-- Full-window drop overlay when workspace already has pages -->
{#if dragOverWindow && pages.length > 0}
	<div
		class="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-indigo-950/30 p-6 backdrop-blur-[2px]"
	>
		<div
			class="flex flex-col items-center rounded-3xl border-2 border-dashed border-indigo-400 bg-white/95 px-12 py-10 text-center shadow-2xl"
		>
			<div
				class="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-6 w-6"
					aria-hidden="true"
				>
					<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
					<polyline points="17 8 12 3 7 8" />
					<line x1="12" x2="12" y1="3" y2="15" />
				</svg>
			</div>
			<p class="text-base font-bold text-slate-900">Drop to add photos to scanner queue</p>
			<p class="mt-1 text-xs text-slate-500">Processed 100% locally in your browser</p>
		</div>
	</div>
{/if}

<div
	class="mx-auto w-full max-w-7xl px-4 sm:px-6 {pages.length === 0 ? 'py-6 sm:py-10' : 'py-4 sm:py-5'}"
>
	<!-- Header -->
	{#if pages.length === 0}
		<header class="mb-8 text-center">
			<h1 class="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
				LocalScanner
				<span class="font-normal text-slate-400">·</span>
				<span class="text-indigo-600">Document Scanner</span>
			</h1>
			<p class="mx-auto mt-2.5 max-w-xl text-sm leading-relaxed text-balance text-slate-600">
				Turn skewed photos, receipts, book spreads, and KTP/ID cards into crisp, flat PDFs right in
				your browser. Everything runs locally — zero uploads, zero watermarks, zero WASM.
			</p>
		</header>
	{/if}

	<!-- Inline Error Banner -->
	{#if errorMessage}
		<div
			role="alert"
			class="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 shadow-xs"
		>
			<div class="flex items-start gap-2.5">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="mt-0.5 h-4 w-4 shrink-0 text-red-600"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="10" />
					<line x1="12" x2="12" y1="8" y2="12" />
					<line x1="12" x2="12.01" y1="16" y2="16" />
				</svg>
				<span>{errorMessage}</span>
			</div>
			<button
				type="button"
				onclick={() => (errorMessage = null)}
				class="shrink-0 cursor-pointer text-xs font-semibold text-red-600 hover:text-red-900"
			>
				Dismiss
			</button>
		</div>
	{/if}

	{#if pages.length === 0}
		<!-- Friendly Empty State Hero -->
		<section
			aria-label="Upload area"
			class="mx-auto max-w-3xl rounded-3xl border-2 border-dashed px-6 py-12 text-center shadow-xs transition sm:px-10 sm:py-14 {dragOverWindow
				? 'border-indigo-500 bg-indigo-50/80 ring-4 ring-indigo-500/10'
				: 'border-slate-300 bg-white'}"
		>
			<div
				class="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 ring-1 ring-inset ring-indigo-600/15"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-8 w-8"
					aria-hidden="true"
				>
					<path d="M4 8V6a2 2 0 0 1 2-2h2" />
					<path d="M20 8V6a2 2 0 0 0-2-2h-2" />
					<path d="M4 16v2a2 2 0 0 0 2 2h2" />
					<path d="M20 16v2a2 2 0 0 1-2 2h-2" />
					<path d="M7 12h10" />
				</svg>
			</div>

			<h2 class="text-lg font-bold text-slate-900">
				{dragOverWindow ? 'Release to add your photos' : 'Drop document photos or ID cards here'}
			</h2>
			<p class="mt-1.5 text-sm text-slate-500">
				or press
				<kbd class="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">Ctrl+V</kbd>
				to paste a screenshot or image directly
			</p>

			<div class="mt-6 flex flex-wrap items-center justify-center gap-2.5">
				<button
					type="button"
					disabled={loadingFiles}
					onclick={() => fileInputEl?.click()}
					class="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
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
						<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
						<polyline points="17 8 12 3 7 8" />
						<line x1="12" x2="12" y1="3" y2="15" />
					</svg>
					<span>{loadingFiles ? 'Loading...' : 'Choose Photos'}</span>
				</button>

				<button
					type="button"
					onclick={() => mobileCamInputEl?.click()}
					class="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 md:hidden"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-4 w-4 text-slate-500"
						aria-hidden="true"
					>
						<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
						<circle cx="12" cy="13" r="3" />
					</svg>
					<span>Take Photo</span>
				</button>

				<button
					type="button"
					onclick={() => (cameraOpen = true)}
					class="hidden cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 md:inline-flex"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-4 w-4 text-slate-500"
						aria-hidden="true"
					>
						<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
						<circle cx="12" cy="13" r="3" />
					</svg>
					<span>Take Photo</span>
				</button>

				<button
					type="button"
					disabled={loadingSample}
					onclick={() => void loadSampleInvoice()}
					class="cursor-pointer rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
				>
					Try Sample Invoice
				</button>

				<button
					type="button"
					disabled={loadingSample}
					onclick={() => void loadSampleIdPair()}
					class="cursor-pointer rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
				>
					Try ID Card Pair
				</button>
			</div>

			<div class="mt-6 flex flex-wrap items-center justify-center gap-1.5">
				{#each FORMAT_CHIPS as fmt (fmt)}
					<span class="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
						{fmt}
					</span>
				{/each}
			</div>
		</section>

		<!-- Quick 3-Step Workflow Guide -->
		<div class="mx-auto mt-8 grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-3">
			<div class="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
				<span
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700"
				>
					1
				</span>
				<div>
					<p class="text-xs font-bold text-slate-900">Add Photos or ID Cards</p>
					<p class="mt-0.5 text-[11px] leading-relaxed text-slate-500">
						Drop multiple images, paste a screenshot, or capture straight from your camera.
					</p>
				</div>
			</div>
			<div class="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
				<span
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700"
				>
					2
				</span>
				<div>
					<p class="text-xs font-bold text-slate-900">Detect Corners &amp; Enhance</p>
					<p class="mt-0.5 text-[11px] leading-relaxed text-slate-500">
						Auto-detect skewed edges with 3 strategies, remove phone shadows, and pick Magic Color
						or B&amp;W.
					</p>
				</div>
			</div>
			<div class="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
				<span
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700"
				>
					3
				</span>
				<div>
					<p class="text-xs font-bold text-slate-900">Export PDFs or ZIPs</p>
					<p class="mt-0.5 text-[11px] leading-relaxed text-slate-500">
						Save true-scale A4, F4, paired ISO KTP cards, book splits, watermarks, and max-KB PDFs.
					</p>
				</div>
			</div>
		</div>
	{:else if activePage}
		<div class="space-y-4">
			<!-- Top Action Bar -->
			<div
				class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xs"
			>
				<div class="flex min-w-0 flex-wrap items-center gap-2">
					<span
						class="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20"
					>
						{roleLabel(activePage.role)}
					</span>
					<p class="max-w-xs truncate text-sm font-bold text-slate-900 sm:max-w-sm">
						{activePage.name}
					</p>
					<span class="text-xs text-slate-400 tabular-nums">
						{activePage.masterWidth}×{activePage.masterHeight}
					</span>

					<button
						type="button"
						onclick={goToEnhanced}
						title="Click to preview & adjust scan filter"
						class="cursor-pointer rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700"
					>
						{FILTER_PRESETS[activePage.filters.mode].label}
					</button>

					{#if activePage.detection}
						<span
							class="hidden items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset sm:inline-flex {activePage
								.detection.detected
								? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
								: 'bg-amber-50 text-amber-800 ring-amber-600/20'}"
						>
							<span
								class="h-1.5 w-1.5 rounded-full {activePage.detection.detected
									? 'bg-emerald-500'
									: 'bg-amber-500'}"
							></span>
							{activePage.detection.detected
								? `Auto · ${activePage.detection.strategy} · ${Math.round(activePage.detection.confidence * 100)}%`
								: 'Fallback frame'}
						</span>
					{/if}

					{#if pages.length > 1 || activePage.estimatedBytes}
						<span class="text-xs text-slate-400 tabular-nums">
							· {pages.length} page{pages.length === 1 ? '' : 's'}
							{#if activePage.estimatedBytes}
								· est. {formatBytes(activePage.estimatedBytes)}
							{/if}
						</span>
					{/if}
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<button
						type="button"
						onclick={() => (exportOpen = true)}
						class="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-3.5 w-3.5"
							aria-hidden="true"
						>
							<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
							<polyline points="7 10 12 15 17 10" />
							<line x1="12" x2="12" y1="15" y2="3" />
						</svg>
						<span>Export ({pages.length})</span>
					</button>

					{#if pages.length > 1}
						<button
							type="button"
							onclick={applyFilterToAllPages}
							class="cursor-pointer rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
						>
							Apply Filter All
						</button>
					{/if}

					<span class="hidden h-5 w-px bg-slate-200 sm:block" aria-hidden="true"></span>

					<button
						type="button"
						onclick={() => mobileCamInputEl?.click()}
						class="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 md:hidden"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-3.5 w-3.5 text-slate-500"
							aria-hidden="true"
						>
							<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
							<circle cx="12" cy="13" r="3" />
						</svg>
						<span>Take Photo</span>
					</button>
					<button
						type="button"
						onclick={() => (cameraOpen = true)}
						class="hidden cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 md:inline-flex"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-3.5 w-3.5 text-slate-500"
							aria-hidden="true"
						>
							<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
							<circle cx="12" cy="13" r="3" />
						</svg>
						<span>Take Photo</span>
					</button>
				</div>
			</div>

			{#if idFrontCount > 0 && idBackCount === 0}
				<div
					class="flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-medium text-indigo-800"
				>
					<span class="h-2 w-2 rounded-full bg-indigo-500" aria-hidden="true"></span>
					<span>
						Tip: add the back side of the ID card and set its role to <strong>ID Back (KTP)</strong>
						for paired true-scale A4 export.
					</span>
				</div>
			{/if}

			<!-- Queue Strip -->
			<PageStrip
				{pages}
				activeId={activePage.id}
				{processingIds}
				onselect={(id: string) => {
					activeId = id;
					compareOriginal = false;
					const target = pages.find((p) => p.id === id);
					if (viewMode === 'enhanced' && target?.dirty) {
						scheduleProcessPage(id, 0);
					}
				}}
				onmove={movePage}
				onrotate={(id: string) => rotatePageById(id, 90)}
				onremove={removePage}
				onadd={() => fileInputEl?.click()}
				onclear={requestClearAll}
			/>

			<!-- Main Side-by-Side Workspace -->
			<div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
				<!-- Left Column: Sequential Canvas Stage -->
				<div class="space-y-4 lg:col-span-7">
					<section class="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
						<!-- Step Header -->
						<div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
							{#if viewMode === 'crop'}
								<div class="flex items-center gap-2.5">
									<span
										class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white shadow-xs"
									>
										1
									</span>
									<div>
										<h2 class="text-sm leading-tight font-bold text-slate-900">Adjust Corners</h2>
										<p class="text-[11px] leading-tight text-slate-500">
											Step 1 of 2 · Fit document edges &amp; page type
										</p>
									</div>
								</div>

								<div class="flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										disabled={activePage.quadHistory.length === 0}
										onclick={undoQuad}
										title="Undo corner move (Ctrl+Z)"
										class="cursor-pointer rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
									>
										Undo
									</button>
									<button
										type="button"
										disabled={activePage.quadFuture.length === 0}
										onclick={redoQuad}
										title="Redo corner move (Ctrl+Y)"
										class="cursor-pointer rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
									>
										Redo
									</button>
									<button
										type="button"
										onclick={rerunAutoDetect}
										class="cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100"
									>
										Re-Detect
									</button>
									<button
										type="button"
										onclick={resetFullFrame}
										class="cursor-pointer rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-200"
									>
										Full Frame
									</button>
								</div>
							{:else}
								<div class="flex items-center gap-2.5">
									<button
										type="button"
										onclick={goToCrop}
										class="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-100"
									>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2.2"
											stroke-linecap="round"
											stroke-linejoin="round"
											class="h-3.5 w-3.5"
											aria-hidden="true"
										>
											<path d="M19 12H5" />
											<path d="m12 19-7-7 7-7" />
										</svg>
										<span>Back</span>
									</button>
									<span class="h-5 w-px bg-slate-200" aria-hidden="true"></span>
									<span
										class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white shadow-xs"
									>
										2
									</span>
									<div>
										<h2 class="text-sm leading-tight font-bold text-slate-900">Enhanced Preview</h2>
										<p class="text-[11px] leading-tight text-slate-500">
											Step 2 of 2 · Review &amp; refine filter
										</p>
									</div>
								</div>

								<div class="flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										onpointerdown={() => (compareOriginal = true)}
										onpointerup={() => (compareOriginal = false)}
										onpointerleave={() => (compareOriginal = false)}
										onpointercancel={() => (compareOriginal = false)}
										class="cursor-pointer rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 select-none transition hover:bg-slate-200 active:bg-slate-300"
									>
										Hold Original
									</button>
									<button
										type="button"
										aria-pressed={compareOriginal}
										onclick={() => (compareOriginal = !compareOriginal)}
										class="cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition {compareOriginal
											? 'bg-slate-900 text-white'
											: 'bg-slate-100 text-slate-600 hover:bg-slate-200'}"
									>
										{compareOriginal ? 'Showing Original' : 'Compare Original'}
									</button>
								</div>
							{/if}
						</div>

						<!-- 2-Step Progress Bar -->
						<div class="mb-3 grid grid-cols-2 gap-1.5" aria-hidden="true">
							<div class="h-1 rounded-full bg-indigo-600 transition-colors"></div>
							<div
								class="h-1 rounded-full transition-colors {viewMode === 'enhanced'
									? 'bg-indigo-600'
									: 'bg-slate-200'}"
							></div>
						</div>

						<!-- Canvas Viewport -->
						<div
							class="relative h-[52vh] min-h-90 max-h-160 w-full overflow-hidden rounded-xl bg-slate-950 ring-1 ring-slate-200 lg:h-[60vh]"
						>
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

						<!-- Stage Footer Status, Rotation & Step Action -->
						<div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
							<div class="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
								{#if processingIds[activePage.id]}
									<span class="inline-flex items-center gap-1.5 text-indigo-600">
										<span
											class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600"
										></span>
										<span>Processing preview...</span>
									</span>
								{:else}
									<span class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-slate-600 tabular-nums">
										{activePage.outputWidth}×{activePage.outputHeight} px
									</span>
									{#if activePage.estimatedBytes}
										<span class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-slate-600 tabular-nums">
											est. {formatBytes(activePage.estimatedBytes)}
										</span>
									{/if}
									{#if activePage.rotation !== 0}
										<span class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-slate-600 tabular-nums">
											{activePage.rotation}°
										</span>
									{/if}
								{/if}

								{#if viewMode === 'crop'}
									<div class="ml-1 flex items-center gap-1">
										<button
											type="button"
											onclick={() => rotatePageById(activePage.id, -90)}
											title="Rotate 90° counter-clockwise"
											class="cursor-pointer rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
										>
											↺ 90°
										</button>
										<button
											type="button"
											onclick={() => rotatePageById(activePage.id, 90)}
											title="Rotate 90° clockwise"
											class="cursor-pointer rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
										>
											↻ 90°
										</button>
									</div>
								{/if}
							</div>

							{#if viewMode === 'crop'}
								<button
									type="button"
									onclick={goToEnhanced}
									class="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
								>
									<span>Enhanced Preview</span>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2.2"
										stroke-linecap="round"
										stroke-linejoin="round"
										class="h-3.5 w-3.5"
										aria-hidden="true"
									>
										<path d="M5 12h14" />
										<path d="m12 5 7 7-7 7" />
									</svg>
								</button>
							{:else}
								<div class="flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										onclick={() => rotatePageById(activePage.id, -90)}
										title="Rotate 90° counter-clockwise"
										class="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
									>
										↺ 90°
									</button>
									<button
										type="button"
										onclick={() => rotatePageById(activePage.id, 90)}
										title="Rotate 90° clockwise"
										class="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
									>
										↻ 90°
									</button>
								</div>
							{/if}
						</div>
					</section>
				</div>

				<!-- Right Column: Controls & Export Cards -->
				<div class="space-y-4 lg:col-span-5">
					<!-- Geometry & Filter Controls Card (Synced with Step 1 & Step 2) -->
					<section class="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
						<div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
							<div class="inline-flex rounded-xl bg-slate-100 p-1">
								<button
									type="button"
									onclick={() => (controlTab = 'page')}
									class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition {controlTab ===
									'page'
										? 'bg-white text-slate-900 shadow-xs'
										: 'text-slate-600 hover:text-slate-900'}"
								>
									<span
										class="inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold {controlTab ===
										'page'
											? 'bg-indigo-100 text-indigo-700'
											: 'bg-slate-200/80 text-slate-500'}"
									>
										1
									</span>
									<span>Page &amp; Geometry</span>
								</button>
								<button
									type="button"
									onclick={() => {
										if (viewMode === 'crop') {
											goToEnhanced();
										} else {
											controlTab = 'filter';
										}
									}}
									class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition {controlTab ===
									'filter'
										? 'bg-white text-slate-900 shadow-xs'
										: 'text-slate-600 hover:text-slate-900'}"
								>
									<span
										class="inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold {controlTab ===
										'filter'
											? 'bg-indigo-100 text-indigo-700'
											: 'bg-slate-200/80 text-slate-500'}"
									>
										2
									</span>
									<span>Scan Filter</span>
									{#if filterModified}
										<span class="h-1.5 w-1.5 rounded-full bg-indigo-600" aria-hidden="true"></span>
									{/if}
								</button>
							</div>

							{#if controlTab === 'filter' && slidersModified}
								<button
									type="button"
									onclick={resetCurrentFilter}
									class="cursor-pointer text-[11px] font-semibold text-indigo-600 hover:underline"
								>
									Reset sliders
								</button>
							{/if}
						</div>

						<div class="pt-4">
							{#if controlTab === 'page'}
								<div class="space-y-4">
									<div>
										<p class="text-xs font-semibold text-slate-800">Page Type</p>
										<p class="mt-0.5 mb-2 text-[11px] text-slate-500">
											Choose how this page should be scaled, split, or paired on PDF export.
										</p>
										<div class="grid grid-cols-2 gap-1.5">
											{#each PAGE_ROLES as r (r.id)}
												<button
													type="button"
													aria-pressed={activePage.role === r.id}
													onclick={() => setPageRole(r.id)}
													class="cursor-pointer rounded-xl border px-3 py-2 text-xs font-semibold transition {activePage.role ===
													r.id
														? 'border-indigo-600 bg-indigo-50 text-indigo-700'
														: 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}"
												>
													{r.label}
												</button>
											{/each}
										</div>
									</div>

									<label for="aspect-lock" class="block text-xs font-medium text-slate-700">
										Crop Aspect Ratio
										<select
											id="aspect-lock"
											value={activePage.aspectLock}
											onchange={(e) => setAspectLock(e.currentTarget.value as AspectLock)}
											class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
										>
											<option value="auto">Auto (From Selected Corners)</option>
											<option value="a4">A4 (210 × 297 mm)</option>
											<option value="f4">F4 / Folio (215 × 330 mm)</option>
											<option value="letter">Letter (215.9 × 279.4 mm)</option>
											<option value="id-card">ID Card / KTP (85.6 × 53.98 mm)</option>
											<option value="square">Square (1 : 1)</option>
										</select>
									</label>

									{#if activePage.role === 'book'}
										<div class="rounded-xl border border-amber-200 bg-amber-50/80 p-3">
											<label for="book-overlap" class="block text-[11px] text-amber-900">
												<span class="flex justify-between font-semibold">
													<span>Spine Gutter Overlap</span>
													<span class="font-mono tabular-nums">
														{Math.round(activePage.bookOverlap * 100)}%
													</span>
												</span>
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
															bookOverlap: Number(e.currentTarget.value)
														}))}
													class="mt-1.5 w-full accent-amber-600"
												/>
											</label>
											<p class="mt-1 text-[10px] leading-relaxed text-amber-800">
												Splits down the center on PDF/ZIP export and balances lighting on each half.
											</p>
										</div>
									{/if}
								</div>
							{:else}
								<div class="space-y-4">
									<!-- Preset Cards Grid -->
									<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
										{#each FILTER_ORDER as mode (mode)}
											{const info = FILTER_PRESETS[mode]}
											<button
												type="button"
												title={info.description}
												onclick={() => {
													selectFilterPreset(mode);
													if (viewMode === 'crop') goToEnhanced();
												}}
												class="cursor-pointer rounded-xl border px-3 py-2 text-left transition {activePage.filters.mode ===
												mode
													? 'border-indigo-500 bg-indigo-50/80 ring-1 ring-indigo-500/20'
													: 'border-slate-200 bg-slate-50/50 hover:border-slate-300 hover:bg-slate-50'}"
											>
												<p class="text-xs font-semibold text-slate-900">{info.label}</p>
												<p class="mt-0.5 text-[10px] text-slate-500">{FILTER_HINTS[mode]}</p>
											</button>
										{/each}
									</div>

									<p class="text-[11px] leading-relaxed text-slate-500">
										{FILTER_PRESETS[activePage.filters.mode].description}
									</p>

									<!-- Fine Adjustment Sliders -->
									<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
										{#if activePage.filters.mode !== 'original'}
											<label
												for="f-shadow"
												class="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-[11px] text-slate-600"
											>
												<span class="flex justify-between font-medium">
													<span>Shadow Removal</span>
													<span class="font-mono text-slate-900 tabular-nums">
														{activePage.filters.shadowStrength}%
													</span>
												</span>
												<input
													id="f-shadow"
													type="range"
													min="0"
													max="100"
													step="1"
													value={activePage.filters.shadowStrength}
													oninput={(e) =>
														updateFilterField('shadowStrength', Number(e.currentTarget.value))}
													class="mt-1.5 w-full accent-indigo-600"
												/>
											</label>
										{/if}

										{#if activePage.filters.mode === 'bw' || activePage.filters.mode === 'receipt'}
											<label
												for="f-bw"
												class="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-[11px] text-slate-600"
											>
												<span class="flex justify-between font-medium">
													<span>B&amp;W Cleanliness</span>
													<span class="font-mono text-slate-900 tabular-nums">
														{activePage.filters.bwSensitivity}%
													</span>
												</span>
												<input
													id="f-bw"
													type="range"
													min="0"
													max="100"
													step="1"
													value={activePage.filters.bwSensitivity}
													oninput={(e) =>
														updateFilterField('bwSensitivity', Number(e.currentTarget.value))}
													class="mt-1.5 w-full accent-indigo-600"
												/>
											</label>
										{/if}

										<label
											for="f-bright"
											class="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-[11px] text-slate-600"
										>
											<span class="flex justify-between font-medium">
												<span>Brightness</span>
												<span class="font-mono text-slate-900 tabular-nums">
													{activePage.filters.brightness}
												</span>
											</span>
											<input
												id="f-bright"
												type="range"
												min="-60"
												max="60"
												step="1"
												value={activePage.filters.brightness}
												oninput={(e) =>
													updateFilterField('brightness', Number(e.currentTarget.value))}
												class="mt-1.5 w-full accent-indigo-600"
											/>
										</label>

										<label
											for="f-contrast"
											class="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-[11px] text-slate-600"
										>
											<span class="flex justify-between font-medium">
												<span>Contrast</span>
												<span class="font-mono text-slate-900 tabular-nums">
													{activePage.filters.contrast}
												</span>
											</span>
											<input
												id="f-contrast"
												type="range"
												min="-60"
												max="80"
												step="1"
												value={activePage.filters.contrast}
												oninput={(e) =>
													updateFilterField('contrast', Number(e.currentTarget.value))}
												class="mt-1.5 w-full accent-indigo-600"
											/>
										</label>

										{#if activePage.filters.mode !== 'bw' && activePage.filters.mode !== 'receipt'}
											<label
												for="f-sharp"
												class="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-[11px] text-slate-600"
											>
												<span class="flex justify-between font-medium">
													<span>Sharpness</span>
													<span class="font-mono text-slate-900 tabular-nums">
														{activePage.filters.sharpness}%
													</span>
												</span>
												<input
													id="f-sharp"
													type="range"
													min="0"
													max="100"
													step="1"
													value={activePage.filters.sharpness}
													oninput={(e) =>
														updateFilterField('sharpness', Number(e.currentTarget.value))}
													class="mt-1.5 w-full accent-indigo-600"
												/>
											</label>
										{/if}
									</div>
								</div>
							{/if}
						</div>
					</section>

					<!-- Export & Watermark Card -->
					<section class="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div>
								<h2 class="text-xs font-bold tracking-wide text-slate-600 uppercase">Export</h2>
								<p class="text-[11px] text-slate-500">
									{pages.length > 1
										? `Export all ${pages.length} pages as PDF or ZIP, or save the active page`
										: `Download ${activePage.name}`}
								</p>
							</div>
						</div>

						<!-- Verification Watermark Toggle -->
						<div class="mt-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
							<label class="flex cursor-pointer items-center justify-between gap-2">
								<span class="text-xs font-semibold text-slate-800">Verification Watermark</span>
								<input
									type="checkbox"
									checked={exportSettings.watermark.enabled}
									onchange={(e) => {
										const checked = e.currentTarget.checked;
										exportSettings = {
											...exportSettings,
											watermark: {
												...exportSettings.watermark,
												enabled: checked
											}
										};
										if (checked && viewMode !== 'enhanced') goToEnhanced();
									}}
									class="h-4 w-4 rounded accent-indigo-600"
								/>
							</label>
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
												text: e.currentTarget.value
											}
										};
									}}
									class="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								/>
								<button
									type="button"
									onclick={() => (exportOpen = true)}
									class="mt-1.5 cursor-pointer text-[11px] font-semibold text-indigo-600 hover:underline"
								>
									Customize opacity, angle &amp; layout →
								</button>
							{/if}
						</div>

						<!-- Primary Export Actions -->
						<div class="mt-3 flex flex-wrap gap-2">
							<button
								type="button"
								onclick={() => (exportOpen = true)}
								class="cursor-pointer rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
							>
								Export PDF / ZIP ({pages.length})
							</button>
							<button
								type="button"
								disabled={singleDownloading}
								onclick={() => void downloadActiveSingle('jpg')}
								class="cursor-pointer rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
							>
								{singleDownloading ? 'Saving...' : 'Save .JPG'}
							</button>
							<button
								type="button"
								disabled={singleDownloading}
								onclick={() => void downloadActiveSingle('png')}
								class="cursor-pointer rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-40"
							>
								Save .PNG
							</button>
						</div>
					</section>
				</div>
			</div>
		</div>
	{/if}
</div>

<!-- Floating Status Toast -->
{#if statusToast}
	<div
		role="status"
		aria-live="polite"
		class="fixed right-4 bottom-4 z-40 flex max-w-sm items-center gap-3 rounded-xl border bg-white px-4 py-3 text-xs font-medium text-slate-800 shadow-lg ring-1 ring-slate-900/5 {statusToast.kind ===
		'warning'
			? 'border-amber-200'
			: statusToast.kind === 'info'
				? 'border-indigo-200'
				: 'border-emerald-200'}"
	>
		<span
			class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold {statusToast.kind ===
			'warning'
				? 'bg-amber-100 text-amber-700'
				: statusToast.kind === 'info'
					? 'bg-indigo-100 text-indigo-700'
					: 'bg-emerald-100 text-emerald-700'}"
		>
			{statusToast.kind === 'warning' ? '!' : statusToast.kind === 'info' ? 'i' : '✓'}
		</span>
		<span class="flex-1 leading-snug">{statusToast.message}</span>
		<button
			type="button"
			onclick={dismissToast}
			aria-label="Dismiss notification"
			class="shrink-0 cursor-pointer text-slate-400 hover:text-slate-700"
		>
			✕
		</button>
	</div>
{/if}

<!-- Clear Workspace Modal -->
{#if showClearModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel clear"
			onclick={() => (showClearModal = false)}
			class="fixed inset-0 cursor-default bg-slate-900/50 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="clear-modal-title"
			class="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
		>
			<div class="flex items-start gap-3">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-5 w-5"
						aria-hidden="true"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				</div>
				<div>
					<h2 id="clear-modal-title" class="text-base font-bold text-slate-900">
						Remove all {pages.length} scanned page{pages.length === 1 ? '' : 's'}?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-600">
						All images live strictly in browser memory and cannot be recovered after clearing.
						Export your scans first if you still need them.
					</p>
				</div>
			</div>

			<div class="mt-5 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (showClearModal = false)}
					class="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
				>
					Cancel
				</button>
				<button
					type="button"
					onclick={executeClearAll}
					class="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
				>
					Clear All
				</button>
			</div>
		</div>
	</div>
{/if}

<!-- Leave Confirmation Modal -->
{#if showLeaveModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel navigation"
			onclick={cancelLeave}
			class="fixed inset-0 cursor-default bg-slate-900/50 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="leave-modal-title"
			class="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
		>
			<div class="flex items-start gap-3">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-5 w-5"
						aria-hidden="true"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				</div>
				<div>
					<h2 id="leave-modal-title" class="text-base font-bold text-slate-900">
						Leave scanner workspace and discard pages?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-600">
						All scanned images live strictly in browser memory. Export your PDF or ZIP before
						leaving this page.
					</p>
				</div>
			</div>

			<div class="mt-5 flex justify-end gap-2">
				<button
					type="button"
					onclick={cancelLeave}
					class="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
				>
					Stay Here
				</button>
				<button
					type="button"
					onclick={() => void confirmLeave()}
					class="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
				>
					Leave &amp; Clear
				</button>
			</div>
		</div>
	</div>
{/if}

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
