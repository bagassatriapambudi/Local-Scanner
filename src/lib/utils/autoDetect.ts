import {
	DEFAULT_QUAD,
	type DetectionResult,
	type DetectionStrategy,
	type Point,
	type Quad
} from '../types/scanner';
import { getCornerAnglesDeg, isValidConvexQuad, orderQuad, quadArea } from './homography';

interface DownscaledFrame {
	width: number;
	height: number;
	r: Uint8Array;
	g: Uint8Array;
	b: Uint8Array;
	luma: Uint8Array;
}

function downscaleRgb(src: ImageData, maxSide = 320): DownscaledFrame {
	const scale = Math.min(1, maxSide / Math.max(src.width, src.height));
	const width = Math.max(32, Math.round(src.width * scale));
	const height = Math.max(32, Math.round(src.height * scale));
	const len = width * height;

	const r = new Uint8Array(len);
	const g = new Uint8Array(len);
	const b = new Uint8Array(len);
	const luma = new Uint8Array(len);

	const data = src.data;
	const sxScale = src.width / width;
	const syScale = src.height / height;

	for (let y = 0; y < height; y++) {
		const y0 = Math.floor(y * syScale);
		const y1 = Math.min(src.height, Math.max(y0 + 1, Math.floor((y + 1) * syScale)));
		for (let x = 0; x < width; x++) {
			const x0 = Math.floor(x * sxScale);
			const x1 = Math.min(src.width, Math.max(x0 + 1, Math.floor((x + 1) * sxScale)));

			let sr = 0;
			let sg = 0;
			let sb = 0;
			let count = 0;

			// Area average suppresses moire & small printed text cleanly
			const stepY = y1 - y0 > 4 ? 2 : 1;
			const stepX = x1 - x0 > 4 ? 2 : 1;
			for (let sy = y0; sy < y1; sy += stepY) {
				const row = sy * src.width;
				for (let sx = x0; sx < x1; sx += stepX) {
					const idx = (row + sx) * 4;
					sr += data[idx];
					sg += data[idx + 1];
					sb += data[idx + 2];
					count++;
				}
			}

			const i = y * width + x;
			const rv = Math.round(sr / count);
			const gv = Math.round(sg / count);
			const bv = Math.round(sb / count);
			r[i] = rv;
			g[i] = gv;
			b[i] = bv;
			luma[i] = Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv);
		}
	}

	return { width, height, r, g, b, luma };
}

function boxBlur3x3(src: Uint8Array, w: number, h: number): Uint8Array {
	const tmp = new Uint8Array(w * h);
	const out = new Uint8Array(w * h);

	for (let y = 0; y < h; y++) {
		const row = y * w;
		for (let x = 0; x < w; x++) {
			const x0 = x > 0 ? x - 1 : 0;
			const x1 = x;
			const x2 = x < w - 1 ? x + 1 : w - 1;
			tmp[row + x] = Math.round((src[row + x0] + src[row + x1] + src[row + x2]) / 3);
		}
	}

	for (let y = 0; y < h; y++) {
		const y0 = (y > 0 ? y - 1 : 0) * w;
		const y1 = y * w;
		const y2 = (y < h - 1 ? y + 1 : h - 1) * w;
		for (let x = 0; x < w; x++) {
			out[y1 + x] = Math.round((tmp[y0 + x] + tmp[y1 + x] + tmp[y2 + x]) / 3);
		}
	}

	return out;
}

/** Max-channel RGB Sobel gradient (scaled down by 4 into 0..255 range) */
function computeRgbSobel(
	r: Uint8Array,
	g: Uint8Array,
	b: Uint8Array,
	w: number,
	h: number
): Float32Array {
	const grad = new Float32Array(w * h);

	const sobelAt = (ch: Uint8Array, x: number, y: number): number => {
		const tl = ch[(y - 1) * w + (x - 1)];
		const tc = ch[(y - 1) * w + x];
		const tr = ch[(y - 1) * w + (x + 1)];
		const ml = ch[y * w + (x - 1)];
		const mr = ch[y * w + (x + 1)];
		const bl = ch[(y + 1) * w + (x - 1)];
		const bc = ch[(y + 1) * w + x];
		const br = ch[(y + 1) * w + (x + 1)];

		const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
		const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
		return Math.hypot(gx, gy) * 0.25;
	};

	for (let y = 1; y < h - 1; y++) {
		for (let x = 1; x < w - 1; x++) {
			const mr = sobelAt(r, x, y);
			const mg = sobelAt(g, x, y);
			const mb = sobelAt(b, x, y);
			grad[y * w + x] = Math.max(mr, mg, mb);
		}
	}

	return grad;
}

