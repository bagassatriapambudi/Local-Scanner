import {
	ID_CARD_MM,
	PAPER_SIZES_MM,
	type IdCardLayout,
	type PageOrientation,
	type PaperPresetId,
	type ScanRole
} from '../types/scanner';

const MM_TO_PT = 72 / 25.4;
const encoder = new TextEncoder();

export interface PdfImageInput {
	jpegBytes: Uint8Array;
	width: number;
	height: number;
	role: ScanRole;
	label?: string;
}

export interface PdfBuildOptions {
	paper: PaperPresetId;
	orientation: PageOrientation;
	marginMm: number;
	idCardLayout: IdCardLayout;
	pageNumbers: boolean;
	title?: string;
}

interface PlacedImage {
	input: PdfImageInput;
	/** Position in millimeters from top-left of page */
	xMm: number;
	yTopMm: number;
	wMm: number;
	hMm: number;
	/** Optional cut-guide box around slot (used by ID Card mode) */
	cutBoxMm?: { x: number; yTop: number; w: number; h: number; caption: string };
}

interface PdfPagePlan {
	widthMm: number;
	heightMm: number;
	images: PlacedImage[];
	footerNote?: string;
}

function escapePdfText(text: string): string {
	return text
		.replace(/[^\x20-\x7E]/g, ' ')
		.replace(/\\/g, '\\\\')
		.replace(/\(/g, '\\(')
		.replace(/\)/g, '\\)');
}

function fmtPt(val: number): string {
	return (Math.round(val * 100) / 100).toFixed(2);
}

function resolvePageSizeMm(
	paper: PaperPresetId,
	orientation: PageOrientation,
	imgW: number,
	imgH: number,
	marginMm: number
): { widthMm: number; heightMm: number } {
	if (paper === 'fit') {
		// Map image pixels at 200 DPI for sensible physical print size
		const pxToMm = 25.4 / 200;
		const contentW = Math.max(40, imgW * pxToMm);
		const contentH = Math.max(40, imgH * pxToMm);
		const m = Math.max(0, Math.min(20, marginMm));
		return { widthMm: contentW + m * 2, heightMm: contentH + m * 2 };
	}

	const preset = PAPER_SIZES_MM[paper];
	const isLandscape =
		orientation === 'landscape' ? true : orientation === 'portrait' ? false : imgW > imgH;

	return isLandscape
		? { widthMm: preset.height, heightMm: preset.width }
		: { widthMm: preset.width, heightMm: preset.height };
}

function containInBox(
	imgW: number,
	imgH: number,
	boxX: number,
	boxYTop: number,
	boxW: number,
	boxH: number
): { xMm: number; yTopMm: number; wMm: number; hMm: number } {
	const safeBoxW = Math.max(10, boxW);
	const safeBoxH = Math.max(10, boxH);
	const imgAspect = imgW / Math.max(1, imgH);
	const boxAspect = safeBoxW / safeBoxH;

	let wMm: number;
	let hMm: number;
	if (imgAspect > boxAspect) {
		wMm = safeBoxW;
		hMm = safeBoxW / imgAspect;
	} else {
		hMm = safeBoxH;
		wMm = safeBoxH * imgAspect;
	}

	return {
		xMm: boxX + (safeBoxW - wMm) / 2,
		yTopMm: boxYTop + (safeBoxH - hMm) / 2,
		wMm,
		hMm
	};
}

