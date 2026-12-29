<script lang="ts">
	import type { OutputRotation, Point, Quad } from '#lib/types/scanner.ts';
	import { clampPoint, cloneQuad, isValidConvexQuad, solveHomography } from '#lib/utils/homography.ts';

	interface Props {
		imageUrl: string;
		imageWidth: number;
		imageHeight: number;
		quad: Quad;
		rotation?: OutputRotation;
		showBookSplitGuide?: boolean;
		onchange: (nextQuad: Quad) => void;
		oncommit: (nextQuad: Quad) => void;
	}

	let {
		imageUrl,
		imageWidth,
		imageHeight,
		quad,
		rotation = 0,
		showBookSplitGuide = false,
		onchange,
		oncommit
	}: Props = $props();

	let containerEl = $state<HTMLDivElement | null>(null);
	let loupeCanvas = $state<HTMLCanvasElement | null>(null);
	let sourceImg = $state<HTMLImageElement | null>(null);

	let boxW = $state(640);
	let boxH = $state(480);

	type DragState =
		| { kind: 'corner'; index: 0 | 1 | 2 | 3 }
		| { kind: 'edge'; index: 0 | 1 | 2 | 3; startPt: Point; startQuad: Quad };

	let activeDrag = $state<DragState | null>(null);
	let loupeFocus = $state<Point | null>(null);
	let loupeOnRight = $state(true);

	const CORNER_LABELS = [
		'Top-left corner',
		'Top-right corner',
		'Bottom-right corner',
		'Bottom-left corner'
	];
	const EDGE_LABELS = ['Top edge', 'Right edge', 'Bottom edge', 'Left edge'];

	let rotNorm = $derived.by<OutputRotation>(() => {
		const r = ((rotation % 360) + 360) % 360;
		return r === 90 ? 90 : r === 180 ? 180 : r === 270 ? 270 : 0;
	});
	let isQuarterTurn = $derived(rotNorm === 90 || rotNorm === 270);

	// Map original normalized coords [0..1] -> rotated display normalized coords [0..1] (CW)
	function rotatePoint(p: Point, rot: OutputRotation): Point {
		switch (rot) {
			case 90:
				return { x: 1 - p.y, y: p.x };
			case 180:
				return { x: 1 - p.x, y: 1 - p.y };
			case 270:
				return { x: p.y, y: 1 - p.x };
			default:
				return { x: p.x, y: p.y };
		}
	}

	// Map rotated display normalized coords [0..1] -> original normalized coords [0..1]
	function unrotatePoint(p: Point, rot: OutputRotation): Point {
		switch (rot) {
			case 90:
				return { x: p.y, y: 1 - p.x };
			case 180:
				return { x: 1 - p.x, y: 1 - p.y };
			case 270:
				return { x: 1 - p.y, y: p.x };
			default:
				return { x: p.x, y: p.y };
		}
	}

	// Load raw image element purely for rendering crisp zoomed pixels inside the magnifier loupe
	$effect(() => {
		const url = imageUrl;
		const img = new Image();
		img.onload = () => {
			if (url === imageUrl) sourceImg = img;
		};
		img.src = url;
	});

	// Keep SVG overlay pixel-locked to the letterboxed image inside container
	$effect(() => {
		const el = containerEl;
		if (!el) return;
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			if (!rect) return;
			boxW = Math.max(100, rect.width);
			boxH = Math.max(100, rect.height);
		});
		observer.observe(el);
		return () => observer.disconnect();
	});

	// Bounding box of the visually rotated image inside the container
	let imageRect = $derived.by(() => {
		const pad = 16;
		const availW = Math.max(40, boxW - pad * 2);
		const availH = Math.max(40, boxH - pad * 2);
		const displayW = isQuarterTurn ? imageHeight : imageWidth;
		const displayH = isQuarterTurn ? imageWidth : imageHeight;
		const imgAspect = displayW / Math.max(1, displayH);
		const boxAspect = availW / availH;

		let drawW: number;
		let drawH: number;
		if (imgAspect > boxAspect) {
			drawW = availW;
			drawH = availW / imgAspect;
		} else {
			drawH = availH;
			drawW = availH * imgAspect;
		}

		return {
			x: (boxW - drawW) / 2,
			y: (boxH - drawH) / 2,
			w: drawW,
			h: drawH
		};
	});

	// Unrotated <img> CSS dimensions & center-aligned position so CSS rotate() matches imageRect exactly
	let imgStyle = $derived.by(() => {
		const unrotW = isQuarterTurn ? imageRect.h : imageRect.w;
		const unrotH = isQuarterTurn ? imageRect.w : imageRect.h;
		const cx = imageRect.x + imageRect.w / 2;
		const cy = imageRect.y + imageRect.h / 2;
		return {
			left: cx - unrotW / 2,
			top: cy - unrotH / 2,
			width: unrotW,
			height: unrotH
		};
	});

	function toScreen(p: Point): Point {
		const rp = rotatePoint(p, rotNorm);
		return {
			x: imageRect.x + rp.x * imageRect.w,
			y: imageRect.y + rp.y * imageRect.h
		};
	}

	function clientToNorm(clientX: number, clientY: number): Point {
		if (!containerEl) return { x: 0.5, y: 0.5 };
		const rect = containerEl.getBoundingClientRect();
		const lx = clientX - rect.left;
		const ly = clientY - rect.top;
		const rotatedNorm = clampPoint({
			x: (lx - imageRect.x) / Math.max(1, imageRect.w),
			y: (ly - imageRect.y) / Math.max(1, imageRect.h)
		});
		return clampPoint(unrotatePoint(rotatedNorm, rotNorm));
	}

	let screenCorners = $derived<[Point, Point, Point, Point]>([
		toScreen(quad[0]),
		toScreen(quad[1]),
		toScreen(quad[2]),
		toScreen(quad[3])
	]);

	let edgeMidpoints = $derived<[Point, Point, Point, Point]>([
		{ x: (quad[0].x + quad[1].x) * 0.5, y: (quad[0].y + quad[1].y) * 0.5 },
		{ x: (quad[1].x + quad[2].x) * 0.5, y: (quad[1].y + quad[2].y) * 0.5 },
		{ x: (quad[2].x + quad[3].x) * 0.5, y: (quad[2].y + quad[3].y) * 0.5 },
		{ x: (quad[3].x + quad[0].x) * 0.5, y: (quad[3].y + quad[0].y) * 0.5 }
	]);

	let screenMidpoints = $derived(edgeMidpoints.map((p) => toScreen(p)));

	let polygonPoints = $derived(
		screenCorners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
	);

	// Outer dim mask with inner quad cutout using evenodd fill rule
	let dimMaskPath = $derived.by(() => {
		const [a, b, c, d] = screenCorners;
		return `M 0 0 H ${boxW} V ${boxH} H 0 Z M ${a.x} ${a.y} L ${b.x} ${b.y} L ${c.x} ${c.y} L ${d.x} ${d.y} Z`;
	});

	// Perspective-accurate 3x3 guide lines & optional book spine guide
	let gridLines = $derived.by(() => {
		const unit: [Point, Point, Point, Point] = [
			{ x: 0, y: 0 },
			{ x: 1, y: 0 },
			{ x: 1, y: 1 },
			{ x: 0, y: 1 }
		];
		const h = solveHomography(unit, quad);
		const project = (u: number, v: number): Point => {
			if (!h) {
				const topX = quad[0].x + (quad[1].x - quad[0].x) * u;
				const topY = quad[0].y + (quad[1].y - quad[0].y) * u;
				const botX = quad[3].x + (quad[2].x - quad[3].x) * u;
				const botY = quad[3].y + (quad[2].y - quad[3].y) * u;
				return toScreen({ x: topX + (botX - topX) * v, y: topY + (botY - topY) * v });
			}
			const den = h[6] * u + h[7] * v + 1;
			return toScreen({
				x: (h[0] * u + h[1] * v + h[2]) / den,
				y: (h[3] * u + h[4] * v + h[5]) / den
			});
		};

		const lines: { a: Point; b: Point; accent?: boolean }[] = [
			{ a: project(1 / 3, 0), b: project(1 / 3, 1) },
			{ a: project(2 / 3, 0), b: project(2 / 3, 1) },
			{ a: project(0, 1 / 3), b: project(1, 1 / 3) },
			{ a: project(0, 2 / 3), b: project(1, 2 / 3) }
		];

		if (showBookSplitGuide) {
			lines.push({ a: project(0.5, 0), b: project(0.5, 1), accent: true });
		}

		return lines;
	});

	// Draw zoomed magnifier loupe matching current rotation whenever dragging a corner/edge
	$effect(() => {
		const canvas = loupeCanvas;
		const img = sourceImg;
		const pt = loupeFocus;
		const rot = rotNorm;
		if (!canvas || !img || !pt || !activeDrag) return;

		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const size = canvas.width;
		const zoom = 2.6;
		const srcW = img.naturalWidth;
		const srcH = img.naturalHeight;
		const sampleSpan = Math.max(48, Math.min(srcW, srcH) / (zoom * 3.1));
		const cx = pt.x * srcW;
		const cy = pt.y * srcH;

		ctx.fillStyle = '#0f172a';
		ctx.fillRect(0, 0, size, size);
		ctx.imageSmoothingEnabled = true;

		// Rotate around the sampled focus point so zoomed pixels match the rotated viewport
		const pxPerSrc = size / sampleSpan;
		ctx.save();
		ctx.translate(size / 2, size / 2);
		ctx.rotate((rot * Math.PI) / 180);
		ctx.drawImage(
			img,
			0,
			0,
			srcW,
			srcH,
			-cx * pxPerSrc,
			-cy * pxPerSrc,
			srcW * pxPerSrc,
			srcH * pxPerSrc
		);
		ctx.restore();

		// Precision crosshair
		ctx.strokeStyle = 'rgba(255,255,255,0.9)';
		ctx.lineWidth = 2.5;
		ctx.beginPath();
		ctx.moveTo(size / 2 - 14, size / 2);
		ctx.lineTo(size / 2 + 14, size / 2);
		ctx.moveTo(size / 2, size / 2 - 14);
		ctx.lineTo(size / 2, size / 2 + 14);
		ctx.stroke();

		ctx.strokeStyle = '#4f46e5';
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.moveTo(size / 2 - 14, size / 2);
		ctx.lineTo(size / 2 + 14, size / 2);
		ctx.moveTo(size / 2, size / 2 - 14);
		ctx.lineTo(size / 2, size / 2 + 14);
		ctx.stroke();

		// Corner dot marker
		ctx.fillStyle = '#4f46e5';
		ctx.beginPath();
		ctx.arc(size / 2, size / 2, 2.5, 0, Math.PI * 2);
		ctx.fill();
	});

	function updateLoupeSide(pt: Point) {
		loupeFocus = pt;
		// Dock loupe opposite the active pointer horizontally in rotated screen space
		loupeOnRight = rotatePoint(pt, rotNorm).x < 0.5;
	}

	function startCornerDrag(index: 0 | 1 | 2 | 3, event: PointerEvent) {
		event.stopPropagation();
		(event.currentTarget as Element).setPointerCapture(event.pointerId);
		activeDrag = { kind: 'corner', index };
		updateLoupeSide(quad[index]);
	}

	function startEdgeDrag(index: 0 | 1 | 2 | 3, event: PointerEvent) {
		event.stopPropagation();
		(event.currentTarget as Element).setPointerCapture(event.pointerId);
		const startPt = clientToNorm(event.clientX, event.clientY);
		activeDrag = { kind: 'edge', index, startPt, startQuad: cloneQuad(quad) };
		updateLoupeSide(edgeMidpoints[index]);
	}

	function handlePointerMove(event: PointerEvent) {
		if (!activeDrag) return;
		const pt = clientToNorm(event.clientX, event.clientY);

		if (activeDrag.kind === 'corner') {
			const next = cloneQuad(quad);
			next[activeDrag.index] = pt;
			if (isValidConvexQuad(next, 0.006)) {
				onchange(next);
				updateLoupeSide(next[activeDrag.index]);
			}
			return;
		}

		// Edge drag: translate both connected endpoints while clamping inside [0..1]
		const dx = pt.x - activeDrag.startPt.x;
		const dy = pt.y - activeDrag.startPt.y;
		const iA = activeDrag.index;
		const iB = ((activeDrag.index + 1) % 4) as 0 | 1 | 2 | 3;

		const next = cloneQuad(activeDrag.startQuad);
		next[iA] = clampPoint({
			x: activeDrag.startQuad[iA].x + dx,
			y: activeDrag.startQuad[iA].y + dy
		});
		next[iB] = clampPoint({
			x: activeDrag.startQuad[iB].x + dx,
			y: activeDrag.startQuad[iB].y + dy
		});

		if (isValidConvexQuad(next, 0.006)) {
			onchange(next);
			updateLoupeSide({
				x: (next[iA].x + next[iB].x) * 0.5,
				y: (next[iA].y + next[iB].y) * 0.5
			});
		}
	}

	function endDrag() {
		if (!activeDrag) return;
		activeDrag = null;
		loupeFocus = null;
		oncommit(cloneQuad(quad));
	}

	function nudgeCorner(index: 0 | 1 | 2 | 3, event: KeyboardEvent) {
		const step = event.shiftKey ? 0.015 : 0.003;
		let dx = 0;
		let dy = 0;
		if (event.key === 'ArrowLeft') dx = -step;
		else if (event.key === 'ArrowRight') dx = step;
		else if (event.key === 'ArrowUp') dy = -step;
		else if (event.key === 'ArrowDown') dy = step;
		else return;

		event.preventDefault();
		// Apply nudge in rotated screen space so arrow keys always match what the user sees
		const currentRot = rotatePoint(quad[index], rotNorm);
		const nextRot = clampPoint({ x: currentRot.x + dx, y: currentRot.y + dy });
		const next = cloneQuad(quad);
		next[index] = clampPoint(unrotatePoint(nextRot, rotNorm));
		if (isValidConvexQuad(next, 0.006)) {
			onchange(next);
			oncommit(next);
		}
	}
