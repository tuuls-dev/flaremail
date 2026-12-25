<script lang="ts">
	import { onDestroy } from "svelte";
	import type { Snippet } from "svelte";
	import type { Attachment } from "@flaremail/contracts";
	import Icon from "../../components/ui/Icon.svelte";
	import { downloadAttachment, formatFileSize } from "../../sdk/attachments";
	import { describeError } from "../../sdk/client";
	import {
		describeAttachmentType,
		getPreviewContentType,
		type PreviewSelection,
	} from "./preview-format";

	let {
		attachment,
		mailboxId,
		onpreview,
		actions,
	}: {
		attachment: Attachment;
		mailboxId: string;
		onpreview: (selection: PreviewSelection) => void;
		actions?: Snippet;
	} = $props();
	const previewType = $derived(getPreviewContentType(attachment));
	const visual = $derived.by(() => (previewType?.startsWith("image/") ? "image" : "attachment"));
	let downloading = $state(false);
	let errorMessage = $state("");
	let controller: AbortController | undefined;

	onDestroy(() => controller?.abort());

	async function saveFile() {
		const request = new AbortController();
		controller = request;
		downloading = true;
		errorMessage = "";

		try {
			await downloadAttachment(mailboxId, attachment.id, request.signal);
		} catch (error) {
			if (!request.signal.aborted) {
				errorMessage = describeError(error);
			}
		} finally {
			if (!request.signal.aborted) {
				downloading = false;
			}
		}
	}
</script>

{#snippet details()}
	<span class="file-icon"><Icon name={visual} size={17} /></span>
	<span class="file-description">
		<b title={attachment.filename}>{attachment.filename}</b>
		<small>{describeAttachmentType(attachment)} · {formatFileSize(attachment.size)}</small>
	</span>
{/snippet}

<div class="file-card">
	<div class="file-row">
		{#if previewType}
			<button
				type="button"
				class="file-main preview-action"
				aria-label={"Preview " + attachment.filename}
				onclick={(event) => onpreview({ attachment, trigger: event.currentTarget })}
			>
				{@render details()}<span class="preview-label">Preview</span>
			</button>
		{:else}
			<div class="file-main">{@render details()}</div>
		{/if}
		<button
			type="button"
			class="icon-button"
			aria-label={(downloading ? "Downloading " : "Download ") + attachment.filename}
			title="Download"
			disabled={downloading}
			onclick={saveFile}><Icon name={downloading ? "loader" : "download"} size={17} /></button
		>
		{@render actions?.()}
	</div>
	{#if errorMessage}<div class="file-error" role="alert">
			<span>{errorMessage}</span>
			<button class="button small subtle" onclick={saveFile} disabled={downloading}>Retry</button>
		</div>{/if}
</div>

<style>
	.file-card {
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		min-width: 0;
		background: var(--color-surface);
	}
	.file-row {
		display: flex;
		align-items: center;
		padding-right: 4px;
		min-width: 0;
	}
	.file-main {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		min-width: 0;
		padding: 8px;
		text-align: left;
	}
	.preview-action {
		border: 0;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text);
	}
	.preview-action:hover {
		background: var(--color-surface-subtle);
	}
	.file-icon {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		flex: none;
		border-radius: var(--radius-md);
		background: var(--color-surface-subtle);
		color: var(--color-muted);
	}
	.file-description {
		min-width: 0;
		flex: 1;
	}
	b,
	small {
		display: block;
	}
	b {
		font-size: 12px;
		font-weight: 600;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	small,
	.preview-label,
	.file-error {
		font-size: 11px;
	}
	small,
	.preview-label {
		color: var(--color-muted);
	}
	.file-row :global(.icon-button) {
		flex: none;
		min-width: 34px;
		min-height: 36px;
	}
	.file-error {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 8px 6px;
		color: var(--color-danger);
		overflow-wrap: anywhere;
	}
</style>
