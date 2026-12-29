<script lang="ts">
	import type { ScanPage, ScanRole } from '#lib/types/scanner.ts';

	interface Props {
		pages: ScanPage[];
		activeId: string | null;
		processingIds: Record<string, boolean>;
		onselect: (id: string) => void;
		onmove: (fromIndex: number, toIndex: number) => void;
		onrotate: (id: string) => void;
		onremove: (id: string) => void;
		onadd: () => void;
		onclear: () => void;
		oncamera?: () => void;
		oncameramobile?: () => void;
	}

	let {
		pages,
		activeId,
		processingIds,
		onselect,
		onmove,
		onrotate,
		onremove,
		onadd,
		onclear,
		oncamera,
		oncameramobile
	}: Props = $props();

	let dragFromIndex = $state<number | null>(null);
	let dropOverIndex = $state<number | null>(null);

	function roleBadge(role: ScanRole): { text: string; cls: string } | null {
		if (role === 'id-front') return { text: 'ID Front', cls: 'bg-blue-600 text-white' };
		if (role === 'id-back') return { text: 'ID Back', cls: 'bg-slate-700 text-white' };
		if (role === 'book') return { text: 'Book ×2', cls: 'bg-amber-500 text-slate-950' };
		return null;
	}

	function handleDragStart(index: number, event: DragEvent) {
		dragFromIndex = index;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', String(index));
		}
	}

	function handleDragOver(index: number, event: DragEvent) {
		if (dragFromIndex === null) return;
		event.preventDefault();
		dropOverIndex = index;
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
	}

	function handleDrop(index: number, event: DragEvent) {
		if (dragFromIndex === null) return;
		event.preventDefault();
		if (dragFromIndex !== index) {
			onmove(dragFromIndex, index);
		}
		dragFromIndex = null;
		dropOverIndex = null;
	}

	function handleDragEnd() {
		dragFromIndex = null;
		dropOverIndex = null;
	}
</script>

<section
	class="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs sm:p-4"
	aria-label="Scanned pages queue"
>
	<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<h2 class="text-xs font-semibold tracking-wide text-slate-700 uppercase">
				Pages ({pages.length})
			</h2>
			<span class="hidden text-[11px] text-slate-400 sm:inline">
				Drag thumbnails or use arrows to reorder
			</span>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			{#if oncameramobile}
				<button
					type="button"
					onclick={oncameramobile}
					class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 md:hidden"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-3.5 w-3.5 text-slate-500"
						aria-hidden="true"
					>
						<path
							d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"
						/>
						<circle cx="12" cy="13" r="3" />
					</svg>
					<span>Take Photo</span>
				</button>
			{/if}

			{#if oncamera}
				<button
					type="button"
					onclick={oncamera}
					class="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 md:inline-flex"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-3.5 w-3.5 text-slate-500"
						aria-hidden="true"
					>
						<path
							d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"
						/>
						<circle cx="12" cy="13" r="3" />
					</svg>
					<span>Take Photo</span>
				</button>
			{/if}

			<button
				type="button"
				onclick={onadd}
				class="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
			>
				<span>+ Add Pages</span>
			</button>
			<button
				type="button"
				onclick={onclear}
				class="cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50"
			>
				Clear All
			</button>
		</div>
	</div>

	<div class="flex gap-3 overflow-x-auto pb-1.5" role="list">
		{#each pages as item, index (item.id)}
			{const isActive = $derived(item.id === activeId)}
			{const isBusy = $derived(Boolean(processingIds[item.id]))}
			{const badge = $derived(roleBadge(item.role))}
			{const isDropTarget = $derived(dropOverIndex === index && dragFromIndex !== index)}
			<div
				role="listitem"
				draggable="true"
				ondragstart={(e) => handleDragStart(index, e)}
				ondragover={(e) => handleDragOver(index, e)}
				ondrop={(e) => handleDrop(index, e)}
				ondragend={handleDragEnd}
				class="group flex w-33 shrink-0 flex-col rounded-xl border-2 bg-slate-50 p-1.5 transition {isActive
					? 'border-indigo-600 bg-indigo-50/40 shadow-xs'
					: isDropTarget
						? 'border-dashed border-indigo-400 bg-indigo-50/20'
						: 'border-slate-200 hover:border-slate-300'}"
			>
				<button
					type="button"
					onclick={() => onselect(item.id)}
					aria-label="Select page {index + 1}: {item.name}"
					class="relative aspect-3/4 w-full overflow-hidden rounded-lg bg-slate-900 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
				>
					<img
						src={item.outputUrl ?? item.previewUrl}
						alt="Page {index + 1}"
						class="h-full w-full object-contain"
						draggable="false"
					/>

					<!-- Page number + detection dot -->
					<span
						class="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-md bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-xs"
					>
						<span
							class="h-1.5 w-1.5 rounded-full {item.detection?.detected
								? 'bg-emerald-400'
								: 'bg-amber-400'}"
							title={item.detection?.detected
								? `Auto-detected (${item.detection.strategy})`
								: 'Fallback full frame'}
						></span>
						{index + 1}
					</span>

					{#if badge}
						<span
							class="absolute right-1.5 bottom-1.5 rounded px-1.5 py-0.5 text-[9px] font-bold tracking-tight uppercase shadow-xs {badge.cls}"
						>
							{badge.text}
						</span>
					{/if}

					{#if isBusy}
						<div class="absolute inset-0 flex items-center justify-center bg-slate-950/45">
							<span
								class="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white"
							></span>
						</div>
					{/if}
				</button>

				<p class="mt-1.5 truncate px-0.5 text-[10px] font-medium text-slate-600" title={item.name}>
					{item.name}
				</p>

				<div class="mt-1 flex items-center justify-between gap-0.5">
					<div class="flex items-center gap-0.5">
						<button
							type="button"
							disabled={index === 0}
							onclick={() => onmove(index, index - 1)}
							title="Move left"
							aria-label="Move page {index + 1} left"
							class="rounded p-1 text-[11px] text-slate-500 transition hover:bg-slate-200 hover:text-slate-900 disabled:opacity-30"
						>
							←
						</button>
						<button
							type="button"
							disabled={index === pages.length - 1}
							onclick={() => onmove(index, index + 1)}
							title="Move right"
							aria-label="Move page {index + 1} right"
							class="rounded p-1 text-[11px] text-slate-500 transition hover:bg-slate-200 hover:text-slate-900 disabled:opacity-30"
						>
							→
						</button>
					</div>

					<div class="flex items-center gap-0.5">
						<button
							type="button"
							onclick={() => onrotate(item.id)}
							title="Rotate 90° clockwise"
							aria-label="Rotate page {index + 1} clockwise"
							class="rounded p-1 text-[11px] text-slate-500 transition hover:bg-slate-200 hover:text-slate-900"
						>
							↻
						</button>
						<button
							type="button"
							onclick={() => onremove(item.id)}
							title="Remove page"
							aria-label="Remove page {index + 1}"
							class="rounded p-1 text-[11px] text-rose-500 transition hover:bg-rose-100 hover:text-rose-700"
						>
							✕
						</button>
					</div>
				</div>
			</div>
		{/each}
	</div>
</section>
