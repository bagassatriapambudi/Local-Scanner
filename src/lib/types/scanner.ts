export interface Point {
	/** Normalized coordinate 0..1 relative to upright image width */
	x: number;
	/** Normalized coordinate 0..1 relative to upright image height */
	y: number;
}

/** Strictly ordered clockwise corners: [Top-Left, Top-Right, Bottom-Right, Bottom-Left] */
export type Quad = [Point, Point, Point, Point];

export type FilterMode = 'original' | 'magic' | 'color' | 'grayscale' | 'bw' | 'receipt';

export interface FilterSettings {
	mode: FilterMode;
	/** -100..100 */
	brightness: number;
	/** -100..100 */
	contrast: number;
	/** 0..100 */
	sharpness: number;
	/** Shadow removal / illumination normalization strength (0..100) */
	shadowStrength: number;
	/** Adaptive threshold cleanliness for B&W / Receipt (0..100; higher = cleaner bg) */
	bwSensitivity: number;
}

export interface WatermarkSettings {
	enabled: boolean;
	text: string;
	/** 0.05..0.6 */
	opacity: number;
	/** -60..60 degrees */
	angleDeg: number;
	/** Relative font scale (1..10) */
	size: number;
	color: string;
	tiled: boolean;
}

export type PaperPresetId = 'a4' | 'f4' | 'letter' | 'fit';
export type PageOrientation = 'auto' | 'portrait' | 'landscape';
export type AspectLock = 'auto' | 'a4' | 'f4' | 'letter' | 'id-card' | 'square';
export type OutputRotation = 0 | 90 | 180 | 270;
export type ScanRole = 'document' | 'id-front' | 'id-back' | 'book';
export type ExportFormat = 'pdf' | 'zip-jpg' | 'zip-png';
export type IdCardLayout = 'paired-a4' | 'separate-pages';

export interface PaperSizeMm {
	width: number;
	height: number;
	label: string;
}

export const PAPER_SIZES_MM: Record<Exclude<PaperPresetId, 'fit'>, PaperSizeMm> = {
	a4: { width: 210, height: 297, label: 'A4 (210 × 297 mm)' },
	f4: { width: 215, height: 330, label: 'F4 / Folio (215 × 330 mm)' },
	letter: { width: 215.9, height: 279.4, label: 'Letter (215.9 × 279.4 mm)' }
};

export const ID_CARD_MM = {
	width: 85.6,
	height: 53.98,
	label: 'ID Card / KTP (85.6 × 53.98 mm)'
} as const;

export const ASPECT_RATIOS: Record<Exclude<AspectLock, 'auto'>, number> = {
	a4: 210 / 297,
	f4: 215 / 330,
	letter: 215.9 / 279.4,
	'id-card': 85.6 / 53.98,
	square: 1
};

export interface ExportSettings {
	format: ExportFormat;
	paper: PaperPresetId;
	orientation: PageOrientation;
	/** Margin in millimeters for PDF output */
	marginMm: number;
	/** 0.45..0.96 */
	jpegQuality: number;
	/** Optional target max size in KB for PDF (null = no cap) */
	targetMaxKb: number | null;
	idCardLayout: IdCardLayout;
	filename: string;
	pageNumbers: boolean;
	watermark: WatermarkSettings;
}

export interface ExportResultInfo {
	filename: string;
	bytes: number;
	pageCount: number;
	usedQuality: number;
	warning?: string;
}

export type DetectionStrategy = 'desk-flood' | 'otsu-region' | 'edge-close' | 'fallback';

export interface DetectionResult {
	quad: Quad;
	/** 0..1 confidence score */
	confidence: number;
	detected: boolean;
	strategy: DetectionStrategy;
}

export interface ScanPage {
	id: string;
	name: string;
	role: ScanRole;
	/** Upright preview proxy image (max ~1300px) */
	previewUrl: string;
	previewWidth: number;
	previewHeight: number;
	/** Working master blob (max ~2400px) processed in Web Worker on export */
	masterBlob: Blob;
	masterWidth: number;
	masterHeight: number;
	/** Cached processed thumbnail/preview URL shown in page strip & viewer */
	outputUrl: string | null;
	outputWidth: number;
	outputHeight: number;
	/** Selected 4 corners (normalized 0..1 on upright image) */
	quad: Quad;
	/** History for quad adjustments */
	quadHistory: Quad[];
	quadFuture: Quad[];
	aspectLock: AspectLock;
	rotation: OutputRotation;
	filters: FilterSettings;
	detection: DetectionResult | null;
	/** Book split overlap percentage (0..0.12) */
	bookOverlap: number;
	/** True when outputUrl needs regeneration */
	dirty: boolean;
	/** Estimated processed byte size (JPEG at current quality) */
	estimatedBytes: number | null;
}

