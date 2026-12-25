<script lang="ts">
	import { localEngine } from "@embedpdf/engine";
	import { DocumentGate, Viewer } from "@embedpdf/svelte/runtime";
	import { Stage, stagePlugin } from "@embedpdf/svelte/stage";
	import { RenderLayer, renderPlugin } from "@embedpdf/svelte/render";
	let { bytes }: { bytes: Uint8Array<ArrayBuffer> } = $props();
	const plugins = [stagePlugin(), renderPlugin()];
	let zoom = $state<number | undefined>(undefined);
</script>

{#snippet starting()}<p role="status">Opening PDF…</p>{/snippet}
{#snippet failed()}<p class="form-error" role="alert">
		This PDF couldn’t be displayed. Download the original to open it outside Flaremail.
	</p>{/snippet}
<Viewer
	engine={() => localEngine()}
	{plugins}
	initialDocuments={[{ source: { kind: "bytes", bytes: bytes.slice() } }]}
	fallback={starting}
	error={failed}
>
	<DocumentGate fallback={starting} error={failed}>
		{#snippet locked()}<p class="form-error" role="alert">
				This PDF is password-protected. Download the original to unlock it.
			</p>{/snippet}
		<Stage bind:zoom style="height: min(61dvh, 680px); background: var(--color-surface-subtle)">
			<RenderLayer />
		</Stage>
		<div class="zoom-controls" aria-label="PDF zoom">
			<button
				class="button small subtle"
				aria-label="Zoom out"
				disabled={zoom === undefined || zoom <= 0.25}
				onclick={() => (zoom = Math.max(0.25, (zoom ?? 1) / 1.25))}>−</button
			>
			<span>{Math.round((zoom ?? 1) * 100)}%</span>
			<button
				class="button small subtle"
				aria-label="Zoom in"
				disabled={zoom === undefined || zoom >= 4}
				onclick={() => (zoom = Math.min(4, (zoom ?? 1) * 1.25))}>+</button
			>
		</div>
	</DocumentGate>
</Viewer>

<style>
	.zoom-controls {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
		font-size: 12px;
	}
</style>