</script>

<div
	bind:this={containerEl}
	class="relative h-full min-h-85 w-full overflow-hidden rounded-xl bg-slate-950 select-none"
>
	<img
        src={imageUrl}
        alt="Document source for corner adjustment"
        class="pointer-events-none absolute max-h-none max-w-none object-contain"
        style="left: {imgStyle.left}px; top: {imgStyle.top}px; width: {imgStyle.width}px; height: {imgStyle.height}px; transform: rotate({rotNorm}deg); transform-origin: center;"
        draggable="false"
    />

	<svg
		class="absolute inset-0 h-full w-full touch-none"
		viewBox="0 0 {boxW} {boxH}"
		aria-label="Perspective crop corners"
	>
		<!-- Dark mask outside the selected quadrilateral -->
		<path d={dimMaskPath} fill="rgba(15, 23, 42, 0.58)" fill-rule="evenodd" />

		<!-- Perspective 3x3 guide grid -->
		{#each gridLines as line, idx (idx)}
			<line
				x1={line.a.x}
				y1={line.a.y}
				x2={line.b.x}
				y2={line.b.y}
				stroke={line.accent ? 'rgba(245, 158, 11, 0.95)' : 'rgba(255, 255, 255, 0.42)'}
				stroke-width={line.accent ? 2.5 : 1}
				stroke-dasharray={line.accent ? '6 5' : '4 4'}
			/>
		{/each}

		<!-- Selected quadrilateral border -->
		<polygon
			points={polygonPoints}
			fill="rgba(99, 102, 241, 0.07)"
			stroke="#818cf8"
			stroke-width="2.5"
			stroke-linejoin="round"
		/>

			<!-- Edge midpoint drag pills -->
		    {#each screenMidpoints as mp, i (i)}
			{const edgeIdx = $derived(i as 0 | 1 | 2 | 3)}
			{const angleDeg = $derived(
				(Math.atan2(
					screenCorners[(i + 1) % 4].y - screenCorners[i].y,
					screenCorners[(i + 1) % 4].x - screenCorners[i].x
				) *
					180) /
					Math.PI
			)}

			<g
				role="button"
				tabindex="0"
				aria-label={EDGE_LABELS[i]}
				class="cursor-grab focus:outline-none active:cursor-grabbing"
				onpointerdown={(e) => startEdgeDrag(edgeIdx, e)}
				onpointermove={handlePointerMove}
				onpointerup={endDrag}
				onpointercancel={endDrag}
			>
				<circle cx={mp.x} cy={mp.y} r="20" fill="transparent" />
				<rect
					x={mp.x - 13}
					y={mp.y - 4.5}
					width="26"
					height="9"
					rx="4.5"
					fill="#ffffff"
					stroke="#4f46e5"
					stroke-width="2"
					transform="rotate({angleDeg} {mp.x} {mp.y})"
				/>
			</g>
		{/each}

		<!-- 4 Corner handles (generous 44px touch target for mobile) -->
		{#each screenCorners as pt, i (i)}
			{const cornerIdx = $derived(i as 0 | 1 | 2 | 3)}
			{const isActive = $derived(activeDrag?.kind === 'corner' && activeDrag.index === cornerIdx)}

			<g
				role="button"
				tabindex="0"
				aria-label={CORNER_LABELS[i]}
				class="cursor-move focus:outline-none"
				onpointerdown={(e) => startCornerDrag(cornerIdx, e)}
				onpointermove={handlePointerMove}
				onpointerup={endDrag}
				onpointercancel={endDrag}
				onkeydown={(e) => nudgeCorner(cornerIdx, e)}
			>
				<circle cx={pt.x} cy={pt.y} r="24" fill="transparent" />
				<circle
					cx={pt.x}
					cy={pt.y}
					r={isActive ? 13 : 11}
					fill={isActive ? '#4f46e5' : 'rgba(255,255,255,0.95)'}
					stroke="#4f46e5"
					stroke-width="3"
				/>
				<circle cx={pt.x} cy={pt.y} r="3" fill={isActive ? '#ffffff' : '#4f46e5'} />
			</g>
		{/each}
	</svg>

	<!-- Magnifier loupe docked opposite the dragged corner/edge -->
	{#if activeDrag && loupeFocus}
		<div
			class="pointer-events-none absolute top-3 z-10 overflow-hidden rounded-full border-2 border-white bg-slate-900 shadow-2xl ring-2 ring-indigo-500/70 transition-all duration-100 {loupeOnRight
				? 'right-3'
				: 'left-3'}"
		>
			<canvas bind:this={loupeCanvas} width="120" height="120" class="block h-29 w-29"
			></canvas>
		</div>
	{/if}

	<!-- Optional book split status pill -->
	{#if showBookSplitGuide}
		<div
			class="pointer-events-none absolute right-3 bottom-3 left-3 flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-slate-200/85"
		>
			<span class="rounded-md bg-amber-500/90 px-2 py-1 text-slate-950 shadow-xs">
				Center spine split active
			</span>
		</div>
	{/if}
</div>
