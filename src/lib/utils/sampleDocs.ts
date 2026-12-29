import type { Quad } from '../types/scanner';
import { stampPerspectiveOnto } from './homography';

function drawWoodenDesk(ctx: CanvasRenderingContext2D, w: number, h: number): void {
	const grad = ctx.createLinearGradient(0, 0, w, h);
	grad.addColorStop(0, '#4f3a2a');
	grad.addColorStop(0.5, '#422f21');
	grad.addColorStop(1, '#312218');
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, w, h);

	// Subtle horizontal wood grain streaks
	ctx.save();
	for (let y = 0; y < h; y += 6) {
		ctx.fillStyle = y % 12 === 0 ? 'rgba(255,220,180,0.03)' : 'rgba(0,0,0,0.05)';
		ctx.fillRect(0, y, w, 2 + (y % 4));
	}
	ctx.restore();
}

function drawDropShadow(ctx: CanvasRenderingContext2D, w: number, h: number, quad: Quad): void {
	ctx.save();
	ctx.filter = 'blur(18px)';
	ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
	ctx.beginPath();
	ctx.moveTo(quad[0].x * w + 14, quad[0].y * h + 18);
	ctx.lineTo(quad[1].x * w + 14, quad[1].y * h + 18);
	ctx.lineTo(quad[2].x * w + 14, quad[2].y * h + 18);
	ctx.lineTo(quad[3].x * w + 14, quad[3].y * h + 18);
	ctx.closePath();
	ctx.fill();
	ctx.restore();
}

function canvasToBlob(canvas: HTMLCanvasElement, mime = 'image/jpeg', q = 0.92): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => {
				if (blob) resolve(blob);
				else reject(new Error('Failed to create sample image blob.'));
			},
			mime,
			q
		);
	});
}

