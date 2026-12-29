<script lang="ts">
	import {
		PAPER_SIZES_MM,
		createDefaultWatermarkText,
		type ExportFormat,
		type ExportResultInfo,
		type ExportSettings,
		type IdCardLayout,
		type PageOrientation,
		type PaperPresetId,
		type ScanPage
	} from '#lib/types/scanner.ts';
	import { formatBytes } from '#lib/utils/exifImage.ts';

	interface Props {
		open: boolean;
		pages: ScanPage[];
		settings: ExportSettings;
		exporting: boolean;
		progress: { current: number; total: number; message: string } | null;
		lastResult: ExportResultInfo | null;
		onchange: (next: ExportSettings) => void;
		onexport: () => void;
		onclose: () => void;
	}

	let {
		open,
		pages,
		settings,
		exporting,
		progress,
		lastResult,
		onchange,
		onexport,
		onclose
	}: Props = $props();

	let idFrontCount = $derived(pages.filter((p) => p.role === 'id-front').length);
	let idBackCount = $derived(pages.filter((p) => p.role === 'id-back').length);
	let hasIdCards = $derived(idFrontCount > 0 || idBackCount > 0);
	let bookCount = $derived(pages.filter((p) => p.role === 'book').length);

	let plannedOutputPages = $derived.by(() => {
		const docPages = pages.filter((p) => p.role === 'document').length + bookCount * 2;
		const idSheets =
			settings.format === 'pdf' && settings.idCardLayout === 'paired-a4'
				? Math.max(idFrontCount, idBackCount)
				: idFrontCount + idBackCount;
		return docPages + idSheets;
	});

	let roughEstimatedBytes = $derived.by(() => {
		if (pages.length === 0) return 0;
		const qualityRatio = Math.pow(settings.jpegQuality / 0.82, 1.35);
		let total = 0;
		for (const p of pages) {
			const base = p.estimatedBytes ?? 280 * 1024;
			if (settings.format === 'zip-png') {
				const pngMult = p.filters.mode === 'bw' || p.filters.mode === 'receipt' ? 0.55 : 2.8;
				total += base * pngMult;
			} else {
				total += base * qualityRatio;
			}
		}
		return Math.round(
			total + (settings.format === 'pdf' ? 6000 + plannedOutputPages * 1200 : 1024)
		);
	});

	function update<K extends keyof ExportSettings>(key: K, value: ExportSettings[K]) {
		onchange({ ...settings, [key]: value });
	}

	function updateWatermark<K extends keyof ExportSettings['watermark']>(
		key: K,
		value: ExportSettings['watermark'][K]
	) {
		onchange({
			...settings,
			watermark: { ...settings.watermark, [key]: value }
		});
	}

	function applyWatermarkPreset(kind: 'en' | 'id' | 'copy') {
		const date = new Date().toLocaleDateString('en-GB', {
			day: '2-digit',
			month: 'short',
			year: 'numeric'
		});
		const text =
			kind === 'en'
				? createDefaultWatermarkText()
				: kind === 'id'
					? `HANYA UNTUK VERIFIKASI • ${date}`
					: 'COPY • DO NOT DISTRIBUTE';
		onchange({
			...settings,
			watermark: { ...settings.watermark, enabled: true, text }
		});
	}

	function handleCustomMaxKb(event: Event) {
		const raw = (event.currentTarget as HTMLInputElement).value.trim();
		if (!raw) {
			update('targetMaxKb', null);
			return;
		}
		const n = Number(raw);
		if (Number.isFinite(n) && n >= 30) {
			update('targetMaxKb', Math.round(n));
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!open || exporting) return;
		if (event.key === 'Escape') onclose();
	}

	let extension = $derived(settings.format === 'pdf' ? '.pdf' : '.zip');
	let progressPct = $derived(
		progress && progress.total > 0
			? Math.min(100, Math.round((progress.current / progress.total) * 100))
			: 0
	);
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-xs sm:p-5"
		role="dialog"
		aria-modal="true"
		aria-label="Export scanned document"
	>
		<div
			class="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
		>
			<!-- Header -->
			<div class="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
				<div>
					<h2 class="text-base font-bold text-slate-900">Export Document</h2>
					<p class="text-xs text-slate-500">
						{pages.length} scan{pages.length === 1 ? '' : 's'} → {plannedOutputPages} output
						{settings.format === 'pdf' ? 'PDF page' : 'image'}{plannedOutputPages === 1 ? '' : 's'}
						• Est. {formatBytes(roughEstimatedBytes)}
					</p>
				</div>
				<button
					type="button"
					disabled={exporting}
					onclick={onclose}
					class="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
				>
					Close
				</button>
			</div>

			<!-- Scrollable Body -->
			<div class="flex-1 space-y-5 overflow-y-auto px-5 py-4">
				<!-- Format Tabs -->
				<div>
					<span class="mb-2 block text-xs font-semibold text-slate-700">Export Format</span>
					<div class="grid grid-cols-3 gap-2">
						{#each [{ id: 'pdf', title: 'PDF Document', sub: 'Multi-page printable' }, { id: 'zip-jpg', title: 'ZIP (JPG)', sub: 'Compact images' }, { id: 'zip-png', title: 'ZIP (PNG)', sub: 'Lossless sharp text' }] as opt (opt.id)}
							<button
								type="button"
								onclick={() => update('format', opt.id as ExportFormat)}
								class="rounded-xl border-2 px-3 py-2.5 text-left transition {settings.format ===
								opt.id
									? 'border-indigo-600 bg-indigo-50/70'
									: 'border-slate-200 bg-white hover:border-slate-300'}"
							>
								<span class="block text-xs font-bold text-slate-900">{opt.title}</span>
								<span class="block text-[10px] text-slate-500">{opt.sub}</span>
							</button>
						{/each}
					</div>
				</div>

				<!-- Filename -->
				<div>
					<label for="export-filename" class="mb-1.5 block text-xs font-semibold text-slate-700">
						File Name
					</label>
					<div
						class="flex items-center overflow-hidden rounded-lg border border-slate-300 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20"
					>
						<input
							id="export-filename"
							type="text"
							value={settings.filename}
							oninput={(e) => update('filename', (e.currentTarget).value)}
							class="w-full px-3 py-2 text-sm text-slate-900 focus:outline-none"
							placeholder="LocalScanner-Document"
						/>
						<span
							class="border-l border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500"
						>
							{extension}
						</span>
					</div>
				</div>

				<!-- PDF Layout Settings -->
				{#if settings.format === 'pdf'}
					<div
						class="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2"
					>
						<div>
							<label for="export-paper" class="mb-1 block text-xs font-semibold text-slate-700">
								Paper Size
							</label>
							<select
								id="export-paper"
								value={settings.paper}
								onchange={(e) =>
									update('paper', (e.currentTarget).value as PaperPresetId)}
								class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
							>
								<option value="a4">{PAPER_SIZES_MM.a4.label}</option>
								<option value="f4">{PAPER_SIZES_MM.f4.label}</option>
								<option value="letter">{PAPER_SIZES_MM.letter.label}</option>
								<option value="fit">Fit to Image (200 DPI)</option>
							</select>
						</div>

						<div>
							<label
								for="export-orientation"
								class="mb-1 block text-xs font-semibold text-slate-700"
							>
								Orientation
							</label>
							<select
								id="export-orientation"
								disabled={settings.paper === 'fit'}
								value={settings.orientation}
								onchange={(e) =>
									update(
										'orientation',
										(e.currentTarget).value as PageOrientation
									)}
								class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
							>
								<option value="auto">Auto (Match Scan)</option>
								<option value="portrait">Portrait</option>
								<option value="landscape">Landscape</option>
							</select>
						</div>

						<div>
							<div
								class="mb-1 flex items-center justify-between text-xs font-semibold text-slate-700"
							>
								<label for="export-margin">Page Margin</label>
								<span class="font-mono text-[11px] text-slate-500">{settings.marginMm} mm</span>
							</div>
							<input
								id="export-margin"
								type="range"
								min="0"
								max="20"
								step="1"
								value={settings.marginMm}
								oninput={(e) =>
									update('marginMm', Number((e.currentTarget).value))}
								class="w-full accent-indigo-600"
							/>
						</div>

						<div class="flex items-end pb-1">
							<label
								class="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700"
							>
								<input
									type="checkbox"
									checked={settings.pageNumbers}
									onchange={(e) =>
										update('pageNumbers', (e.currentTarget).checked)}
									class="h-4 w-4 rounded border-slate-300 accent-indigo-600"
								/>
								<span>Include page numbers (`1 / N`)</span>
							</label>
						</div>

						{#if hasIdCards}
							<div class="border-t border-slate-200 pt-3 sm:col-span-2">
								<span class="mb-1.5 block text-xs font-semibold text-slate-700">
									ID Card / KTP Layout (True Scale 85.6 × 53.98 mm)
								</span>
								<div class="grid grid-cols-2 gap-2">
									{#each [{ id: 'paired-a4', label: 'Paired on 1 A4', desc: 'Front & back with cut guides' }, { id: 'separate-pages', label: 'Separate A4 Pages', desc: 'One card side per sheet' }] as mode (mode.id)}
										<button
											type="button"
											onclick={() => update('idCardLayout', mode.id as IdCardLayout)}
											class="rounded-lg border px-3 py-2 text-left transition {settings.idCardLayout ===
											mode.id
												? 'border-indigo-600 bg-white ring-1 ring-indigo-600'
												: 'border-slate-200 bg-white/60 hover:bg-white'}"
										>
											<span class="block text-xs font-semibold text-slate-900">{mode.label}</span>
											<span class="block text-[10px] text-slate-500">{mode.desc}</span>
										</button>
									{/each}
								</div>
								<p class="mt-1.5 text-[11px] text-slate-500">
									Portrait-cropped ID cards are rotated horizontally automatically for ISO ID-1 A4
									printing.
								</p>
							</div>
						{/if}
					</div>
				{/if}

				<!-- Compression & Target Max Size -->
				{#if settings.format !== 'zip-png'}
					<div class="grid gap-4 sm:grid-cols-2">
						<div>
							<div
								class="mb-1 flex items-center justify-between text-xs font-semibold text-slate-700"
							>
								<label for="export-quality">JPEG Quality</label>
								<span class="font-mono text-[11px] text-indigo-700">
									{Math.round(settings.jpegQuality * 100)}%
								</span>
							</div>
							<input
								id="export-quality"
								type="range"
								min="0.45"
								max="0.96"
								step="0.01"
								value={settings.jpegQuality}
								oninput={(e) =>
									update('jpegQuality', Number((e.currentTarget).value))}
								class="w-full accent-indigo-600"
							/>
							<div class="mt-1 flex justify-between text-[10px] text-slate-400">
								<span>Smaller file</span>
								<span>Maximum detail</span>
							</div>
						</div>

						{#if settings.format === 'pdf'}
							<div>
								<label for="export-max-kb" class="mb-1 block text-xs font-semibold text-slate-700">
									Max PDF Size Limit (Optional)
								</label>
								<div class="mb-1.5 flex flex-wrap gap-1">
									{#each [{ val: null, label: 'No Limit' }, { val: 200, label: '200 KB' }, { val: 500, label: '500 KB' }, { val: 1000, label: '1 MB' }, { val: 2000, label: '2 MB' }] as preset (preset.label)}
										<button
											type="button"
											onclick={() => update('targetMaxKb', preset.val)}
											class="rounded-md border px-2 py-0.5 text-[10px] font-semibold transition {settings.targetMaxKb ===
											preset.val
												? 'border-indigo-600 bg-indigo-600 text-white'
												: 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'}"
										>
											{preset.label}
										</button>
									{/each}
								</div>
								<div class="flex items-center gap-1.5">
									<input
										id="export-max-kb"
										type="number"
										min="30"
										max="50000"
										placeholder="Custom KB (e.g. 750)"
										value={settings.targetMaxKb ?? ''}
										oninput={handleCustomMaxKb}
										class="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
									/>
									<span class="text-xs font-medium text-slate-500">KB</span>
								</div>
							</div>
						{/if}
					</div>
				{/if}

				<!-- Verification Watermark -->
				<div class="rounded-xl border border-slate-200 p-4">
					<div class="flex items-center justify-between gap-2">
						<div>
							<span class="block text-xs font-semibold text-slate-900">Verification Watermark</span>
							<span class="block text-[11px] text-slate-500">
								Recommended before sending KTP, NPWP, or sensitive documents.
							</span>
						</div>
						<label class="inline-flex cursor-pointer items-center gap-2">
							<input
								type="checkbox"
								checked={settings.watermark.enabled}
								onchange={(e) =>
									updateWatermark('enabled', (e.currentTarget).checked)}
								class="h-4 w-4 accent-indigo-600"
							/>
							<span class="text-xs font-semibold text-slate-700">
								{settings.watermark.enabled ? 'On' : 'Off'}
							</span>
						</label>
					</div>

					{#if settings.watermark.enabled}
						<div class="mt-3 space-y-3 border-t border-slate-100 pt-3">
							<div class="flex flex-wrap gap-1.5">
								<button
									type="button"
									onclick={() => applyWatermarkPreset('en')}
									class="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-200"
								>
									EN: Verification Only
								</button>
								<button
									type="button"
									onclick={() => applyWatermarkPreset('id')}
									class="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-200"
								>
									ID: Hanya Untuk Verifikasi
								</button>
								<button
									type="button"
									onclick={() => applyWatermarkPreset('copy')}
									class="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-200"
								>
									Copy / Do Not Distribute
								</button>
							</div>

							<input
								type="text"
								aria-label="Watermark text"
								value={settings.watermark.text}
								oninput={(e) =>
									updateWatermark('text', (e.currentTarget).value)}
								class="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
								placeholder="FOR VERIFICATION ONLY • 29 Dec 2026"
							/>

							<div class="grid gap-3 sm:grid-cols-3">
								<div>
									<div class="mb-0.5 flex justify-between text-[10px] font-semibold text-slate-600">
										<label for="wm-opacity">Opacity</label>
										<span>{Math.round(settings.watermark.opacity * 100)}%</span>
									</div>
									<input
										id="wm-opacity"
										type="range"
										min="0.06"
										max="0.55"
										step="0.01"
										value={settings.watermark.opacity}
										oninput={(e) =>
											updateWatermark(
												'opacity',
												Number((e.currentTarget).value)
											)}
										class="w-full accent-indigo-600"
									/>
								</div>

								<div>
									<div class="mb-0.5 flex justify-between text-[10px] font-semibold text-slate-600">
										<label for="wm-angle">Angle</label>
										<span>{settings.watermark.angleDeg}°</span>
									</div>
									<input
										id="wm-angle"
										type="range"
										min="-60"
										max="60"
										step="2"
										value={settings.watermark.angleDeg}
										oninput={(e) =>
											updateWatermark(
												'angleDeg',
												Number((e.currentTarget).value)
											)}
										class="w-full accent-indigo-600"
									/>
								</div>

								<div>
									<div class="mb-0.5 flex justify-between text-[10px] font-semibold text-slate-600">
										<label for="wm-size">Size</label>
										<span>{settings.watermark.size}</span>
									</div>
									<input
										id="wm-size"
										type="range"
										min="1"
										max="10"
										step="1"
										value={settings.watermark.size}
										oninput={(e) =>
											updateWatermark('size', Number((e.currentTarget).value))}
										class="w-full accent-indigo-600"
									/>
								</div>
							</div>

							<div class="flex flex-wrap items-center justify-between gap-3">
								<label
									class="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700"
								>
									<input
										type="checkbox"
										checked={settings.watermark.tiled}
										onchange={(e) =>
											updateWatermark('tiled', (e.currentTarget).checked)}
										class="h-4 w-4 accent-indigo-600"
									/>
									<span>Repeat diagonally across entire page</span>
								</label>

								<label class="flex items-center gap-2 text-xs font-medium text-slate-700">
									<span>Color:</span>
									<input
										type="color"
										value={settings.watermark.color}
										oninput={(e) =>
											updateWatermark('color', (e.currentTarget).value)}
										class="h-6 w-8 cursor-pointer rounded border border-slate-300 bg-white p-0.5"
									/>
								</label>
							</div>
						</div>
					{/if}
				</div>

				<!-- Progress / Result Feedback -->
				{#if exporting && progress}
					<div class="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
						<div
							class="mb-1.5 flex items-center justify-between text-xs font-semibold text-indigo-900"
						>
							<span>{progress.message}</span>
							<span>{progressPct}%</span>
						</div>
						<div class="h-2 overflow-hidden rounded-full bg-indigo-200/70">
							<div
								class="h-full rounded-full bg-indigo-600 transition-all duration-200"
								style="width: {progressPct}%;"
							></div>
						</div>
					</div>
				{:else if lastResult}
					<div
						class="rounded-xl border px-3.5 py-2.5 text-xs {lastResult.warning
							? 'border-amber-200 bg-amber-50 text-amber-900'
							: 'border-emerald-200 bg-emerald-50 text-emerald-900'}"
					>
						<p class="font-semibold">
							Saved <code>{lastResult.filename}</code> — {formatBytes(lastResult.bytes)} ({lastResult.pageCount}
							page{lastResult.pageCount === 1 ? '' : 's'}, quality {Math.round(
								lastResult.usedQuality * 100
							)}%)
						</p>
						{#if lastResult.warning}
							<p class="mt-0.5 text-[11px]">{lastResult.warning}</p>
						{/if}
					</div>
				{/if}
			</div>

			<!-- Footer -->
			<div
				class="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3"
			>
				<span class="text-[11px] text-slate-500">
					Rendered in Web Worker at up to 2400 px long edge
				</span>
				<div class="flex items-center gap-2">
					<button
						type="button"
						disabled={exporting}
						onclick={onclose}
						class="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-40"
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={exporting || pages.length === 0}
						onclick={onexport}
						class="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
					>
						{#if exporting}
							<span
								class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white"
							></span>
							<span>Exporting...</span>
						{:else}
							<span>Download {settings.format === 'pdf' ? 'PDF' : 'ZIP'}</span>
						{/if}
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