function buildPagePlans(images: PdfImageInput[], opts: PdfBuildOptions): PdfPagePlan[] {
	const plans: PdfPagePlan[] = [];
	const margin = Math.max(0, Math.min(25, opts.marginMm));

	if (opts.idCardLayout === 'paired-a4') {
		const idFronts: PdfImageInput[] = [];
		const idBacks: PdfImageInput[] = [];
		let insertPairIndex = -1;

		const flushIdSheet = (front?: PdfImageInput, back?: PdfImageInput) => {
			const pageW = PAPER_SIZES_MM.a4.width;
			const pageH = PAPER_SIZES_MM.a4.height;
			const cardW = ID_CARD_MM.width;
			const cardH = ID_CARD_MM.height;
			const cardX = (pageW - cardW) / 2;

			const placed: PlacedImage[] = [];

			if (front && back) {
				const gapMm = 20;
				const topY = (pageH - (cardH * 2 + gapMm)) / 2;
				const frontFit = containInBox(front.width, front.height, cardX, topY, cardW, cardH);
				const backY = topY + cardH + gapMm;
				const backFit = containInBox(back.width, back.height, cardX, backY, cardW, cardH);

				placed.push({
					input: front,
					...frontFit,
					cutBoxMm: { x: cardX, yTop: topY, w: cardW, h: cardH, caption: 'Front Side' }
				});
				placed.push({
					input: back,
					...backFit,
					cutBoxMm: { x: cardX, yTop: backY, w: cardW, h: cardH, caption: 'Back Side' }
				});
			} else {
				const solo = front ?? back;
				if (!solo) return;
				const yTop = (pageH - cardH) / 2;
				const fit = containInBox(solo.width, solo.height, cardX, yTop, cardW, cardH);
				placed.push({
					input: solo,
					...fit,
					cutBoxMm: {
						x: cardX,
						yTop,
						w: cardW,
						h: cardH,
						caption: front ? 'Front Side' : 'Back Side'
					}
				});
			}

			plans.push({
				widthMm: pageW,
				heightMm: pageH,
				images: placed,
				footerNote: 'True scale: 85.6 x 53.98 mm (ISO ID-1) - Print at 100% / Actual Size'
			});
		};

		for (const item of images) {
			if (item.role === 'id-front') {
				if (insertPairIndex < 0) insertPairIndex = plans.length;
				idFronts.push(item);
				continue;
			}
			if (item.role === 'id-back') {
				if (insertPairIndex < 0) insertPairIndex = plans.length;
				idBacks.push(item);
				continue;
			}

			// Normal document or book page
			const { widthMm, heightMm } = resolvePageSizeMm(
				opts.paper,
				opts.orientation,
				item.width,
				item.height,
				margin
			);
			const effMargin = Math.min(margin, widthMm * 0.15, heightMm * 0.15);
			const fit = containInBox(
				item.width,
				item.height,
				effMargin,
				effMargin,
				widthMm - effMargin * 2,
				heightMm - effMargin * 2
			);
			plans.push({ widthMm, heightMm, images: [{ input: item, ...fit }] });
		}

		// Assemble paired ID card sheets and place them where the first ID card appeared
		const idPlans: PdfPagePlan[] = [];
		const maxPairs = Math.max(idFronts.length, idBacks.length);
		if (maxPairs > 0) {
			const originalLen = plans.length;
			for (let i = 0; i < maxPairs; i++) {
				flushIdSheet(idFronts[i], idBacks[i]);
			}
			while (plans.length > originalLen) {
				idPlans.unshift(plans.pop()!);
			}
			const at = Math.max(0, Math.min(plans.length, insertPairIndex));
			plans.splice(at, 0, ...idPlans);
		}

		return plans;
	}

	// Separate pages mode (every image gets its own sheet)
	for (const item of images) {
		if (item.role === 'id-front' || item.role === 'id-back') {
			const pageW = PAPER_SIZES_MM.a4.width;
			const pageH = PAPER_SIZES_MM.a4.height;
			const cardW = ID_CARD_MM.width;
			const cardH = ID_CARD_MM.height;
			const cardX = (pageW - cardW) / 2;
			const cardY = (pageH - cardH) / 2;
			const fit = containInBox(item.width, item.height, cardX, cardY, cardW, cardH);
			plans.push({
				widthMm: pageW,
				heightMm: pageH,
				images: [
					{
						input: item,
						...fit,
						cutBoxMm: {
							x: cardX,
							yTop: cardY,
							w: cardW,
							h: cardH,
							caption: item.role === 'id-front' ? 'Front Side' : 'Back Side'
						}
					}
				],
				footerNote: 'True scale: 85.6 x 53.98 mm (ISO ID-1) - Print at 100% / Actual Size'
			});
			continue;
		}

		const { widthMm, heightMm } = resolvePageSizeMm(
			opts.paper,
			opts.orientation,
			item.width,
			item.height,
			margin
		);
		const effMargin = Math.min(margin, widthMm * 0.15, heightMm * 0.15);
		const fit = containInBox(
			item.width,
			item.height,
			effMargin,
			effMargin,
			widthMm - effMargin * 2,
			heightMm - effMargin * 2
		);
		plans.push({ widthMm, heightMm, images: [{ input: item, ...fit }] });
	}

	return plans;
}

