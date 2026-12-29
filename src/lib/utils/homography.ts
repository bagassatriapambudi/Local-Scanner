import {
	ASPECT_RATIOS,
	type AspectLock,
	type OutputRotation,
	type Point,
	type Quad
} from '../types/scanner';

/** 3x3 row-major matrix where h[8] = 1 (normalized projective transform) */
export type Matrix3x3 = [number, number, number, number, number, number, number, number, number];

export function cloneQuad(quad: Quad): Quad {
	return [
		{ x: quad[0].x, y: quad[0].y },
		{ x: quad[1].x, y: quad[1].y },
		{ x: quad[2].x, y: quad[2].y },
		{ x: quad[3].x, y: quad[3].y }
	];
}

export function clampPoint(p: Point): Point {
	return {
		x: Math.max(0, Math.min(1, p.x)),
		y: Math.max(0, Math.min(1, p.y))
	};
}

function cross(o: Point, a: Point, b: Point): number {
	return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

export function dist(a: Point, b: Point): number {
	return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Signed shoelace area in normalized coords (positive when clockwise in screen coords +y down) */
export function quadArea(quad: Quad): number {
	let sum = 0;
	for (let i = 0; i < 4; i++) {
		const a = quad[i];
		const b = quad[(i + 1) % 4];
		sum += a.x * b.y - b.x * a.y;
	}
	return Math.abs(sum) * 0.5;
}

/** Order 4 arbitrary points clockwise starting at Top-Left: [TL, TR, BR, BL] */
export function orderQuad(points: [Point, Point, Point, Point]): Quad {
	const cx = (points[0].x + points[1].x + points[2].x + points[3].x) * 0.25;
	const cy = (points[0].y + points[1].y + points[2].y + points[3].y) * 0.25;

	const sorted = [...points].sort(
		(a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
	);

	// Rotate cyclic order so vertex closest to (0, 0) becomes TL
	let tlIdx = 0;
	let bestScore = Infinity;
	for (let i = 0; i < 4; i++) {
		const s = sorted[i].x + sorted[i].y;
		if (
			s < bestScore - 1e-6 ||
			(Math.abs(s - bestScore) <= 1e-6 && sorted[i].y < sorted[tlIdx].y)
		) {
			bestScore = s;
			tlIdx = i;
		}
	}

	return [sorted[tlIdx], sorted[(tlIdx + 1) % 4], sorted[(tlIdx + 2) % 4], sorted[(tlIdx + 3) % 4]];
}

/** Validate that quad is strictly convex, clockwise, and large enough to warp safely */
export function isValidConvexQuad(quad: Quad, minArea = 0.004): boolean {
	if (quadArea(quad) < minArea) return false;
	for (let i = 0; i < 4; i++) {
		const p0 = quad[i];
		const p1 = quad[(i + 1) % 4];
		const p2 = quad[(i + 2) % 4];
		if (cross(p0, p1, p2) <= 1e-6) return false;
	}
	return true;
}

/** Check interior angle sanity in degrees for each corner */
export function getCornerAnglesDeg(quad: Quad): [number, number, number, number] {
	const angles: number[] = [];
	for (let i = 0; i < 4; i++) {
		const prev = quad[(i + 3) % 4];
		const curr = quad[i];
		const next = quad[(i + 1) % 4];
		const v1x = prev.x - curr.x;
		const v1y = prev.y - curr.y;
		const v2x = next.x - curr.x;
		const v2y = next.y - curr.y;
		const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
		if (denom < 1e-9) {
			angles.push(0);
		} else {
			const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / denom));
			angles.push((Math.acos(cos) * 180) / Math.PI);
		}
	}
	return [angles[0], angles[1], angles[2], angles[3]];
}

/**
 * Solve 3x3 homography H mapping source 4 points -> destination 4 points
 * using Gaussian elimination with partial pivoting.
 */
export function solveHomography(
	src: [Point, Point, Point, Point],
	dst: [Point, Point, Point, Point]
): Matrix3x3 | null {
	const m: number[][] = [];

	for (let i = 0; i < 4; i++) {
		const u = src[i].x;
		const v = src[i].y;
		const x = dst[i].x;
		const y = dst[i].y;

		m.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
		m.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
	}

	const n = 8;
	for (let col = 0; col < n; col++) {
		let pivotRow = col;
		let maxVal = Math.abs(m[col][col]);
		for (let row = col + 1; row < n; row++) {
			const val = Math.abs(m[row][col]);
			if (val > maxVal) {
				maxVal = val;
				pivotRow = row;
			}
		}

		if (maxVal < 1e-12) return null;

		if (pivotRow !== col) {
			const tmp = m[col];
			m[col] = m[pivotRow];
			m[pivotRow] = tmp;
		}

		const pivot = m[col][col];
		for (let j = col; j <= n; j++) {
			m[col][j] /= pivot;
		}

		for (let row = 0; row < n; row++) {
			if (row === col) continue;
			const factor = m[row][col];
			if (factor === 0) continue;
			for (let j = col; j <= n; j++) {
				m[row][j] -= factor * m[col][j];
			}
		}
	}

	return [m[0][8], m[1][8], m[2][8], m[3][8], m[4][8], m[5][8], m[6][8], m[7][8], 1];
}

/** Estimate output pixel size from normalized quad & source image dimensions */
export function estimateOutputDimensions(
	quad: Quad,
	srcWidth: number,
	srcHeight: number,
	aspectLock: AspectLock = 'auto',
	maxOutputSide = 2400
): { width: number; height: number } {
	const px = quad.map((p) => ({ x: p.x * srcWidth, y: p.y * srcHeight }));
	const topW = dist(px[0], px[1]);
	const bottomW = dist(px[3], px[2]);
	const leftH = dist(px[0], px[3]);
	const rightH = dist(px[1], px[2]);

	let outW = Math.max(topW, bottomW);
	let outH = Math.max(leftH, rightH);

	if (outW < 16) outW = 16;
	if (outH < 16) outH = 16;

	if (aspectLock !== 'auto') {
		const isLandscape = outW > outH;
		let ratio = ASPECT_RATIOS[aspectLock];
		// Normalize ratio to match detected orientation (unless square)
		if (aspectLock !== 'square') {
			if (isLandscape && ratio < 1) ratio = 1 / ratio;
			if (!isLandscape && ratio > 1) ratio = 1 / ratio;
		}
		if (isLandscape) {
			outH = outW / ratio;
		} else {
			outW = outH * ratio;
		}
	}

	const maxDim = Math.max(outW, outH);
	if (maxDim > maxOutputSide) {
		const scale = maxOutputSide / maxDim;
		outW *= scale;
		outH *= scale;
	}

	return {
		width: Math.max(16, Math.round(outW)),
		height: Math.max(16, Math.round(outH))
	};
}

/**
 * Warp quadrilateral region of `src` onto a flat rectangular ImageData.
 * Solves in normalized [0..1]^2 for numerical stability, then folds scaling and
 * pixel-center offset (-0.5) into the matrix for fast row-incremental sampling.
 */
export function warpImageData(
	src: ImageData,
	quad: Quad,
	aspectLock: AspectLock = 'auto',
	maxOutputSide = 2400,
	interpolation: 'bilinear' | 'nearest' = 'bilinear'
): ImageData {
	const srcW = src.width;
	const srcH = src.height;
	const safeQuad = isValidConvexQuad(quad) ? quad : orderQuad(quad);
	const { width: outW, height: outH } = estimateOutputDimensions(
		safeQuad,
		srcW,
		srcH,
		aspectLock,
		maxOutputSide
	);

	// Solve unit square -> normalized quad (inverse mapping)
	const unit: [Point, Point, Point, Point] = [
		{ x: 0, y: 0 },
		{ x: 1, y: 0 },
		{ x: 1, y: 1 },
		{ x: 0, y: 1 }
	];
	const hNorm = solveHomography(unit, safeQuad);
	if (!hNorm) {
		// Fallback copy if degenerate
		const fallback = new Uint8ClampedArray(src.data);
		return new ImageData(fallback, srcW, srcH);
	}

	// Fold (u / outW, v / outH) -> (srcW * nx - 0.5, srcH * ny - 0.5)
	const invW = 1 / outW;
	const invH = 1 / outH;

	const h6 = hNorm[6] * invW;
	const h7 = hNorm[7] * invH;
	const h8 = hNorm[8];

	const h0 = srcW * hNorm[0] * invW - 0.5 * h6;
	const h1 = srcW * hNorm[1] * invH - 0.5 * h7;
	const h2 = srcW * hNorm[2] - 0.5 * h8;

	const h3 = srcH * hNorm[3] * invW - 0.5 * h6;
	const h4 = srcH * hNorm[4] * invH - 0.5 * h7;
	const h5 = srcH * hNorm[5] - 0.5 * h8;

	const srcData = src.data;
	const outData = new Uint8ClampedArray(outW * outH * 4);
	const maxX = srcW - 1;
	const maxY = srcH - 1;

	if (interpolation === 'nearest') {
		for (let dy = 0; dy < outH; dy++) {
			const v = dy + 0.5;
			let numX = h0 * 0.5 + h1 * v + h2;
			let numY = h3 * 0.5 + h4 * v + h5;
			let den = h6 * 0.5 + h7 * v + h8;
			let oIdx = dy * outW * 4;

			for (let dx = 0; dx < outW; dx++) {
				const invD = Math.abs(den) > 1e-7 ? 1 / den : 1;
				let sx = Math.round(numX * invD);
				let sy = Math.round(numY * invD);
				if (sx < 0) sx = 0;
				else if (sx > maxX) sx = maxX;
				if (sy < 0) sy = 0;
				else if (sy > maxY) sy = maxY;

				const sIdx = (sy * srcW + sx) * 4;
				outData[oIdx] = srcData[sIdx];
				outData[oIdx + 1] = srcData[sIdx + 1];
				outData[oIdx + 2] = srcData[sIdx + 2];
				outData[oIdx + 3] = 255;

				oIdx += 4;
				numX += h0;
				numY += h3;
				den += h6;
			}
		}
	} else {
		const rowStride = srcW * 4;
		for (let dy = 0; dy < outH; dy++) {
			const v = dy + 0.5;
			let numX = h0 * 0.5 + h1 * v + h2;
			let numY = h3 * 0.5 + h4 * v + h5;
			let den = h6 * 0.5 + h7 * v + h8;
			let oIdx = dy * outW * 4;

			for (let dx = 0; dx < outW; dx++) {
				const invD = Math.abs(den) > 1e-7 ? 1 / den : 1;
				let sx = numX * invD;
				let sy = numY * invD;

				if (sx < 0) sx = 0;
				else if (sx > maxX) sx = maxX;
				if (sy < 0) sy = 0;
				else if (sy > maxY) sy = maxY;

				const x0 = sx | 0;
				const y0 = sy | 0;
				const x1 = x0 < maxX ? x0 + 1 : x0;
				const y1 = y0 < maxY ? y0 + 1 : y0;
				const fx = sx - x0;
				const fy = sy - y0;
				const ifx = 1 - fx;
				const ify = 1 - fy;

				const w00 = ifx * ify;
				const w10 = fx * ify;
				const w01 = ifx * fy;
				const w11 = fx * fy;

				const y0Off = y0 * rowStride;
				const y1Off = y1 * rowStride;
				const i00 = y0Off + x0 * 4;
				const i10 = y0Off + x1 * 4;
				const i01 = y1Off + x0 * 4;
				const i11 = y1Off + x1 * 4;

				outData[oIdx] =
					srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
				outData[oIdx + 1] =
					srcData[i00 + 1] * w00 +
					srcData[i10 + 1] * w10 +
					srcData[i01 + 1] * w01 +
					srcData[i11 + 1] * w11;
				outData[oIdx + 2] =
					srcData[i00 + 2] * w00 +
					srcData[i10 + 2] * w10 +
					srcData[i01 + 2] * w01 +
					srcData[i11 + 2] * w11;
				outData[oIdx + 3] = 255;

				oIdx += 4;
				numX += h0;
				numY += h3;
				den += h6;
			}
		}
	}

	return new ImageData(outData, outW, outH);
}

/** Fast 32-bit pixel copy rotation (0 / 90 / 180 / 270 degrees clockwise) */
export function rotateImageData(src: ImageData, rotation: OutputRotation): ImageData {
	if (rotation === 0) return src;
	const w = src.width;
	const h = src.height;
	const src32 = new Uint32Array(src.data.buffer, src.data.byteOffset, w * h);

	if (rotation === 180) {
		const out = new Uint8ClampedArray(w * h * 4);
		const out32 = new Uint32Array(out.buffer);
		const total = w * h;
		for (let i = 0; i < total; i++) {
			out32[total - 1 - i] = src32[i];
		}
		return new ImageData(out, w, h);
	}

	const outW = h;
	const outH = w;
	const out = new Uint8ClampedArray(outW * outH * 4);
	const out32 = new Uint32Array(out.buffer);

	if (rotation === 90) {
		for (let y = 0; y < h; y++) {
			const rowOff = y * w;
			const destX = h - 1 - y;
			for (let x = 0; x < w; x++) {
				out32[x * outW + destX] = src32[rowOff + x];
			}
		}
	} else {
		// 270 degrees clockwise (90 CCW)
		for (let y = 0; y < h; y++) {
			const rowOff = y * w;
			for (let x = 0; x < w; x++) {
				out32[(w - 1 - x) * outW + y] = src32[rowOff + x];
			}
		}
	}

	return new ImageData(out, outW, outH);
}

/** Split an open-book spread into two separate pages with optional center gutter overlap */
export function splitBookImageData(src: ImageData, overlapRatio = 0.02): [ImageData, ImageData] {
	const w = src.width;
	const h = src.height;
	const clampedOverlap = Math.max(0, Math.min(0.12, overlapRatio));
	const src32 = new Uint32Array(src.data.buffer, src.data.byteOffset, w * h);

	// Split vertically (left/right) for landscape spreads, horizontally (top/bottom) for portrait
	if (w >= h) {
		const half = Math.floor(w / 2);
		const pad = Math.round(w * clampedOverlap * 0.5);
		const leftW = Math.min(w, half + pad);
		const rightStart = Math.max(0, half - pad);
		const rightW = w - rightStart;

		const leftOut = new Uint8ClampedArray(leftW * h * 4);
		const left32 = new Uint32Array(leftOut.buffer);
		const rightOut = new Uint8ClampedArray(rightW * h * 4);
		const right32 = new Uint32Array(rightOut.buffer);

		for (let y = 0; y < h; y++) {
			const srcOff = y * w;
			left32.set(src32.subarray(srcOff, srcOff + leftW), y * leftW);
			right32.set(src32.subarray(srcOff + rightStart, srcOff + rightStart + rightW), y * rightW);
		}

		return [new ImageData(leftOut, leftW, h), new ImageData(rightOut, rightW, h)];
	} else {
		const half = Math.floor(h / 2);
		const pad = Math.round(h * clampedOverlap * 0.5);
		const topH = Math.min(h, half + pad);
		const bottomStart = Math.max(0, half - pad);
		const bottomH = h - bottomStart;

		const topOut = new Uint8ClampedArray(w * topH * 4);
		const top32 = new Uint32Array(topOut.buffer);
		const bottomOut = new Uint8ClampedArray(w * bottomH * 4);
		const bottom32 = new Uint32Array(bottomOut.buffer);

		top32.set(src32.subarray(0, w * topH), 0);
		bottom32.set(src32.subarray(bottomStart * w, (bottomStart + bottomH) * w), 0);

		return [new ImageData(topOut, w, topH), new ImageData(bottomOut, w, bottomH)];
	}
}

/**
 * Project a flat source image onto a skewed destination quad inside `dst`
 * (used by procedural sample generators; uses inverse mapping to avoid pixel holes).
 */
export function stampPerspectiveOnto(dst: ImageData, src: ImageData, dstQuadNorm: Quad): void {
	const dstW = dst.width;
	const dstH = dst.height;
	const srcW = src.width;
	const srcH = src.height;

	const quadPx: [Point, Point, Point, Point] = [
		{ x: dstQuadNorm[0].x * dstW, y: dstQuadNorm[0].y * dstH },
		{ x: dstQuadNorm[1].x * dstW, y: dstQuadNorm[1].y * dstH },
		{ x: dstQuadNorm[2].x * dstW, y: dstQuadNorm[2].y * dstH },
		{ x: dstQuadNorm[3].x * dstW, y: dstQuadNorm[3].y * dstH }
	];
	const srcCorners: [Point, Point, Point, Point] = [
		{ x: 0, y: 0 },
		{ x: srcW - 1, y: 0 },
		{ x: srcW - 1, y: srcH - 1 },
		{ x: 0, y: srcH - 1 }
	];

	const hInv = solveHomography(quadPx, srcCorners);
	if (!hInv) return;

	const minX = Math.max(0, Math.floor(Math.min(...quadPx.map((p) => p.x))));
	const maxX = Math.min(dstW - 1, Math.ceil(Math.max(...quadPx.map((p) => p.x))));
	const minY = Math.max(0, Math.floor(Math.min(...quadPx.map((p) => p.y))));
	const maxY = Math.min(dstH - 1, Math.ceil(Math.max(...quadPx.map((p) => p.y))));

	const dData = dst.data;
	const sData = src.data;
	const maxSX = srcW - 1;
	const maxSY = srcH - 1;

	for (let y = minY; y <= maxY; y++) {
		for (let x = minX; x <= maxX; x++) {
			const den = hInv[6] * x + hInv[7] * y + 1;
			if (Math.abs(den) < 1e-7) continue;
			const sx = (hInv[0] * x + hInv[1] * y + hInv[2]) / den;
			const sy = (hInv[3] * x + hInv[4] * y + hInv[5]) / den;
			if (sx < 0 || sy < 0 || sx > maxSX || sy > maxSY) continue;

			const x0 = sx | 0;
			const y0 = sy | 0;
			const x1 = x0 < maxSX ? x0 + 1 : x0;
			const y1 = y0 < maxSY ? y0 + 1 : y0;
			const fx = sx - x0;
			const fy = sy - y0;

			const w00 = (1 - fx) * (1 - fy);
			const w10 = fx * (1 - fy);
			const w01 = (1 - fx) * fy;
			const w11 = fx * fy;

			const i00 = (y0 * srcW + x0) * 4;
			const i10 = (y0 * srcW + x1) * 4;
			const i01 = (y1 * srcW + x0) * 4;
			const i11 = (y1 * srcW + x1) * 4;
			const di = (y * dstW + x) * 4;

			dData[di] = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
			dData[di + 1] =
				sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
			dData[di + 2] =
				sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;
			dData[di + 3] = 255;
		}
	}
}