function computeOtsuThreshold(luma: Uint8Array): number {
	const hist = new Uint32Array(256);
	for (let i = 0; i < luma.length; i++) hist[luma[i]]++;

	const total = luma.length;
	let sum = 0;
	for (let t = 0; t < 256; t++) sum += t * hist[t];

	let sumB = 0;
	let wB = 0;
	let bestVar = -1;
	let threshold = 128;

	for (let t = 0; t < 256; t++) {
		wB += hist[t];
		if (wB === 0) continue;
		const wF = total - wB;
		if (wF === 0) break;

		sumB += t * hist[t];
		const mB = sumB / wB;
		const mF = (sum - sumB) / wF;
		const between = wB * wF * (mB - mF) * (mB - mF);

		if (between > bestVar) {
			bestVar = between;
			threshold = t;
		}
	}

	return threshold;
}

/** Andrew's monotone chain convex hull (returns vertices in cyclic order) */
function convexHull(points: Point[]): Point[] {
	if (points.length <= 3) return points;
	const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

	const cross = (o: Point, a: Point, b: Point) =>
		(a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

	const lower: Point[] = [];
	for (const p of sorted) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
			lower.pop();
		}
		lower.push(p);
	}

	const upper: Point[] = [];
	for (let i = sorted.length - 1; i >= 0; i--) {
		const p = sorted[i];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
			upper.pop();
		}
		upper.push(p);
	}

	lower.pop();
	upper.pop();
	return lower.concat(upper);
}

/** Iteratively remove hull vertex contributing the smallest triangle area until 4 remain */
function simplifyHullToQuad(hull: Point[]): Quad | null {
	if (hull.length < 4) return null;
	const pts = hull.map((p) => ({ x: p.x, y: p.y }));

	while (pts.length > 4) {
		let removeIdx = 0;
		let minArea2 = Infinity;
		const n = pts.length;

		for (let i = 0; i < n; i++) {
			const prev = pts[(i + n - 1) % n];
			const curr = pts[i];
			const next = pts[(i + 1) % n];
			const area2 = Math.abs(
				(curr.x - prev.x) * (next.y - prev.y) - (curr.y - prev.y) * (next.x - prev.x)
			);
			if (area2 < minArea2) {
				minArea2 = area2;
				removeIdx = i;
			}
		}

		pts.splice(removeIdx, 1);
	}

	return orderQuad([pts[0], pts[1], pts[2], pts[3]]);
}

/** Extract boundary pixels of the largest connected component where `isFg[i] === 1` */
function largestComponentQuad(
	fg: Uint8Array,
	w: number,
	h: number,
	queue: Int32Array
): { quad: Quad; componentAreaRatio: number } | null {
	const visited = new Uint8Array(w * h);
	const total = w * h;
	let bestCount = 0;
	let bestBoundary: Point[] = [];

	for (let start = 0; start < total; start++) {
		if (!fg[start] || visited[start]) continue;

		let head = 0;
		let tail = 0;
		queue[tail++] = start;
		visited[start] = 1;
		const boundary: Point[] = [];

		while (head < tail) {
			const idx = queue[head++];
			const x = idx % w;
			const y = (idx - x) / w;
			let isEdge = false;

			if (x > 0) {
				const n = idx - 1;
				if (!fg[n]) isEdge = true;
				else if (!visited[n]) {
					visited[n] = 1;
					queue[tail++] = n;
				}
			} else isEdge = true;

			if (x < w - 1) {
				const n = idx + 1;
				if (!fg[n]) isEdge = true;
				else if (!visited[n]) {
					visited[n] = 1;
					queue[tail++] = n;
				}
			} else isEdge = true;

			if (y > 0) {
				const n = idx - w;
				if (!fg[n]) isEdge = true;
				else if (!visited[n]) {
					visited[n] = 1;
					queue[tail++] = n;
				}
			} else isEdge = true;

			if (y < h - 1) {
				const n = idx + w;
				if (!fg[n]) isEdge = true;
				else if (!visited[n]) {
					visited[n] = 1;
					queue[tail++] = n;
				}
			} else isEdge = true;

			if (isEdge) {
				boundary.push({ x: (x + 0.5) / w, y: (y + 0.5) / h });
			}
		}

		if (tail > bestCount) {
			bestCount = tail;
			bestBoundary = boundary;
		}
	}

	const areaRatio = bestCount / total;
	if (areaRatio < 0.06 || areaRatio > 0.94 || bestBoundary.length < 16) return null;

	const hull = convexHull(bestBoundary);
	const quad = simplifyHullToQuad(hull);
	if (!quad || !isValidConvexQuad(quad, 0.06)) return null;

	return { quad, componentAreaRatio: areaRatio };
}