/**
 * Pure TypeScript PDF 1.4 generator embedding raw JPEG streams (/DCTDecode).
 * Tracks exact byte lengths for a strictly compliant xref table.
 */
export function buildPdfFromJpegs(
	images: PdfImageInput[],
	opts: PdfBuildOptions
): { bytes: Uint8Array; pageCount: number } {
	if (images.length === 0) {
		throw new Error('Cannot export an empty PDF.');
	}

	const plans = buildPagePlans(images, opts);
	const chunks: Uint8Array[] = [];
	let cursor = 0;

	const pushBytes = (bytes: Uint8Array) => {
		chunks.push(bytes);
		cursor += bytes.byteLength;
	};
	const pushStr = (s: string) => pushBytes(encoder.encode(s));

	// PDF 1.4 Header + binary marker
	pushStr('%PDF-1.4\n');
	pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

	const offsets: number[] = [0]; // index 0 unused (free head)
	let nextObjId = 1;

	const catalogId = nextObjId++;
	const pagesId = nextObjId++;
	const fontId = nextObjId++;
	const infoId = nextObjId++;

	// Reserve object IDs for every embedded image, content stream, and page dict
	const imgObjIds: number[] = images.map(() => nextObjId++);
	const imgIndexMap = new Map<PdfImageInput, number>();
	images.forEach((img, idx) => imgIndexMap.set(img, idx));

	const pageStreamIds: number[] = plans.map(() => nextObjId++);
	const pageObjIds: number[] = plans.map(() => nextObjId++);

	const writeObject = (id: number, body: string) => {
		offsets[id] = cursor;
		pushStr(`${id} 0 obj\n${body}\nendobj\n`);
	};

	// 1. Catalog
	writeObject(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

	// 2. Pages tree
	const kidsList = pageObjIds.map((id) => `${id} 0 R`).join(' ');
	writeObject(pagesId, `<< /Type /Pages /Kids [ ${kidsList} ] /Count ${plans.length} >>`);

	// 3. Built-in Helvetica font for optional captions & page numbers
	writeObject(fontId, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);

	// 4. Info metadata
	const safeTitle = escapePdfText(opts.title || 'LocalScanner Document');
	writeObject(infoId, `<< /Title (${safeTitle}) /Producer (LocalScanner) >>`);

	// 5. Image XObjects (raw JPEG streams)
	images.forEach((img, idx) => {
		const id = imgObjIds[idx];
		offsets[id] = cursor;
		pushStr(
			`${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpegBytes.byteLength} >>\nstream\n`
		);
		pushBytes(img.jpegBytes);
		pushStr('\nendstream\nendobj\n');
	});

	// 6. Content streams & Page dicts
	plans.forEach((plan, pIdx) => {
		const pageWpt = plan.widthMm * MM_TO_PT;
		const pageHpt = plan.heightMm * MM_TO_PT;
		const xObjEntries: string[] = [];
		const ops: string[] = [];

		plan.images.forEach((placed, localIdx) => {
			const globalIdx = imgIndexMap.get(placed.input)!;
			const refName = `Im${localIdx}`;
			xObjEntries.push(`/${refName} ${imgObjIds[globalIdx]} 0 R`);

			const xPt = placed.xMm * MM_TO_PT;
			const wPt = placed.wMm * MM_TO_PT;
			const hPt = placed.hMm * MM_TO_PT;
			const yPt = (plan.heightMm - placed.yTopMm - placed.hMm) * MM_TO_PT;

			ops.push(`q ${fmtPt(wPt)} 0 0 ${fmtPt(hPt)} ${fmtPt(xPt)} ${fmtPt(yPt)} cm /${refName} Do Q`);

			if (placed.cutBoxMm) {
				const cb = placed.cutBoxMm;
				const cx = cb.x * MM_TO_PT;
				const cw = cb.w * MM_TO_PT;
				const ch = cb.h * MM_TO_PT;
				const cy = (plan.heightMm - cb.yTop - cb.h) * MM_TO_PT;

				// Subtle dashed cut guide box
				ops.push(
					`q 0.58 0.64 0.72 RG 0.6 w [4 3] 0 d ${fmtPt(cx)} ${fmtPt(cy)} ${fmtPt(cw)} ${fmtPt(ch)} re S Q`
				);

				// Small label above the card slot
				const cap = escapePdfText(cb.caption);
				const labelY = cy + ch + 7;
				ops.push(
					`q BT /F1 8.5 Tf 0.39 0.45 0.55 rg ${fmtPt(cx)} ${fmtPt(labelY)} Td (${cap}) Tj ET Q`
				);
			}
		});

		if (plan.footerNote) {
			const note = escapePdfText(plan.footerNote);
			const approxWidth = note.length * 3.8;
			const fx = Math.max(20, (pageWpt - approxWidth) / 2);
			const fy = opts.pageNumbers ? 28 : 18;
			ops.push(`q BT /F1 7.5 Tf 0.45 0.50 0.58 rg ${fmtPt(fx)} ${fmtPt(fy)} Td (${note}) Tj ET Q`);
		}

		if (opts.pageNumbers) {
			const text = `${pIdx + 1} / ${plans.length}`;
			const approxW = text.length * 4.4;
			const px = Math.max(12, (pageWpt - approxW) / 2);
			ops.push(`q BT /F1 8.5 Tf 0.39 0.45 0.55 rg ${fmtPt(px)} 12.00 Td (${text}) Tj ET Q`);
		}

		const contentStr = ops.join('\n');
		const contentBytes = encoder.encode(contentStr);
		const streamId = pageStreamIds[pIdx];
		offsets[streamId] = cursor;
		pushStr(`${streamId} 0 obj\n<< /Length ${contentBytes.byteLength} >>\nstream\n`);
		pushBytes(contentBytes);
		pushStr('\nendstream\nendobj\n');

		const xObjDict = xObjEntries.join(' ');
		writeObject(
			pageObjIds[pIdx],
			`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [ 0 0 ${fmtPt(pageWpt)} ${fmtPt(pageHpt)} ] /Resources << /XObject << ${xObjDict} >> /Font << /F1 ${fontId} 0 R >> >> /Contents ${streamId} 0 R >>`
		);
	});

	// 7. XRef Table (strict 20-byte entries)
	const xrefOffset = cursor;
	const totalObjs = nextObjId;
	pushStr(`xref\n0 ${totalObjs}\n`);
	pushStr('0000000000 65535 f \n');
	for (let i = 1; i < totalObjs; i++) {
		pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
	}

	// 8. Trailer
	pushStr(
		`trailer\n<< /Size ${totalObjs} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
	);

	// Merge chunks into one contiguous Uint8Array
	const output = new Uint8Array(cursor);
	let pos = 0;
	for (const chunk of chunks) {
		output.set(chunk, pos);
		pos += chunk.byteLength;
	}

	return { bytes: output, pageCount: plans.length };
}
