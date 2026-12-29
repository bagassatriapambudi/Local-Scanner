/// <reference lib="webworker" />

import { zipSync, type Zippable } from 'fflate';
import type {
	ExportJobPage,
	ExportSettings,
	ScanRole,
	WorkerRequest,
	WorkerResponse
} from '#lib/types/scanner.ts';
import { detectDocumentQuad } from '#lib/utils/autoDetect.ts';
import { applyDocumentFilter, drawWatermarkOnCanvas } from '#lib/utils/docFilters.ts';
import { rotateImageData, splitBookImageData, warpImageData } from '#lib/utils/homography.ts';
import { buildPdfFromJpegs, type PdfImageInput } from '#lib/utils/pdfWriter.ts';

interface PreparedExportPage {
	baseName: string;
	role: ScanRole;
	canvas: OffscreenCanvas;
	width: number;
	height: number;
}

function sanitizeFilename(name: string): string {
	const withoutExt = name.replace(/\.[^.]+$/, '');
	let safe = '';
	for (let i = 0; i < withoutExt.length; i++) {
		safe += withoutExt.charCodeAt(i) <= 0x1f ? '-' : withoutExt[i];
	}
	const cleaned = safe
		.replace(/[<>:"/\\|?*]+/g, '-')
		.replace(/\s+/g, ' ')
		.trim();
	return cleaned || 'LocalScanner-Document';
}


function ensureOffscreenCanvas(): void {
	if (typeof OffscreenCanvas === 'undefined') {
		throw new Error('This browser does not support OffscreenCanvas inside Web Workers.');
	}
}

async function decodePageToImageData(page: ExportJobPage): Promise<ImageData> {
	ensureOffscreenCanvas();
	const blob = new Blob([page.buffer], { type: page.mimeType || 'image/jpeg' });
	const bitmap = await createImageBitmap(blob);
	try {
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable.');
		ctx.drawImage(bitmap, 0, 0);
		return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
	} finally {
		bitmap.close();
	}
}

function imageDataToCanvas(
	img: ImageData,
	watermark?: ExportSettings['watermark']
): OffscreenCanvas {
	const canvas = new OffscreenCanvas(img.width, img.height);
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable.');
	ctx.putImageData(img, 0, 0);
	if (watermark && watermark.enabled) {
		drawWatermarkOnCanvas(ctx, img.width, img.height, watermark);
	}
	return canvas;
}

async function encodeCanvasBytes(
	source: OffscreenCanvas,
	mime: 'image/jpeg' | 'image/png',
	quality: number,
	scale = 1
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
	let targetCanvas = source;
	let outW = source.width;
	let outH = source.height;

	if (scale < 0.999) {
		outW = Math.max(240, Math.round(source.width * scale));
		outH = Math.max(240, Math.round(source.height * scale));
		const scaled = new OffscreenCanvas(outW, outH);
		const ctx = scaled.getContext('2d');
		if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable.');
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, outW, outH);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(source, 0, 0, outW, outH);
		targetCanvas = scaled;
	}

	const blob = await targetCanvas.convertToBlob(
		mime === 'image/jpeg' ? { type: mime, quality } : { type: mime }
	);
	const buf = await blob.arrayBuffer();
	return { bytes: new Uint8Array(buf), width: outW, height: outH };
}

function postProgress(id: string, current: number, total: number, message: string): void {
	const msg: WorkerResponse = { type: 'export-progress', id, current, total, message };
	self.postMessage(msg);
}

async function handleExport(
	id: string,
	pages: ExportJobPage[],
	settings: ExportSettings,
	maxOutputSide: number
): Promise<void> {
	ensureOffscreenCanvas();
	if (pages.length === 0) throw new Error('No pages queued for export.');

	const prepared: PreparedExportPage[] = [];
	const total = pages.length;

	for (let i = 0; i < total; i++) {
		const page = pages[i];
		postProgress(id, i + 1, total, `Processing page ${i + 1} of ${total}...`);

		const srcImg = await decodePageToImageData(page);
		const warped = warpImageData(srcImg, page.quad, page.aspectLock, maxOutputSide, 'bilinear');
		let rotated = rotateImageData(warped, page.rotation);

		// For paired ISO ID-1 A4 layout, orient portrait-cropped cards horizontally
		if (
			(page.role === 'id-front' || page.role === 'id-back') &&
			settings.format === 'pdf' &&
			rotated.height > rotated.width
		) {
			rotated = rotateImageData(rotated, 90);
		}

		const safeName = sanitizeFilename(page.name);

		if (page.role === 'book') {
			// Split first, then filter each half separately so spine shadows level cleanly
			const [halfA, halfB] = splitBookImageData(rotated, page.bookOverlap);
			const fA = applyDocumentFilter(halfA, page.filters);
			const fB = applyDocumentFilter(halfB, page.filters);
			prepared.push({
				baseName: `${safeName}-part1`,
				role: 'document',
				canvas: imageDataToCanvas(fA, settings.watermark),
				width: fA.width,
				height: fA.height
			});
			prepared.push({
				baseName: `${safeName}-part2`,
				role: 'document',
				canvas: imageDataToCanvas(fB, settings.watermark),
				width: fB.width,
				height: fB.height
			});
		} else {
			const filtered = applyDocumentFilter(rotated, page.filters);
			prepared.push({
				baseName: safeName,
				role: page.role,
				canvas: imageDataToCanvas(filtered, settings.watermark),
				width: filtered.width,
				height: filtered.height
			});
		}
	}

	const baseOutName = sanitizeFilename(settings.filename);

	// --- ZIP Exports (JPG / PNG) ---
	if (settings.format === 'zip-jpg' || settings.format === 'zip-png') {
		const isJpg = settings.format === 'zip-jpg';
		const mime = isJpg ? 'image/jpeg' : 'image/png';
		const ext = isJpg ? 'jpg' : 'png';
		const files: Zippable = {};

		for (let i = 0; i < prepared.length; i++) {
			postProgress(
				id,
				i + 1,
				prepared.length,
				`Packaging ${ext.toUpperCase()} ${i + 1}/${prepared.length}...`
			);
			const encoded = await encodeCanvasBytes(prepared[i].canvas, mime, settings.jpegQuality, 1);
			const idxLabel = String(i + 1).padStart(2, '0');
			const roleSuffix =
				prepared[i].role === 'id-front' ? '-front' : prepared[i].role === 'id-back' ? '-back' : '';
			const entryName = `${idxLabel}-${prepared[i].baseName}${roleSuffix}.${ext}`;
			files[entryName] = [encoded.bytes, { level: 0 }];
		}

		const zipBytes = zipSync(files, { level: 0 });
		const outBuffer = zipBytes.buffer.slice(
			zipBytes.byteOffset,
			zipBytes.byteOffset + zipBytes.byteLength
		);

		const res: WorkerResponse = {
			type: 'export-result',
			id,
			buffer: outBuffer,
			mimeType: 'application/zip',
			filename: `${baseOutName}.zip`,
			pageCount: prepared.length,
			usedQuality: settings.jpegQuality
		};
		self.postMessage(res, [outBuffer]);
		return;
	}

	// --- PDF Export with optional Target Max Size (KB) loop ---
	const buildAt = async (quality: number, scale: number) => {
		const pdfInputs: PdfImageInput[] = [];
		for (const item of prepared) {
			const encoded = await encodeCanvasBytes(item.canvas, 'image/jpeg', quality, scale);
			pdfInputs.push({
				jpegBytes: encoded.bytes,
				width: encoded.width,
				height: encoded.height,
				role: item.role,
				label: item.baseName
			});
		}
		return buildPdfFromJpegs(pdfInputs, {
			paper: settings.paper,
			orientation: settings.orientation,
			marginMm: settings.marginMm,
			idCardLayout: settings.idCardLayout,
			pageNumbers: settings.pageNumbers,
			title: baseOutName
		});
	};

	postProgress(id, prepared.length, prepared.length, 'Building PDF document...');
	let usedQuality = settings.jpegQuality;
	let bestPdf = await buildAt(usedQuality, 1);
	let warning: string | undefined;

	if (settings.targetMaxKb && settings.targetMaxKb > 0) {
		const targetBytes = settings.targetMaxKb * 1024;
		if (bestPdf.bytes.byteLength > targetBytes) {
			const attempts: { q: number; scale: number }[] = [
				{ q: 0.74, scale: 1 },
				{ q: 0.64, scale: 1 },
				{ q: 0.54, scale: 1 },
				{ q: 0.46, scale: 1 },
				{ q: 0.52, scale: 0.8 },
				{ q: 0.48, scale: 0.66 },
				{ q: 0.44, scale: 0.54 },
				{ q: 0.4, scale: 0.44 },
				{ q: 0.36, scale: 0.34 }
			].filter((a) => a.scale < 1 || a.q < settings.jpegQuality);

			let fitted = false;
			for (let k = 0; k < attempts.length; k++) {
				const step = attempts[k];
				postProgress(
					id,
					prepared.length,
					prepared.length,
					`Optimizing size (${Math.round(bestPdf.bytes.byteLength / 1024)} KB → ≤${settings.targetMaxKb} KB)...`
				);
				const nextPdf = await buildAt(step.q, step.scale);
				bestPdf = nextPdf;
				usedQuality = step.q;
				if (nextPdf.bytes.byteLength <= targetBytes) {
					fitted = true;
					break;
				}
			}

			if (!fitted) {
				warning = `Closest achievable PDF size is ${Math.round(bestPdf.bytes.byteLength / 1024)} KB (target was ${settings.targetMaxKb} KB).`;
			}
		}
	}

	const outBuffer = bestPdf.bytes.buffer.slice(
		bestPdf.bytes.byteOffset,
		bestPdf.bytes.byteOffset + bestPdf.bytes.byteLength
	) as ArrayBuffer;

	const res: WorkerResponse = {
		type: 'export-result',
		id,
		buffer: outBuffer,
		mimeType: 'application/pdf',
		filename: `${baseOutName}.pdf`,
		pageCount: bestPdf.pageCount,
		usedQuality,
		warning
	};
	self.postMessage(res, [outBuffer]);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
	const msg = event.data;

	try {
		if (msg.type === 'detect') {
			const pixels = new Uint8ClampedArray(msg.pixels);
			const img = new ImageData(pixels, msg.width, msg.height);
			const result = detectDocumentQuad(img);
			const res: WorkerResponse = { type: 'detect-result', id: msg.id, result };
			self.postMessage(res);
			return;
		}

		if (msg.type === 'process') {
			const pixels = new Uint8ClampedArray(msg.pixels);
			const img = new ImageData(pixels, msg.width, msg.height);
			const warped = warpImageData(img, msg.quad, msg.aspectLock, msg.maxOutputSide, 'bilinear');
			const rotated = rotateImageData(warped, msg.rotation);
			const filtered = applyDocumentFilter(rotated, msg.filters);
			const outBuffer = filtered.data.buffer.slice(
				filtered.data.byteOffset,
				filtered.data.byteOffset + filtered.data.byteLength
			);

			const res: WorkerResponse = {
				type: 'process-result',
				id: msg.id,
				width: filtered.width,
				height: filtered.height,
				pixels: outBuffer
			};
			self.postMessage(res, [outBuffer]);
			return;
		}

		if (msg.type === 'export') {
			await handleExport(msg.id, msg.pages, msg.settings, msg.maxOutputSide);
			return;
		}
	} catch (err) {
		const res: WorkerResponse = {
			type: 'error',
			id: msg.id,
			error: err instanceof Error ? err.message : 'Worker processing failed.'
		};
		self.postMessage(res);
	}
};
