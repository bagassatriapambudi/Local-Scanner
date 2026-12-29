import type { FilterSettings, WatermarkSettings } from '../types/scanner';

interface BackgroundGrid {
	cols: number;
	rows: number;
	r: Float32Array;
	g: Float32Array;
	b: Float32Array;
}

/**
 * Estimate smooth paper illumination background using the 90th-percentile
 * brightest pixel inside each coarse tile (prevents dark paragraphs from causing
 * bright halos around text). Also naturally white-balances warm indoor lamps.
 */
function estimateBackgroundGrid(src: ImageData): BackgroundGrid {
	const w = src.width;
	const h = src.height;
	const data = src.data;

	const cols = Math.max(8, Math.min(48, Math.round(w / 32)));
	const rows = Math.max(8, Math.min(48, Math.round(h / 32)));
	const cellW = w / cols;
	const cellH = h / rows;

	const rGrid = new Float32Array(cols * rows);
	const gGrid = new Float32Array(cols * rows);
	const bGrid = new Float32Array(cols * rows);

	for (let gy = 0; gy < rows; gy++) {
		const y0 = Math.floor(gy * cellH);
		const y1 = Math.min(h, Math.ceil((gy + 1) * cellH));
		const stepY = Math.max(1, Math.floor((y1 - y0) / 8));

		for (let gx = 0; gx < cols; gx++) {
			const x0 = Math.floor(gx * cellW);
			const x1 = Math.min(w, Math.ceil((gx + 1) * cellW));
			const stepX = Math.max(1, Math.floor((x1 - x0) / 8));

			const samples: { l: number; r: number; g: number; b: number }[] = [];
			for (let y = y0; y < y1; y += stepY) {
				const rowOff = y * w;
				for (let x = x0; x < x1; x += stepX) {
					const idx = (rowOff + x) * 4;
					const rv = data[idx];
					const gv = data[idx + 1];
					const bv = data[idx + 2];
					samples.push({ l: 0.299 * rv + 0.587 * gv + 0.114 * bv, r: rv, g: gv, b: bv });
				}
			}

			samples.sort((a, b) => a.l - b.l);
			const pick = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))];
			const gi = gy * cols + gx;
			rGrid[gi] = Math.max(40, pick.r);
			gGrid[gi] = Math.max(40, pick.g);
			bGrid[gi] = Math.max(40, pick.b);
		}
	}

	const blurPass = (grid: Float32Array, radius: number): Float32Array => {
		const tmp = new Float32Array(cols * rows);
		const out = new Float32Array(cols * rows);

		for (let y = 0; y < rows; y++) {
			const off = y * cols;
			for (let x = 0; x < cols; x++) {
				let sum = 0;
				let count = 0;
				const xa = Math.max(0, x - radius);
				const xb = Math.min(cols - 1, x + radius);
				for (let k = xa; k <= xb; k++) {
					sum += grid[off + k];
					count++;
				}
				tmp[off + x] = sum / count;
			}
		}

		for (let y = 0; y < rows; y++) {
			const ya = Math.max(0, y - radius);
			const yb = Math.min(rows - 1, y + radius);
			for (let x = 0; x < cols; x++) {
				let sum = 0;
				let count = 0;
				for (let k = ya; k <= yb; k++) {
					sum += tmp[k * cols + x];
					count++;
				}
				out[y * cols + x] = sum / count;
			}
		}

		return out;
	};

	// Two blur passes approximate a wide Gaussian illumination surface
	const rSmooth = blurPass(blurPass(rGrid, 2), 2);
	const gSmooth = blurPass(blurPass(gGrid, 2), 2);
	const bSmooth = blurPass(blurPass(bGrid, 2), 2);

	return { cols, rows, r: rSmooth, g: gSmooth, b: bSmooth };
}

