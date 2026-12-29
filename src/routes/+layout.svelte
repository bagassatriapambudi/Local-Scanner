<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import './layout.css';

	let { children }: { children: Snippet } = $props();

	let isAbout = $derived(page.url.pathname.startsWith('/about'));
</script>


<div class="flex min-h-screen flex-col bg-slate-50 text-slate-900">
	<header class="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
		<div class="mx-auto flex max-w-360 items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
			<a href={resolve('/')} class="flex items-center gap-2.5 text-slate-900 transition hover:opacity-90">
				<span
					class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs"
				>
					<svg
						class="h-5 w-5"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.1"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M4 8V6a2 2 0 0 1 2-2h2" />
						<path d="M20 8V6a2 2 0 0 0-2-2h-2" />
						<path d="M4 16v2a2 2 0 0 0 2 2h2" />
						<path d="M20 16v2a2 2 0 0 1-2 2h-2" />
						<path d="M7 12h10" />
					</svg>
				</span>
				<span class="leading-tight">
					<span class="block text-sm font-bold tracking-tight sm:text-base">LocalScanner</span>
					<span class="hidden text-[11px] font-medium text-slate-500 sm:block">
						Client-Side Document Scanner • Pure TypeScript
					</span>
				</span>
			</a>

			<div class="flex items-center gap-2 sm:gap-3">
				<span
					class="hidden items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 md:inline-flex"
				>
					<span class="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
					100% Local • Zero Upload
				</span>

				<nav class="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
					<a
						href={resolve('/')}
						class="rounded-md px-3 py-1.5 transition {!isAbout
							? 'bg-white text-slate-900 shadow-xs'
							: 'text-slate-600 hover:text-slate-900'}"
					>
						Scanner
					</a>
					<a
						href={resolve('/about')}
						class="rounded-md px-3 py-1.5 transition {isAbout
							? 'bg-white text-slate-900 shadow-xs'
							: 'text-slate-600 hover:text-slate-900'}"
					>
						About
					</a>
				</nav>
			</div>
		</div>
	</header>

	<main class="flex-1">
		{@render children()}
	</main>

	<footer
		class="border-t border-slate-200/70 bg-white px-4 py-3 text-center text-xs text-slate-500"
	>
		All perspective warping, shadow removal, filtering, and PDF/ZIP exports run locally in your
		browser. Zero files ever leave your device.
	</footer>
</div>