function medianValue(values: number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[sorted.length >> 1];
}

function sampleMedianBorderColor(
	r: Uint8Array,
	g: Uint8Array,
	b: Uint8Array,
	w: number,
	h: number
): [number, number, number] {
	const rs: number[] = [];
	const gs: number[] = [];
	const bs: number[] = [];
	const band = Math.max(2, Math.round(Math.min(w, h) * 0.02));

	const push = (idx: number) => {
		rs.push(r[idx]);
		gs.push(g[idx]);
		bs.push(b[idx]);
	};

	for (let x = 0; x < w; x += 2) {
		for (let t = 0; t < band; t++) {
			push(t * w + x);
			push((h - 1 - t) * w + x);
		}
	}
	for (let y = band; y < h - band; y += 2) {
		for (let t = 0; t < band; t++) {
			push(y * w + t);
			push(y * w + (w - 1 - t));
		}
	}

	return [medianValue(rs), medianValue(gs), medianValue(bs)];
}

/**
 * Evaluate how strongly a candidate quad aligns with real image edges,
 * has realistic paper angles, and avoids hugging the raw viewport border.
 */
function scoreCandidateQuad(
	quad: Quad,
	grad: Float32Array,
	w: number,
	h: number,
	componentAreaRatio: number
): number {
	const area = quadArea(quad);
	if (area < 0.07 || area > 0.94) return 0;

	// Rectangular angle sanity
	const angles = getCornerAnglesDeg(quad);
	let anglePenalty = 1;
	for (const a of angles) {
		if (a < 38 || a > 142) return 0;
		const dev = Math.abs(90 - a);
		if (dev > 28) anglePenalty *= Math.max(0.4, 1 - (dev - 28) / 55);
	}

	// How tightly the filled blob matches its quad (rejects weird L-shapes / spilled masks)
	const solidity = Math.min(1, componentAreaRatio / Math.max(0.001, area));
	if (solidity < 0.68) return 0;

	const edgeScores: number[] = [];
	let borderHuggingSides = 0;

	for (let s = 0; s < 4; s++) {
		const a = quad[s];
		const b = quad[(s + 1) % 4];

		const nearBorder =
			(a.x < 0.015 && b.x < 0.015) ||
			(a.x > 0.985 && b.x > 0.985) ||
			(a.y < 0.015 && b.y < 0.015) ||
			(a.y > 0.985 && b.y > 0.985);
		if (nearBorder) borderHuggingSides++;

		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len = Math.hypot(dx, dy);
		if (len < 0.08) return 0;
		const nx = -dy / len;
		const ny = dx / len;

		const samples = 24;
		let hitCount = 0;
		let sumGrad = 0;

		for (let k = 0; k < samples; k++) {
			const t = 0.08 + (0.84 * k) / (samples - 1);
			const px = (a.x + dx * t) * w;
			const py = (a.y + dy * t) * h;

			let localMax = 0;
			for (let off = -2; off <= 2; off++) {
				const sx = Math.round(px + nx * off);
				const sy = Math.round(py + ny * off);
				if (sx >= 1 && sx < w - 1 && sy >= 1 && sy < h - 1) {
					const g = grad[sy * w + sx];
					if (g > localMax) localMax = g;
				}
			}

			sumGrad += localMax;
			if (localMax >= 12) hitCount++;
		}

		const meanG = sumGrad / samples;
		const hitRatio = hitCount / samples;
		const sideStrength = Math.min(1, meanG / 38) * 0.5 + hitRatio * 0.5;
		edgeScores.push(nearBorder ? sideStrength * 0.45 : sideStrength);
	}

	if (borderHuggingSides >= 3) return 0;

	const minEdge = Math.min(...edgeScores);
	const meanEdge = (edgeScores[0] + edgeScores[1] + edgeScores[2] + edgeScores[3]) * 0.25;

	// Sweet-spot area bonus (most handheld document photos cover 20%-82% of the frame)
	const areaScore =
		area >= 0.16 && area <= 0.85 ? 1 : area < 0.16 ? 0.55 + (area / 0.16) * 0.45 : 0.72;

	return (
		(meanEdge * 0.48 + minEdge * 0.27 + solidity * 0.15 + areaScore * 0.1) *
		anglePenalty *
		(borderHuggingSides === 2 ? 0.82 : 1)
	);
}