function sampleBg(grid: BackgroundGrid, gx: number, gy: number): [number, number, number] {
	const x0 = Math.max(0, Math.min(grid.cols - 1, gx | 0));
	const y0 = Math.max(0, Math.min(grid.rows - 1, gy | 0));
	const x1 = Math.min(grid.cols - 1, x0 + 1);
	const y1 = Math.min(grid.rows - 1, y0 + 1);
	const fx = Math.max(0, Math.min(1, gx - x0));
	const fy = Math.max(0, Math.min(1, gy - y0));

	const w00 = (1 - fx) * (1 - fy);
	const w10 = fx * (1 - fy);
	const w01 = (1 - fx) * fy;
	const w11 = fx * fy;

	const i00 = y0 * grid.cols + x0;
	const i10 = y0 * grid.cols + x1;
	const i01 = y1 * grid.cols + x0;
	const i11 = y1 * grid.cols + x1;

	return [
		grid.r[i00] * w00 + grid.r[i10] * w10 + grid.r[i01] * w01 + grid.r[i11] * w11,
		grid.g[i00] * w00 + grid.g[i10] * w10 + grid.g[i01] * w01 + grid.g[i11] * w11,
		grid.b[i00] * w00 + grid.b[i10] * w10 + grid.b[i01] * w01 + grid.b[i11] * w11
	];
}

function applyShadowNormalization(
	data: Uint8ClampedArray,
	src: ImageData,
	strength: number,
	targetWhite = 250
): void {
	const k = Math.max(0, Math.min(1, strength / 100));
	if (k <= 0.005) return;

	const w = src.width;
	const h = src.height;
	const bg = estimateBackgroundGrid(src);
	const scaleX = (bg.cols - 1) / Math.max(1, w - 1);
	const scaleY = (bg.rows - 1) / Math.max(1, h - 1);

	for (let y = 0; y < h; y++) {
		const gy = y * scaleY;
		let idx = y * w * 4;
		for (let x = 0; x < w; x++) {
			const [br, bgG, bb] = sampleBg(bg, x * scaleX, gy);
			const bgLum = 0.299 * br + 0.587 * bgG + 0.114 * bb;
			// Fade normalization gently on very dark borders/backgrounds to avoid noisy static
			const localK = bgLum < 68 ? k * ((bgLum / 68) * 0.5) : k;

			const nr = (data[idx] / Math.max(36, br)) * targetWhite;
			const ng = (data[idx + 1] / Math.max(36, bgG)) * targetWhite;
			const nb = (data[idx + 2] / Math.max(36, bb)) * targetWhite;

			data[idx] = data[idx] * (1 - localK) + nr * localK;
			data[idx + 1] = data[idx + 1] * (1 - localK) + ng * localK;
			data[idx + 2] = data[idx + 2] * (1 - localK) + nb * localK;
			idx += 4;
		}
	}
}

/** Auto levels stretch based on sampled luminance percentiles */
function applyLevelsStretch(
	data: Uint8ClampedArray,
	lowPct: number,
	highPct: number,
	satBoost: number
): void {
	const hist = new Uint32Array(256);
	const pixelCount = data.length >> 2;
	const step = Math.max(1, Math.floor(pixelCount / 60000));
	let sampled = 0;

	for (let i = 0; i < data.length; i += 4 * step) {
		const l = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
		hist[Math.max(0, Math.min(255, l))]++;
		sampled++;
	}

	const lowTarget = sampled * lowPct;
	const highTarget = sampled * highPct;
	let acc = 0;
	let lo = 0;
	let hi = 255;

	for (let v = 0; v < 256; v++) {
		acc += hist[v];
		if (acc >= lowTarget) {
			lo = v;
			break;
		}
	}

	acc = 0;
	for (let v = 0; v < 256; v++) {
		acc += hist[v];
		if (acc >= highTarget) {
			hi = v;
			break;
		}
	}

	// Keep conservative bounds so blank pages don't amplify sensor noise
	lo = Math.min(lo, 78);
	hi = Math.max(hi, lo + 48, 175);
	const scale = 255 / (hi - lo);

	for (let i = 0; i < data.length; i += 4) {
		let r = (data[i] - lo) * scale;
		let g = (data[i + 1] - lo) * scale;
		let b = (data[i + 2] - lo) * scale;

		if (satBoost !== 1) {
			const lum = 0.299 * r + 0.587 * g + 0.114 * b;
			r = lum + (r - lum) * satBoost;
			g = lum + (g - lum) * satBoost;
			b = lum + (b - lum) * satBoost;
		}

		data[i] = r;
		data[i + 1] = g;
		data[i + 2] = b;
	}
}

