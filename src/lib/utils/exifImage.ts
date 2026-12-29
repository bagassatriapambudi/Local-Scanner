export interface LoadedScanImage {
	previewUrl: string;
	previewWidth: number;
	previewHeight: number;
	masterBlob: Blob;
	masterWidth: number;
	masterHeight: number;
	/** Raw RGBA preview buffer ready to be cloned into the worker for auto-detect */
	previewImageData: ImageData;
}

const PREVIEW_MAX_SIDE = 1300;
const MASTER_MAX_SIDE = 2400;

function fitWithin(width: number, height: number, maxSide: number): { w: number; h: number } {
	const longest = Math.max(width, height);
	if (longest <= maxSide) return { w: width, h: height };
	const scale = maxSide / longest;
	return {
		w: Math.max(16, Math.round(width * scale)),
		h: Math.max(16, Math.round(height * scale))
	};
}

function canvasToBlob(
	canvas: HTMLCanvasElement,
	mime = 'image/jpeg',
	quality = 0.92
): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => {
				if (blob) resolve(blob);
				else reject(new Error('Failed to encode image canvas to Blob.'));
			},
			mime,
			quality
		);
	});
}

async function decodeUprightBitmap(source: Blob): Promise<{
	width: number;
	height: number;
	draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
	close: () => void;
}> {
	if (typeof createImageBitmap === 'function') {
		try {
			const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
			return {
				width: bitmap.width,
				height: bitmap.height,
				draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
				close: () => bitmap.close()
			};
		} catch {
			try {
				const bitmap = await createImageBitmap(source);
				return {
					width: bitmap.width,
					height: bitmap.height,
					draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
					close: () => bitmap.close()
				};
			} catch {
				// Fall through to HTMLImageElement decoder
			}
		}
	}

	const url = URL.createObjectURL(source);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error('Could not decode image file.'));
			el.src = url;
		});
		return {
			width: img.naturalWidth,
			height: img.naturalHeight,
			draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
			close: () => URL.revokeObjectURL(url)
		};
	} catch (err) {
		URL.revokeObjectURL(url);
		throw err;
	}
}

/**
 * Decode an uploaded/captured image upright (EXIF-normalized) and generate:
 * - Preview proxy (<= 1300px) for fast live UI & auto-detection
 * - Working master JPEG (<= 2400px) for crisp Web Worker PDF/ZIP exports
 */
export async function loadScanImageFile(file: File | Blob): Promise<LoadedScanImage> {
	const decoded = await decodeUprightBitmap(file);
	try {
		if (decoded.width < 16 || decoded.height < 16) {
			throw new Error('Image is too small to scan (minimum 16 × 16 px).');
		}

		const previewDims = fitWithin(decoded.width, decoded.height, PREVIEW_MAX_SIDE);
		const masterDims = fitWithin(decoded.width, decoded.height, MASTER_MAX_SIDE);

		// Render master canvas first (best downsampling source for preview)
		const masterCanvas = document.createElement('canvas');
		masterCanvas.width = masterDims.w;
		masterCanvas.height = masterDims.h;
		const mCtx = masterCanvas.getContext('2d', { willReadFrequently: false });
		if (!mCtx) throw new Error('Canvas 2D context is unavailable.');
		mCtx.fillStyle = '#ffffff';
		mCtx.fillRect(0, 0, masterDims.w, masterDims.h);
		mCtx.imageSmoothingEnabled = true;
		mCtx.imageSmoothingQuality = 'high';
		decoded.draw(mCtx, masterDims.w, masterDims.h);

		const masterBlob = await canvasToBlob(masterCanvas, 'image/jpeg', 0.93);

		// Render preview canvas from master canvas
		const previewCanvas = document.createElement('canvas');
		previewCanvas.width = previewDims.w;
		previewCanvas.height = previewDims.h;
		const pCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
		if (!pCtx) throw new Error('Canvas 2D context is unavailable.');
		pCtx.fillStyle = '#ffffff';
		pCtx.fillRect(0, 0, previewDims.w, previewDims.h);
		pCtx.imageSmoothingEnabled = true;
		pCtx.imageSmoothingQuality = 'high';
		pCtx.drawImage(masterCanvas, 0, 0, previewDims.w, previewDims.h);

		const previewImageData = pCtx.getImageData(0, 0, previewDims.w, previewDims.h);
		const previewBlob = await canvasToBlob(previewCanvas, 'image/jpeg', 0.9);
		const previewUrl = URL.createObjectURL(previewBlob);

		return {
			previewUrl,
			previewWidth: previewDims.w,
			previewHeight: previewDims.h,
			masterBlob,
			masterWidth: masterDims.w,
			masterHeight: masterDims.h,
			previewImageData
		};
	} finally {
		decoded.close();
	}
}

/** Decode a Blob/URL back into RGBA ImageData on the main thread */
export async function urlToImageData(url: string): Promise<ImageData> {
	const resp = await fetch(url);
	const blob = await resp.blob();
	const decoded = await decodeUprightBitmap(blob);
	try {
		const canvas = document.createElement('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error('Canvas 2D context is unavailable.');
		ctx.drawImage(
			await createImageBitmap(blob).catch(() => {
				throw new Error('Failed to decode preview bitmap.');
			}),
			0,
			0
		);
		return ctx.getImageData(0, 0, decoded.width, decoded.height);
	} catch {
		// Safe fallback using decoded.draw
		const canvas = document.createElement('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error('Canvas 2D context is unavailable.');
		decoded.draw(ctx, decoded.width, decoded.height);
		return ctx.getImageData(0, 0, decoded.width, decoded.height);
	} finally {
		decoded.close();
	}
}

/** Convert ImageData directly into a Blob + ObjectURL (for displaying cached worker outputs) */
export async function imageDataToBlob(
	imageData: ImageData,
	mime = 'image/jpeg',
	quality = 0.85
): Promise<Blob> {
	const canvas = document.createElement('canvas');
	canvas.width = imageData.width;
	canvas.height = imageData.height;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Canvas 2D context is unavailable.');
	ctx.putImageData(imageData, 0, 0);
	return canvasToBlob(canvas, mime, quality);
}

/** Decode preview URL directly into RGBA ImageData without extra Bitmap allocation */
export async function readPreviewImageData(previewUrl: string): Promise<ImageData> {
	const resp = await fetch(previewUrl);
	const blob = await resp.blob();
	const decoded = await decodeUprightBitmap(blob);
	try {
		const canvas = document.createElement('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error('Canvas 2D context is unavailable.');
		decoded.draw(ctx, decoded.width, decoded.height);
		return ctx.getImageData(0, 0, decoded.width, decoded.height);
	} finally {
		decoded.close();
	}
}

export function formatBytes(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeBaseFilename(name: string): string {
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