export const DEFAULT_QUAD: Quad = [
	{ x: 0.05, y: 0.05 },
	{ x: 0.95, y: 0.05 },
	{ x: 0.95, y: 0.95 },
	{ x: 0.05, y: 0.95 }
];

export const DEFAULT_FILTERS: FilterSettings = {
	mode: 'magic',
	brightness: 0,
	contrast: 8,
	sharpness: 25,
	shadowStrength: 85,
	bwSensitivity: 50
};

export const FILTER_PRESETS: Record<
	FilterMode,
	{ label: string; description: string; defaults: Partial<FilterSettings> }
> = {
	magic: {
		label: 'Magic Color',
		description: 'Shadow removal + crisp white paper + vibrant ink & stamps',
		defaults: { brightness: 0, contrast: 8, sharpness: 25, shadowStrength: 85 }
	},
	color: {
		label: 'Clean Color',
		description: 'Gentle illumination leveling while preserving original tones',
		defaults: { brightness: 4, contrast: 6, sharpness: 18, shadowStrength: 45 }
	},
	grayscale: {
		label: 'Grayscale',
		description: 'Even-lit black & white shades ideal for forms & photocopying',
		defaults: { brightness: 0, contrast: 12, sharpness: 22, shadowStrength: 88 }
	},
	bw: {
		label: 'Crisp B&W',
		description: 'Bradley–Roth adaptive thresholding for ultra-sharp text',
		defaults: { brightness: 0, contrast: 0, sharpness: 0, shadowStrength: 75, bwSensitivity: 50 }
	},
	receipt: {
		label: 'Receipt',
		description: 'Strong local contrast rescue for faded thermal receipts',
		defaults: { brightness: 0, contrast: 14, sharpness: 15, shadowStrength: 92, bwSensitivity: 42 }
	},
	original: {
		label: 'Original',
		description: 'Perspective warp only with raw colors intact',
		defaults: { brightness: 0, contrast: 0, sharpness: 0, shadowStrength: 0 }
	}
};

export function createDefaultWatermarkText(): string {
	const date = new Date().toLocaleDateString('en-GB', {
		day: '2-digit',
		month: 'short',
		year: 'numeric'
	});
	return `FOR VERIFICATION ONLY • ${date}`;
}

export const DEFAULT_WATERMARK: WatermarkSettings = {
	enabled: false,
	text: createDefaultWatermarkText(),
	opacity: 0.22,
	angleDeg: -28,
	size: 4,
	color: '#1e293b',
	tiled: true
};

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
	format: 'pdf',
	paper: 'a4',
	orientation: 'auto',
	marginMm: 6,
	jpegQuality: 0.82,
	targetMaxKb: null,
	idCardLayout: 'paired-a4',
	filename: 'LocalScanner-Document',
	pageNumbers: false,
	watermark: DEFAULT_WATERMARK
};

/** Serialized page payload sent to scanner.worker.ts for export */
export interface ExportJobPage {
	id: string;
	name: string;
	role: ScanRole;
	buffer: ArrayBuffer;
	mimeType: string;
	quad: Quad;
	aspectLock: AspectLock;
	rotation: OutputRotation;
	filters: FilterSettings;
	bookOverlap: number;
}

export type WorkerRequest =
	| {
			type: 'detect';
			id: string;
			width: number;
			height: number;
			pixels: ArrayBuffer;
	  }
	| {
			type: 'process';
			id: string;
			width: number;
			height: number;
			pixels: ArrayBuffer;
			quad: Quad;
			aspectLock: AspectLock;
			rotation: OutputRotation;
			filters: FilterSettings;
			maxOutputSide: number;
	  }
	| {
			type: 'export';
			id: string;
			pages: ExportJobPage[];
			settings: ExportSettings;
			maxOutputSide: number;
	  };

export type WorkerResponse =
	| {
			type: 'detect-result';
			id: string;
			result: DetectionResult;
	  }
	| {
			type: 'process-result';
			id: string;
			width: number;
			height: number;
			pixels: ArrayBuffer;
	  }
	| {
			type: 'export-progress';
			id: string;
			current: number;
			total: number;
			message: string;
	  }
	| {
			type: 'export-result';
			id: string;
			buffer: ArrayBuffer;
			mimeType: string;
			filename: string;
			pageCount: number;
			usedQuality: number;
			warning?: string;
	  }
	| {
			type: 'error';
			id: string;
			error: string;
	  };