function buildFlatInvoice(): ImageData {
	const w = 900;
	const h = 1260;
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d')!;

	// Warm off-white paper tint to test white balance + Magic Color
	ctx.fillStyle = '#f2ede2';
	ctx.fillRect(0, 0, w, h);

	// Header accent bar
	ctx.fillStyle = '#1e3a8a';
	ctx.fillRect(60, 60, w - 120, 10);

	ctx.fillStyle = '#0f172a';
	ctx.font = 'bold 42px system-ui, sans-serif';
	ctx.fillText('INVOICE #INV-2026-0418', 60, 145);

	ctx.fillStyle = '#475569';
	ctx.font = '24px system-ui, sans-serif';
	ctx.fillText('PT Nusantara Solusi Digital — Semarang, Indonesia', 60, 188);
	ctx.fillText('Date: 29 Dec 2026    •    Due: 12 Jan 2027', 60, 224);

	// Divider
	ctx.strokeStyle = '#cbd5e1';
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo(60, 260);
	ctx.lineTo(w - 60, 260);
	ctx.stroke();

	// Bill-to block
	ctx.fillStyle = '#334155';
	ctx.font = 'bold 22px system-ui, sans-serif';
	ctx.fillText('BILLED TO', 60, 315);
	ctx.font = '24px system-ui, sans-serif';
	ctx.fillText('Studio Kreatif Merah Putih', 60, 355);
	ctx.fillStyle = '#64748b';
	ctx.fillText('Jl. Pemuda No. 42, Jawa Tengah 50132', 60, 390);

	// Items table
	const tableY = 460;
	ctx.fillStyle = '#e2e8f0';
	ctx.fillRect(60, tableY, w - 120, 52);
	ctx.fillStyle = '#0f172a';
	ctx.font = 'bold 22px system-ui, sans-serif';
	ctx.fillText('Description', 82, tableY + 34);
	ctx.fillText('Qty', 550, tableY + 34);
	ctx.fillText('Amount', 690, tableY + 34);

	const rows: [string, string, string][] = [
		['UI/UX Design Audit & Prototyping', '1', 'Rp 2.500.000'],
		['Client-Side Web Utility Development', '1', 'Rp 6.000.000'],
		['Browser Compatibility & QA Testing', '2', 'Rp 1.800.000'],
		['Technical Documentation & Handover', '1', 'Rp 1.200.000']
	];

	ctx.font = '22px system-ui, sans-serif';
	rows.forEach(([desc, qty, amt], i) => {
		const ry = tableY + 52 + i * 68;
		ctx.fillStyle = i % 2 === 1 ? 'rgba(255,255,255,0.45)' : 'transparent';
		ctx.fillRect(60, ry, w - 120, 68);
		ctx.fillStyle = '#1e293b';
		ctx.fillText(desc, 82, ry + 42);
		ctx.fillText(qty, 565, ry + 42);
		ctx.fillText(amt, 665, ry + 42);
		ctx.strokeStyle = '#cbd5e1';
		ctx.beginPath();
		ctx.moveTo(60, ry + 68);
		ctx.lineTo(w - 60, ry + 68);
		ctx.stroke();
	});

	// Total summary
	ctx.fillStyle = '#0f172a';
	ctx.font = 'bold 30px system-ui, sans-serif';
	ctx.fillText('TOTAL PAID', 430, 860);
	ctx.fillStyle = '#1e3a8a';
	ctx.fillText('Rp 11.500.000', 630, 860);

	// Red rubber stamp ("LUNAS") to demonstrate color retention in Magic Color
	ctx.save();
	ctx.translate(250, 960);
	ctx.rotate(-0.2);
	ctx.strokeStyle = '#dc2626';
	ctx.lineWidth = 6;
	ctx.strokeRect(-115, -42, 230, 84);
	ctx.fillStyle = 'rgba(220, 38, 38, 0.9)';
	ctx.font = 'bold 42px system-ui, sans-serif';
	ctx.textAlign = 'center';
	ctx.fillText('LUNAS', 0, 14);
	ctx.restore();

	// Blue ballpoint signature
	ctx.save();
	ctx.strokeStyle = '#1d4ed8';
	ctx.lineWidth = 4;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.beginPath();
	ctx.moveTo(560, 1020);
	ctx.bezierCurveTo(585, 950, 625, 1045, 650, 985);
	ctx.bezierCurveTo(670, 935, 690, 1030, 725, 990);
	ctx.bezierCurveTo(750, 965, 765, 1010, 800, 995);
	ctx.stroke();
	ctx.fillStyle = '#334155';
	ctx.font = '20px system-ui, sans-serif';
	ctx.fillText('Authorized Signature', 580, 1065);
	ctx.restore();

	// Footer note
	ctx.fillStyle = '#64748b';
	ctx.font = '18px system-ui, sans-serif';
	ctx.fillText(
		'Sample synthetic document generated locally by LocalScanner for testing.',
		60,
		1190
	);

	// Soft realistic diagonal phone shadow across the bottom-right corner
	const shadow = ctx.createLinearGradient(280, 320, w, h);
	shadow.addColorStop(0, 'rgba(30,20,10,0)');
	shadow.addColorStop(0.55, 'rgba(30,20,10,0.08)');
	shadow.addColorStop(0.75, 'rgba(25,18,12,0.34)');
	shadow.addColorStop(1, 'rgba(20,15,10,0.44)');
	ctx.fillStyle = shadow;
	ctx.fillRect(0, 0, w, h);

	return ctx.getImageData(0, 0, w, h);
}

/** Generate a skewed, shadowed sample invoice resting on a wooden desk */
export async function createSampleDocumentFile(): Promise<File> {
	const w = 1360;
	const h = 1120;
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d')!;

	drawWoodenDesk(ctx, w, h);

	const skewedQuad: Quad = [
		{ x: 0.24, y: 0.09 },
		{ x: 0.72, y: 0.14 },
		{ x: 0.85, y: 0.91 },
		{ x: 0.16, y: 0.86 }
	];
	drawDropShadow(ctx, w, h, skewedQuad);

	const desk = ctx.getImageData(0, 0, w, h);
	const flatDoc = buildFlatInvoice();
	stampPerspectiveOnto(desk, flatDoc, skewedQuad);
	ctx.putImageData(desk, 0, 0);

	const blob = await canvasToBlob(canvas);
	return new File([blob], 'sample-skewed-invoice.jpg', { type: 'image/jpeg' });
}