function applyBrightnessContrast(
	data: Uint8ClampedArray,
	brightness: number,
	contrast: number
): void {
	if (brightness === 0 && contrast === 0) return;
	const b = (brightness / 100) * 90;
	const c = (contrast / 100) * 140;
	const factor = (259 * (c + 255)) / (255 * (259 - c));

	for (let i = 0; i < data.length; i += 4) {
		data[i] = factor * (data[i] + b - 128) + 128;
		data[i + 1] = factor * (data[i + 1] + b - 128) + 128;
		data[i + 2] = factor * (data[i + 2] + b - 128) + 128;
	}
}

function toGrayscaleInPlace(data: Uint8ClampedArray): void {
	for (let i = 0; i < data.length; i += 4) {
		const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
		data[i] = lum;
		data[i + 1] = lum;
		data[i + 2] = lum;
	}
}

/** O(1)-per-pixel Bradley–Roth adaptive thresholding via integral image */
function applyAdaptiveThreshold(
	data: Uint8ClampedArray,
	w: number,
	h: number,
	sensitivity: number,
	windowDivisor = 26
): void {
	const stride = w + 1;
	const integral = new Float64Array(stride * (h + 1));

	for (let y = 0; y < h; y++) {
		let rowSum = 0;
		const srcRow = y * w * 4;
		const intRow = (y + 1) * stride;
		const prevRow = y * stride;
		for (let x = 0; x < w; x++) {
			const idx = srcRow + x * 4;
			const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
			rowSum += lum;
			integral[intRow + x + 1] = integral[prevRow + x + 1] + rowSum;
		}
	}

	const radius = Math.max(8, Math.round(Math.min(w, h) / windowDivisor));
	// sensitivity 0..100 -> t in 0.04..0.24 (higher t drops more faint background noise)
	const t = 0.04 + (Math.max(0, Math.min(100, sensitivity)) / 100) * 0.2;
	const factor = 1 - t;

	for (let y = 0; y < h; y++) {
		const y1 = Math.max(0, y - radius);
		const y2 = Math.min(h - 1, y + radius);
		const top = y1 * stride;
		const bot = (y2 + 1) * stride;
		const rowOff = y * w * 4;

		for (let x = 0; x < w; x++) {
			const x1 = Math.max(0, x - radius);
			const x2 = Math.min(w - 1, x + radius);
			const count = (x2 - x1 + 1) * (y2 - y1 + 1);
			const sum =
				integral[bot + x2 + 1] - integral[top + x2 + 1] - integral[bot + x1] + integral[top + x1];
			const mean = sum / count;

			const idx = rowOff + x * 4;
			const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
			// Small absolute floor prevents flat pure-black areas from turning pure white
			const val = lum < mean * factor && mean > 24 ? 0 : 255;

			data[idx] = val;
			data[idx + 1] = val;
			data[idx + 2] = val;
		}
	}
}

function applyUnsharpMask(data: Uint8ClampedArray, w: number, h: number, sharpness: number): void {
	const amount = Math.max(0, Math.min(100, sharpness)) / 100;
	if (amount <= 0.02 || w < 4 || h < 4) return;

	const gain = amount * 1.15;
	const snap = new Uint8ClampedArray(data);
	const rowStride = w * 4;

	for (let y = 1; y < h - 1; y++) {
		const prev = (y - 1) * rowStride;
		const curr = y * rowStride;
		const next = (y + 1) * rowStride;

		for (let x = 1; x < w - 1; x++) {
			const i = curr + x * 4;
			for (let c = 0; c < 3; c++) {
				const center = snap[i + c];
				const blur =
					(snap[prev + x * 4 + c] +
						snap[next + x * 4 + c] +
						snap[i - 4 + c] +
						snap[i + 4 + c] +
						center * 2) /
					6;
				data[i + c] = center + (center - blur) * gain;
			}
		}
	}
}

