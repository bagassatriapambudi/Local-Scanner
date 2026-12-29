<script lang="ts">
	interface Props {
		open: boolean;
		oncapture: (file: File) => void;
		onclose: () => void;
	}

	let { open, oncapture, onclose }: Props = $props();

	let videoEl = $state<HTMLVideoElement | null>(null);
	let stream = $state<MediaStream | null>(null);
	let errorMsg = $state<string | null>(null);
	let facingMode = $state<'environment' | 'user'>('environment');
	let guide = $state<'none' | 'a4' | 'id'>('a4');
	let hasMultipleCameras = $state(false);
	let busy = $state(false);

	function stopStream() {
		if (stream) {
			stream.getTracks().forEach((t) => t.stop());
			stream = null;
		}
		if (videoEl) {
			videoEl.srcObject = null;
		}
	}

	async function startCamera(mode: 'environment' | 'user') {
		stopStream();
		errorMsg = null;

		if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			errorMsg = 'Camera API is unavailable in this browser context (HTTPS or localhost required).';
			return;
		}

		try {
			const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
			hasMultipleCameras = devices.filter((d) => d.kind === 'videoinput').length > 1;

			const media = await navigator.mediaDevices.getUserMedia({
				video: {
					facingMode: { ideal: mode },
					width: { ideal: 1920 },
					height: { ideal: 1080 }
				},
				audio: false
			});

			if (!open) {
				media.getTracks().forEach((t) => t.stop());
				return;
			}

			stream = media;
			if (videoEl) {
				videoEl.srcObject = media;
				await videoEl.play().catch(() => {});
			}
		} catch (err) {
			errorMsg =
				err instanceof Error
					? `Unable to access camera: ${err.message}`
					: 'Camera permission was denied or no camera was found.';
		}
	}

	$effect(() => {
		if (open) {
			void startCamera(facingMode);
			return () => stopStream();
		} else {
			stopStream();
		}
	});


	async function switchCamera() {
		facingMode = facingMode === 'environment' ? 'user' : 'environment';
		await startCamera(facingMode);
	}

	function captureFrame() {
		if (!videoEl || !stream || busy) return;
		const vw = videoEl.videoWidth;
		const vh = videoEl.videoHeight;
		if (!vw || !vh) return;

		busy = true;
		const canvas = document.createElement('canvas');
		canvas.width = vw;
		canvas.height = vh;
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			busy = false;
			return;
		}
		ctx.drawImage(videoEl, 0, 0, vw, vh);

		canvas.toBlob(
			(blob) => {
				busy = false;
				if (!blob) return;
				const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
				const file = new File([blob], `camera-scan-${stamp}.jpg`, { type: 'image/jpeg' });
				oncapture(file);
			},
			'image/jpeg',
			0.93
		);
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') onclose();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
		role="dialog"
		aria-modal="true"
		aria-label="Capture document from camera"
	>
		<div
			class="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
		>
			<div class="flex items-center justify-between border-b border-slate-800 px-4 py-3">
				<div>
					<h2 class="text-sm font-semibold text-white">Camera Capture</h2>
					<p class="text-xs text-slate-400">
						Align your document flat against a contrasting background.
					</p>
				</div>
				<button
					type="button"
					onclick={onclose}
					class="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
				>
					Close
				</button>
			</div>

			<div class="relative aspect-video w-full bg-black">
				{#if errorMsg}
					<div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
						<p class="max-w-md text-sm text-rose-300">{errorMsg}</p>
						<button
							type="button"
							onclick={() => startCamera(facingMode)}
							class="rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-slate-700"
						>
							Retry Camera
						</button>
					</div>
				{:else}
					<video bind:this={videoEl} autoplay playsinline muted class="h-full w-full object-contain"
					></video>

					<!-- Framing guide overlays -->
					{#if guide === 'a4'}
						<div class="pointer-events-none absolute inset-0 flex items-center justify-center p-5">
							<div
								class="h-full max-w-full rounded-lg border-2 border-dashed border-white/60 shadow-[0_0_0_9999px_rgba(0,0,0,0.22)]"
								style="aspect-ratio: 210 / 297;"
							></div>
						</div>
					{:else if guide === 'id'}
						<div class="pointer-events-none absolute inset-0 flex items-center justify-center p-8">
							<div
								class="w-full max-w-sm rounded-xl border-2 border-dashed border-indigo-300/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.3)]"
								style="aspect-ratio: 85.6 / 53.98;"
							></div>
						</div>
					{/if}
				{/if}
			</div>

			<div
				class="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-4 py-3"
			>
				<div class="flex items-center gap-1.5">
					<span class="mr-1 text-[11px] font-medium text-slate-400">Guide:</span>
					{#each [{ id: 'none', label: 'Off' }, { id: 'a4', label: 'A4' }, { id: 'id', label: 'ID Card' }] as g (g.id)}
						<button
							type="button"
							onclick={() => (guide = g.id as 'none' | 'a4' | 'id')}
							class="rounded-md px-2.5 py-1 text-xs font-medium transition {guide === g.id
								? 'bg-indigo-600 text-white'
								: 'bg-slate-800 text-slate-300 hover:bg-slate-700'}"
						>
							{g.label}
						</button>
					{/each}
				</div>

				<div class="flex items-center gap-2">
					{#if hasMultipleCameras}
						<button
							type="button"
							onclick={switchCamera}
							class="rounded-lg bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
						>
							Flip Camera
						</button>
					{/if}
					<button
						type="button"
						disabled={!stream || busy}
						onclick={captureFrame}
						class="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
					>
						<span>{busy ? 'Capturing...' : 'Capture Photo'}</span>
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