function buildFlatSampleId(side: 'front' | 'back'): ImageData {
	const w = 856;
	const h = 540;
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d')!;

	const bg = ctx.createLinearGradient(0, 0, w, h);
	if (side === 'front') {
		bg.addColorStop(0, '#dbeafe');
		bg.addColorStop(1, '#eff6ff');
	} else {
		bg.addColorStop(0, '#e2e8f0');
		bg.addColorStop(1, '#f8fafc');
	}
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, w, h);

	ctx.strokeStyle = '#1e40af';
	ctx.lineWidth = 8;
	ctx.strokeRect(12, 12, w - 24, h - 24);

	if (side === 'front') {
		ctx.fillStyle = '#1e3a8a';
		ctx.font = 'bold 34px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText('SAMPLE ID CARD (FRONT)', w / 2, 74);
		ctx.font = '20px system-ui, sans-serif';
		ctx.fillText('NOT A REAL GOVERNMENT DOCUMENT', w / 2, 108);

		ctx.textAlign = 'left';
		ctx.fillStyle = '#0f172a';
		ctx.font = 'bold 28px monospace';
		ctx.fillText('ID  0000 1234 5678 9000', 55, 190);

		ctx.font = '24px system-ui, sans-serif';
		ctx.fillText('Name      : Budi Santoso (Dummy)', 55, 250);
		ctx.fillText('Birth     : Semarang, 01-01-1995', 55, 295);
		ctx.fillText('City      : Kota Semarang', 55, 340);
		ctx.fillText('Valid Thru: Lifetime (Demo)', 55, 385);

		// Dummy avatar box
		ctx.fillStyle = '#bfdbfe';
		ctx.fillRect(610, 175, 185, 230);
		ctx.fillStyle = '#1e40af';
		ctx.beginPath();
		ctx.arc(702, 250, 42, 0, Math.PI * 2);
		ctx.fill();
		ctx.beginPath();
		ctx.arc(702, 375, 72, Math.PI, 0);
		ctx.fill();
	} else {
		ctx.fillStyle = '#334155';
		ctx.font = 'bold 32px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText('SAMPLE ID CARD (BACK)', w / 2, 80);

		// Dummy magnetic stripe
		ctx.fillStyle = '#1e293b';
		ctx.fillRect(28, 125, w - 56, 76);

		ctx.textAlign = 'left';
		ctx.fillStyle = '#334155';
		ctx.font = '22px system-ui, sans-serif';
		ctx.fillText('Terms & Verification Notice:', 55, 260);
		ctx.fillText('• Used only to test LocalScanner ID Card paired A4 layout.', 55, 308);
		ctx.fillText('• True ISO ID-1 dimensions: 85.6 × 53.98 mm.', 55, 350);
		ctx.fillText('• Try enabling the verification watermark before export.', 55, 392);

		// Simple fake barcode bars
		ctx.fillStyle = '#0f172a';
		let bx = 55;
		for (let i = 0; i < 65; i++) {
			const bw = i % 3 === 0 ? 5 : i % 2 === 0 ? 3 : 2;
			ctx.fillRect(bx, 430, bw, 58);
			bx += bw + (i % 4 === 0 ? 6 : 3);
		}
	}

	return ctx.getImageData(0, 0, w, h);
}

/** Generate a pair of slightly tilted dummy ID cards (front + back) on a dark surface */
export async function createSampleIdCardFiles(): Promise<[File, File]> {
	const make = async (side: 'front' | 'back', quad: Quad, name: string) => {
		const w = 1200;
		const h = 840;
		const canvas = document.createElement('canvas');
		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext('2d')!;

		const bg = ctx.createRadialGradient(w / 2, h / 2, 100, w / 2, h / 2, 780);
		bg.addColorStop(0, '#334155');
		bg.addColorStop(1, '#0f172a');
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, w, h);

		drawDropShadow(ctx, w, h, quad);
		const desk = ctx.getImageData(0, 0, w, h);
		stampPerspectiveOnto(desk, buildFlatSampleId(side), quad);
		ctx.putImageData(desk, 0, 0);

		const blob = await canvasToBlob(canvas);
		return new File([blob], name, { type: 'image/jpeg' });
	};

	const front = await make(
		'front',
		[
			{ x: 0.14, y: 0.18 },
			{ x: 0.82, y: 0.12 },
			{ x: 0.88, y: 0.82 },
			{ x: 0.11, y: 0.86 }
		],
		'sample-id-front.jpg'
	);

	const back = await make(
		'back',
		[
			{ x: 0.18, y: 0.14 },
			{ x: 0.86, y: 0.2 },
			{ x: 0.83, y: 0.87 },
			{ x: 0.12, y: 0.8 }
		],
		'sample-id-back.jpg'
	);

	return [front, back];
}