/**
 * Apply the full LocalScanner document enhancement pipeline (pure TypeScript,
 * zero DOM dependency — safe for Web Workers).
 */
export function applyDocumentFilter(src: ImageData, settings: FilterSettings): ImageData {
	const out = new Uint8ClampedArray(src.data);
	const w = src.width;
	const h = src.height;

	switch (settings.mode) {
		case 'original':
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyUnsharpMask(out, w, h, settings.sharpness);
			break;

		case 'magic':
			applyShadowNormalization(out, src, settings.shadowStrength, 252);
			applyLevelsStretch(out, 0.015, 0.9, 1.24);
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyUnsharpMask(out, w, h, settings.sharpness);
			break;

		case 'color':
			applyShadowNormalization(out, src, settings.shadowStrength, 248);
			applyLevelsStretch(out, 0.008, 0.96, 1.08);
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyUnsharpMask(out, w, h, settings.sharpness);
			break;

		case 'grayscale':
			applyShadowNormalization(out, src, settings.shadowStrength, 252);
			toGrayscaleInPlace(out);
			applyLevelsStretch(out, 0.02, 0.89, 1);
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyUnsharpMask(out, w, h, settings.sharpness);
			break;

		case 'bw':
			applyShadowNormalization(out, src, settings.shadowStrength, 255);
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyAdaptiveThreshold(out, w, h, settings.bwSensitivity, 24);
			break;

		case 'receipt':
			applyShadowNormalization(out, src, settings.shadowStrength, 255);
			toGrayscaleInPlace(out);
			applyLevelsStretch(out, 0.025, 0.86, 1);
			applyBrightnessContrast(out, settings.brightness, settings.contrast);
			applyAdaptiveThreshold(out, w, h, settings.bwSensitivity, 32);
			break;
	}

	return new ImageData(out, w, h);
}

/**
 * Render verification watermark onto a CanvasRenderingContext2D or OffscreenCanvasRenderingContext2D.
 * Scales proportionally to image dimensions so preview and full export match visually.
 */
export function drawWatermarkOnCanvas(
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
	width: number,
	height: number,
	watermark: WatermarkSettings
): void {
	if (!watermark.enabled || !watermark.text.trim()) return;

	const text = watermark.text.trim();
	const base = Math.min(width, height);
	const fontPx = Math.max(12, Math.round(base * (0.018 + watermark.size * 0.0075)));

	ctx.save();
	ctx.globalAlpha = Math.max(0.05, Math.min(0.65, watermark.opacity));
	ctx.fillStyle = watermark.color;
	ctx.font = `700 ${fontPx}px system-ui, -apple-system, sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';

	const angleRad = (watermark.angleDeg * Math.PI) / 180;

	if (watermark.tiled) {
		const metrics = ctx.measureText(text);
		const stepX = Math.max(metrics.width + fontPx * 2.4, width * 0.36);
		const stepY = Math.max(fontPx * 4.2, height * 0.22);
		const diag = Math.hypot(width, height);

		ctx.translate(width / 2, height / 2);
		ctx.rotate(angleRad);

		for (let y = -diag; y <= diag; y += stepY) {
			const rowOffset = Math.abs(Math.round(y / stepY)) % 2 === 1 ? stepX * 0.5 : 0;
			for (let x = -diag; x <= diag; x += stepX) {
				ctx.fillText(text, x + rowOffset, y);
			}
		}
	} else {
		ctx.translate(width / 2, height / 2);
		ctx.rotate(angleRad);
		ctx.fillText(text, 0, 0);
	}

	ctx.restore();
}