/**
 * Pure TypeScript 3-strategy automatic document corner detector.
 * Runs cleanly inside a Web Worker or main thread (~15-35ms on typical photos).
 */
export function detectDocumentQuad(src: ImageData): DetectionResult {
	if (src.width < 48 || src.height < 48) {
		return { quad: DEFAULT_QUAD, confidence: 0, detected: false, strategy: 'fallback' };
	}

	const frame = downscaleRgb(src, 320);
	const { width: w, height: h } = frame;
	const total = w * h;

	const rSmooth = boxBlur3x3(frame.r, w, h);
	const gSmooth = boxBlur3x3(frame.g, w, h);
	const bSmooth = boxBlur3x3(frame.b, w, h);
	const lSmooth = boxBlur3x3(frame.luma, w, h);
	const grad = computeRgbSobel(rSmooth, gSmooth, bSmooth, w, h);

	const queue = new Int32Array(total);
	let bestScore = 0;
	let bestQuad: Quad | null = null;
	let bestStrategy: DetectionStrategy = 'fallback';

	const consider = (quad: Quad, areaRatio: number, strategy: DetectionStrategy) => {
		const score = scoreCandidateQuad(quad, grad, w, h, areaRatio);
		if (score > bestScore) {
			bestScore = score;
			bestQuad = quad;
			bestStrategy = strategy;
		}
	};

	// --- Strategy 1: Border-seeded desk flood-fill across 3 color tolerances ---
	const [mr, mg, mb] = sampleMedianBorderColor(rSmooth, gSmooth, bSmooth, w, h);
	const tolerances = [22, 36, 52];
	const edgeBarrier = 26;

	for (const tol of tolerances) {
		const tolSq = tol * tol * 3;
		const seedTolSq = tol * 1.35 * (tol * 1.35) * 3;
		const deskMask = new Uint8Array(total);
		let head = 0;
		let tail = 0;

		const trySeed = (x: number, y: number) => {
			const idx = y * w + x;
			if (deskMask[idx]) return;
			const dr = rSmooth[idx] - mr;
			const dg = gSmooth[idx] - mg;
			const db = bSmooth[idx] - mb;
			if (dr * dr + dg * dg + db * db <= seedTolSq) {
				deskMask[idx] = 1;
				queue[tail++] = idx;
			}
		};

		for (let x = 0; x < w; x++) {
			trySeed(x, 0);
			trySeed(x, h - 1);
		}
		for (let y = 1; y < h - 1; y++) {
			trySeed(0, y);
			trySeed(w - 1, y);
		}

		while (head < tail) {
			const idx = queue[head++];
			const x = idx % w;
			const y = (idx - x) / w;

			const check = (nIdx: number) => {
				if (deskMask[nIdx] || grad[nIdx] >= edgeBarrier) return;
				const dr = rSmooth[nIdx] - mr;
				const dg = gSmooth[nIdx] - mg;
				const db = bSmooth[nIdx] - mb;
				if (dr * dr + dg * dg + db * db <= tolSq) {
					deskMask[nIdx] = 1;
					queue[tail++] = nIdx;
				}
			};

			if (x > 0) check(idx - 1);
			if (x < w - 1) check(idx + 1);
			if (y > 0) check(idx - w);
			if (y < h - 1) check(idx + w);
		}

		const deskRatio = tail / total;
		if (deskRatio >= 0.04 && deskRatio <= 0.94) {
			const fg = new Uint8Array(total);
			for (let i = 0; i < total; i++) fg[i] = deskMask[i] ? 0 : 1;
			const candidate = largestComponentQuad(fg, w, h, queue);
			if (candidate) consider(candidate.quad, candidate.componentAreaRatio, 'desk-flood');
		}
	}

	// --- Strategy 2: Multi-threshold Otsu bright/dark region segmentation ---
	const otsu = computeOtsuThreshold(lSmooth);
	const thresholds = [
		Math.max(30, Math.min(230, Math.round(otsu * 0.85))),
		Math.max(35, Math.min(235, otsu)),
		Math.max(40, Math.min(240, Math.round(otsu * 1.12)))
	];

	for (const thr of thresholds) {
		const fgBright = new Uint8Array(total);
		let brightCount = 0;
		for (let i = 0; i < total; i++) {
			if (lSmooth[i] >= thr) {
				fgBright[i] = 1;
				brightCount++;
			}
		}

		const ratio = brightCount / total;
		if (ratio >= 0.07 && ratio <= 0.9) {
			const cand = largestComponentQuad(fgBright, w, h, queue);
			if (cand) consider(cand.quad, cand.componentAreaRatio, 'otsu-region');
		} else if (ratio > 0.75) {
			// Dark card/document resting on a bright table
			const fgDark = new Uint8Array(total);
			for (let i = 0; i < total; i++) fgDark[i] = fgBright[i] ? 0 : 1;
			const cand = largestComponentQuad(fgDark, w, h, queue);
			if (cand) consider(cand.quad, cand.componentAreaRatio, 'otsu-region');
		}
	}

	// --- Strategy 3: Closed RGB Sobel edges -> outer flood-fill interior ---
	const gradSample: number[] = [];
	for (let i = 0; i < total; i += 8) gradSample.push(grad[i]);
	gradSample.sort((a, b) => a - b);
	const p88 = gradSample[Math.min(gradSample.length - 1, Math.floor(gradSample.length * 0.88))];
	const edgeThr = Math.max(14, Math.min(48, p88 * 0.85));

	const dilated = new Uint8Array(total);
	for (let y = 1; y < h - 1; y++) {
		for (let x = 1; x < w - 1; x++) {
			if (grad[y * w + x] >= edgeThr) {
				for (let oy = -1; oy <= 1; oy++) {
					const row = (y + oy) * w;
					for (let ox = -1; ox <= 1; ox++) {
						dilated[row + x + ox] = 1;
					}
				}
			}
		}
	}

	const outside = new Uint8Array(total);
	let head = 0;
	let tail = 0;
	const seedOut = (idx: number) => {
		if (!dilated[idx] && !outside[idx]) {
			outside[idx] = 1;
			queue[tail++] = idx;
		}
	};
	for (let x = 0; x < w; x++) {
		seedOut(x);
		seedOut((h - 1) * w + x);
	}
	for (let y = 1; y < h - 1; y++) {
		seedOut(y * w);
		seedOut(y * w + (w - 1));
	}
	while (head < tail) {
		const idx = queue[head++];
		const x = idx % w;
		const y = (idx - x) / w;
		if (x > 0 && !dilated[idx - 1] && !outside[idx - 1]) {
			outside[idx - 1] = 1;
			queue[tail++] = idx - 1;
		}
		if (x < w - 1 && !dilated[idx + 1] && !outside[idx + 1]) {
			outside[idx + 1] = 1;
			queue[tail++] = idx + 1;
		}
		if (y > 0 && !dilated[idx - w] && !outside[idx - w]) {
			outside[idx - w] = 1;
			queue[tail++] = idx - w;
		}
		if (y < h - 1 && !dilated[idx + w] && !outside[idx + w]) {
			outside[idx + w] = 1;
			queue[tail++] = idx + w;
		}
	}

	const insideRatio = 1 - tail / total;
	if (insideRatio >= 0.08 && insideRatio <= 0.92) {
		const fgEdge = new Uint8Array(total);
		for (let i = 0; i < total; i++) fgEdge[i] = outside[i] ? 0 : 1;
		const cand = largestComponentQuad(fgEdge, w, h, queue);
		if (cand) consider(cand.quad, cand.componentAreaRatio, 'edge-close');
	}

	if (bestQuad && bestScore >= 0.42) {
		return {
			quad: bestQuad,
			confidence: Math.min(0.99, Math.round(bestScore * 100) / 100),
			detected: true,
			strategy: bestStrategy
		};
	}

	return {
		quad: DEFAULT_QUAD,
		confidence: Math.round(bestScore * 100) / 100,
		detected: false,
		strategy: 'fallback'
	};
}
