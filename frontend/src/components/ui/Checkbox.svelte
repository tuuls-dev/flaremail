<script lang="ts">
	let {
		label,
		showLabel = false,
		checked = $bindable(false),
		indeterminate = false,
		disabled = false,
		onchange,
	}: {
		label: string;
		showLabel?: boolean;
		checked?: boolean;
		indeterminate?: boolean;
		disabled?: boolean;
		onchange?: () => void;
	} = $props();
</script>

<label class="checkbox" class:with-text={showLabel}>
	<input
		type="checkbox"
		aria-label={showLabel ? undefined : label}
		bind:checked
		bind:indeterminate
		{disabled}
		{onchange}
	/>
	<span class="indicator" aria-hidden="true"></span>
	{#if showLabel}<span>{label}</span>{/if}
</label>

<style>
	.checkbox {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		gap: 9px;
		min-width: 36px;
		min-height: 36px;
		cursor: pointer;
	}
	.with-text {
		justify-content: flex-start;
		padding-inline: 8px;
	}
	input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: inherit;
	}
	.indicator {
		display: grid;
		place-items: center;
		width: 17px;
		height: 17px;
		flex: none;
		border: 1px solid var(--color-faint);
		border-radius: 5px;
		background: var(--color-surface);
		color: var(--color-on-primary);
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			box-shadow 120ms ease;
	}
	.checkbox:hover input:not(:disabled) + .indicator {
		border-color: var(--color-primary);
		box-shadow: 0 0 0 4px var(--color-primary-light);
	}
	input:is(:checked, :indeterminate) + .indicator {
		background: var(--color-primary);
		border-color: var(--color-primary);
	}
	input:checked:not(:indeterminate) + .indicator::after {
		content: "";
		width: 5px;
		height: 8px;
		border: solid currentColor;
		border-width: 0 2px 2px 0;
		transform: translateY(-1px) rotate(45deg);
	}
	input:indeterminate + .indicator::after {
		content: "";
		width: 8px;
		border-top: 2px solid currentColor;
		border-radius: 1px;
	}
	input:focus-visible + .indicator {
		outline: 2px solid var(--color-primary);
		outline-offset: 3px;
	}
	.checkbox:has(input:disabled) {
		color: var(--color-muted);
		cursor: not-allowed;
	}
	input:disabled + .indicator {
		opacity: 0.45;
	}
	@media (max-width: 600px), (any-pointer: coarse) {
		.checkbox {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.indicator {
			transition: none;
		}
	}
	@media (forced-colors: active) {
		.indicator {
			forced-color-adjust: none;
			background: Canvas;
			border-color: CanvasText;
			color: HighlightText;
		}
		.checkbox:hover input:not(:disabled) + .indicator,
		input:is(:checked, :indeterminate) + .indicator {
			border-color: Highlight;
		}
		input:is(:checked, :indeterminate) + .indicator {
			background: Highlight;
		}
		input:focus-visible + .indicator {
			outline-color: Highlight;
		}
	}
</style>
