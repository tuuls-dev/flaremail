<script lang="ts">
	import { onDestroy } from "svelte";
	import type { Attachment } from "@flaremail/contracts";
	import Icon from "../../components/ui/Icon.svelte";
	import { describeError } from "../../sdk/client";
	import AttachmentCard from "./AttachmentCard.svelte";
	import AttachmentCount from "./AttachmentCount.svelte";
	import type { PreviewSelection } from "./preview-format";

	let {
		attachments,
		mailboxId,
		onpreview,
	}: {
		attachments: Attachment[];
		mailboxId: string;
		onpreview: (selection: PreviewSelection) => void;
	} = $props();
	let progress = $state<{ completed: number; total: number } | null>(null);
	let errorMessage = $state("");
	let controller: AbortController | undefined;

	onDestroy(() => controller?.abort());

	async function saveZip() {
		const selectedFiles = attachments.slice();
		const currentMailboxId = mailboxId;
		const request = new AbortController();
		controller = request;
		progress = { completed: 0, total: selectedFiles.length };
		errorMessage = "";

		try {
			const { downloadAttachmentZip } = await import("../../sdk/attachment-zip");
			request.signal.throwIfAborted();
			await downloadAttachmentZip(
				currentMailboxId,
				selectedFiles,
				(completed) => (progress = { completed, total: selectedFiles.length }),
				request.signal,
			);
		} catch (error) {
			if (!request.signal.aborted) {
				errorMessage = describeError(error);
			}
		} finally {
			if (!request.signal.aborted) {
				progress = null;
			}
		}
	}
</script>

<div class="attachment-group">
	<div class="attachment-toolbar">
		<AttachmentCount count={attachments.length} showLabel />
		{#if attachments.length > 1}
			<button class="button small subtle" onclick={saveZip} disabled={progress !== null}>
				<Icon name="download" size={14} />
				{errorMessage ? "Retry ZIP" : "Download all (.zip)"}
			</button>
		{/if}
	</div>
	{#if progress}<p class="caption" role="status">
			Preparing ZIP… {progress.completed} of {progress.total} files
		</p>{/if}
	{#if errorMessage}<p class="form-error" role="alert">{errorMessage}</p>{/if}
	<div class="attachment-grid">
		{#each attachments as attachment (attachment.id)}
			<AttachmentCard {attachment} {mailboxId} {onpreview} />
		{/each}
	</div>
</div>

<style>
	.attachment-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		margin-bottom: 6px;
	}
	.attachment-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
		gap: 8px;
	}
</style>
