<script lang="ts">
	import Icon from "../../components/ui/Icon.svelte";
	let { count, showLabel = false }: { count: number; showLabel?: boolean } = $props();
	const label = $derived.by(() => count + (count === 1 ? " attachment" : " attachments"));
</script>

{#if count > 0}
	<span class="attachment-count" role="img" aria-label={label} title={label}>
		<Icon name="attachment" size={13} />{showLabel ? label : count}
	</span>
{/if}

<style>
	.attachment-count {
		color: var(--color-muted);
		display: inline-flex;
		align-items: center;
		gap: 3px;
		font-size: 11px;
		white-space: nowrap;
	}
</style>
