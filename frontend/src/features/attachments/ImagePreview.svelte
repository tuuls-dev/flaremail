<script lang="ts">
	let { image, filename }: { image: Blob; filename: string } = $props();
	let source = $state("");
	let status = $state<"loading" | "ready" | "error">("loading");
	let actualSize = $state(false);
	let naturalWidth = $state(0);
	let naturalHeight = $state(0);
	let renderedWidth = $state(0);
	let renderedHeight = $state(0);

	$effect(() => {
		const objectUrl = URL.createObjectURL(image);
		source = objectUrl;
		status = "loading";
		actualSize = false;
		return () => URL.revokeObjectURL(objectUrl);
	});

	function measureImage(event: Event) {
		if (event.currentTarget instanceof HTMLImageElement) {
			naturalWidth = event.currentTarget.naturalWidth;
			naturalHeight = event.currentTarget.naturalHeight;
			status = "ready";
		}
	}
</script>

{#if status === "loading"}<p role="status">Opening image…</p>{/if}
{#if status === "error"}<p class="form-error" role="alert">
		This image couldn’t be displayed. Download the original to open it outside Flaremail.
	</p>{/if}
{#if source && status !== "error"}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (The zoomed scroll region needs keyboard access.) -->
	<div
		class="image-stage"
		class:actualSize
		hidden={status !== "ready"}
		role="region"
		aria-label="Image preview"
		tabindex={actualSize ? 0 : undefined}
	>
		<img
			src={source}
			alt={filename}
			bind:clientWidth={renderedWidth}
			bind:clientHeight={renderedHeight}
			onload={measureImage}
			onerror={() => (status = "error")}
		/>
	</div>
	{#if status === "ready" && (actualSize || naturalWidth > renderedWidth || naturalHeight > renderedHeight)}
		<div class="image-controls">
			<button class="button small subtle" onclick={() => (actualSize = !actualSize)}
				>{actualSize ? "Fit to window" : "Actual size"}</button
			>
		</div>
	{/if}
{/if}

<style>
	.image-stage {
		max-height: min(60dvh, 680px);
		overflow: auto;
		border-radius: var(--radius-md);
		background: var(--color-surface-subtle);
		overscroll-behavior: contain;
	}
	img {
		display: block;
		max-width: 100%;
		max-height: min(60dvh, 680px);
		margin-inline: auto;
		object-fit: contain;
	}
	.actualSize img {
		max-width: none;
		max-height: none;
	}
	.image-controls {
		margin-top: 8px;
	}
</style>
