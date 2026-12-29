<script lang="ts">
	import { tick, untrack } from 'svelte';

	interface Props {
		open: boolean;
		oncapture: (file: File) => void;
		onclose: () => void;
	}

	let { open, oncapture, onclose }: Props = $props();

	let videoEl = $state<HTMLVideoElement | null>(null);
	let videoReady = $state(false);
	let isStarting = $state(false);
	let activeStream: MediaStream | null = null;
	let startSeq = 0;

	let errorMsg = $state<string | null>(null);
	let facingMode = $state<'environment' | 'user'>('environment');
	let videoDevices = $state<MediaDeviceInfo[]>([]);
	let selectedDeviceId = $state('');
	let guide = $state<'none' | 'a4' | 'id'>('a4');
	let busy = $state(false);

	function stopStream() {
		startSeq += 1;
		if (activeStream) {
			activeStream.getTracks().forEach((t) => t.stop());
			activeStream = null;
		}
		videoReady = false;
		isStarting = false;
		if (videoEl) {
			videoEl.srcObject = null;
		}
	}

	async function requestCameraStream(options: {
		deviceId?: string;
		mode: 'environment' | 'user';
	}): Promise<MediaStream> {
		if (options.deviceId) {
			try {
				return await navigator.mediaDevices.getUserMedia({
					video: {
						deviceId: { exact: options.deviceId },
						width: { ideal: 1920 },
						height: { ideal: 1080 }
					},
					audio: false
				});
			} catch (err) {
				if (err instanceof DOMException && err.name === 'OverconstrainedError') {
					try {
						return await navigator.mediaDevices.getUserMedia({
							video: { deviceId: { exact: options.deviceId } },
							audio: false
						});
					} catch {
						return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
					}
				}
				throw err;
			}
		}

		try {
			return await navigator.mediaDevices.getUserMedia({
				video: {
					facingMode: { ideal: options.mode },
					width: { ideal: 1920 },
					height: { ideal: 1080 }
				},
				audio: false
			});
		} catch (err) {
			if (err instanceof DOMException && err.name === 'OverconstrainedError') {
				return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
			}
			throw err;
		}
	}

	async function refreshVideoDevices(currentStream: MediaStream, seq: number) {
		const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
		if (seq !== startSeq) return;
		const inputs = devices.filter((d) => d.kind === 'videoinput');
		videoDevices = inputs;

		const trackDeviceId = currentStream.getVideoTracks()[0]?.getSettings().deviceId;
		if (trackDeviceId && inputs.some((d) => d.deviceId === trackDeviceId)) {
			selectedDeviceId = trackDeviceId;
		} else if (!selectedDeviceId && inputs[0]?.deviceId) {
			selectedDeviceId = inputs[0].deviceId;
		}
	}

	async function startCamera(options?: { deviceId?: string; mode?: 'environment' | 'user' }) {
		const targetMode = options?.mode ?? facingMode;
		const targetDeviceId = options?.deviceId;

		stopStream();
		const seq = startSeq;
		errorMsg = null;
		isStarting = true;

		if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			isStarting = false;
			errorMsg = 'Camera API is unavailable in this browser context (HTTPS or localhost required).';
			return;
		}

		try {
			const media = await requestCameraStream({
				deviceId: targetDeviceId,
				mode: targetMode
			});

			if (seq !== startSeq || !open) {
				media.getTracks().forEach((t) => t.stop());
				return;
			}

			activeStream = media;

			if (!videoEl) await tick();
			if (seq !== startSeq || !open) {
				stopStream();
				return;
			}

			if (videoEl) {
				videoEl.srcObject = media;
				await videoEl.play().catch(() => {});
				if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
					videoReady = true;
				}
			}

			isStarting = false;
			await refreshVideoDevices(media, seq);
		} catch (err) {
			if (seq !== startSeq) return;
			isStarting = false;

			if (videoDevices.length === 0) {
				const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
				const inputs = devices.filter((d) => d.kind === 'videoinput');
				if (inputs.some((d) => d.deviceId)) {
					videoDevices = inputs;
				}
			}

			if (
				err instanceof DOMException &&
				(err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
			) {
				errorMsg =
					'Camera permission was denied. Please allow camera access in your browser settings and retry.';
			} else if (err instanceof DOMException && err.name === 'NotReadableError') {
				errorMsg =
					'This camera is already in use by another app or browser tab. Close it or choose another camera.';
			} else {
				errorMsg =
					err instanceof Error
						? `Unable to access camera: ${err.message}`
						: 'Camera permission was denied or no camera was found.';
			}
		}
	}

	$effect(() => {
		const isOpen = open;
		untrack(() => {
			if (isOpen) {
				void startCamera({ deviceId: selectedDeviceId || undefined, mode: facingMode });
			} else {
				stopStream();
			}
		});
		return () => {
			untrack(() => stopStream());
		};
	});

	function switchCamera() {
		if (videoDevices.length > 1) {
			const currentIdx = videoDevices.findIndex((d) => d.deviceId === selectedDeviceId);
			const nextDevice = videoDevices[(currentIdx + 1) % videoDevices.length];
			selectedDeviceId = nextDevice.deviceId;
			void startCamera({ deviceId: nextDevice.deviceId });
			return;
		}
		const nextMode = facingMode === 'environment' ? 'user' : 'environment';
		facingMode = nextMode;
		void startCamera({ mode: nextMode });
	}

	function handleDeviceChange(event: Event) {
		const select = event.currentTarget as HTMLSelectElement;
		const nextId = select.value;
		if (!nextId) return;
		selectedDeviceId = nextId;
		void startCamera({ deviceId: nextId });
	}

	function handleVideoLoaded() {
		if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
			videoReady = true;
		}
	}

	function captureFrame() {
		if (!videoEl || !activeStream || busy) return;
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
							onclick={() =>
								void startCamera({ deviceId: selectedDeviceId || undefined, mode: facingMode })}
							class="rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-slate-700"
						>
							Retry Camera
						</button>
					</div>
				{:else}
					<video
						bind:this={videoEl}
						autoplay
						playsinline
						muted
						onloadedmetadata={handleVideoLoaded}
						oncanplay={handleVideoLoaded}
						onplaying={handleVideoLoaded}
						class="h-full w-full object-contain"
					></video>

					{#if !videoReady}
						<div
							class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium text-slate-300"
						>
							{isStarting ? 'Starting camera...' : 'Waiting for video signal...'}
						</div>
					{/if}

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

				<div class="flex flex-wrap items-center gap-2">
					{#if videoDevices.length > 1}
						<select
							aria-label="Select camera"
							value={selectedDeviceId}
							onchange={handleDeviceChange}
							class="max-w-44 truncate rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs font-medium text-slate-200 focus:border-indigo-500 focus:outline-none"
						>
							{#each videoDevices as device, i (device.deviceId || i)}
								<option value={device.deviceId}>
									{device.label || `Camera ${i + 1}`}
								</option>
							{/each}
						</select>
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
						disabled={!videoReady || busy}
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
