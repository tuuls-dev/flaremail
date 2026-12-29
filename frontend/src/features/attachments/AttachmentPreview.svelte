<script lang="ts">
	import Dialog from "../../components/ui/Dialog.svelte";
	import Icon from "../../components/ui/Icon.svelte";
	import {
		downloadAttachment,
		downloadFile,
		formatFileSize,
		readAttachment,
	} from "../../sdk/attachments";
	import { describeError } from "../../sdk/client";
	import ImagePreview from "./ImagePreview.svelte";
	import {
		describeAttachmentType,
		getPreviewContentType,
		type PreviewSelection,
	} from "./preview-format";

	let {
		mailboxId,
		selection = $bindable(null),
	}: { mailboxId: string; selection?: PreviewSelection | null } = $props();
	let file = $state.raw<Awaited<ReturnType<typeof readAttachment>> | null>(null);
	let errorMessage = $state("");
	let downloadError = $state("");
	let downloading = $state(false);
	let attempt = $state(0);
	let controller: AbortController | undefined;
	let returnTarget: HTMLElement | null = null;
	const contentType = $derived.by(() => selection && getPreviewContentType(selection.attachment));

	$effect(() => {
		void attempt;
		const currentSelection = selection;
		const currentMailboxId = mailboxId;
		file = null;
		errorMessage = "";
		downloadError = "";
		downloading = false;

		if (!currentSelection) {
			return;
		}

		returnTarget = currentSelection.trigger;
		const attachmentId = currentSelection.attachment.id;
		const request = new AbortController();
		controller = request;

		async function loadPreview() {
			try {
				const attachment = await readAttachment(currentMailboxId, attachmentId, request.signal);

				if (!request.signal.aborted) file = attachment;
			} catch (error) {
				if (!request.signal.aborted) errorMessage = describeError(error);
			}
		}

		void loadPreview();
		return () => request.abort();
	});

	async function saveOriginal() {
		if (!selection || !controller || downloading) {
			return;
		}

		const { signal } = controller;
		downloading = true;
		downloadError = "";

		try {
			if (file) {
				downloadFile(new Blob([file.bytes], { type: "application/octet-stream" }), file.filename);
			} else {
				await downloadAttachment(mailboxId, selection.attachment.id, signal);
			}
		} catch (error) {
			if (!signal.aborted) {
				downloadError = describeError(error);
			}
		} finally {
			if (!signal.aborted) {
				downloading = false;
			}
		}
	}
</script>

<Dialog
	open={selection !== null}
	title={selection?.attachment.filename ?? "Attachment preview"}
	description={selection
		? describeAttachmentType(selection.attachment) +
			" · " +
			formatFileSize(selection.attachment.size)
		: ""}
	wide
	onclose={() => (selection = null)}
	returnFocusTo={() => returnTarget}
>
	{#if selection}
		<div class="preview">
			{#if errorMessage}<div class="form-error" role="alert">
					<p>{errorMessage}</p>
					<button class="button small" onclick={() => attempt++}>Retry preview</button>
				</div>
			{:else if !file}<p role="status">Loading attachment…</p>
			{:else if contentType === "application/pdf"}
				{#await import("./PdfPreview.svelte")}
					<p role="status">Starting PDF viewer…</p>
				{:then { default: PdfPreview }}
					<PdfPreview bytes={file.bytes} />
				{:catch}
					<p class="form-error" role="alert">
						The PDF viewer couldn’t start. Download the original to open it outside Flaremail.
					</p>
				{/await}
			{:else if contentType}
				<ImagePreview
					image={new Blob([file.bytes], { type: contentType })}
					filename={file.filename}
				/>
			{/if}

			{#if downloadError}<p class="form-error" role="alert">{downloadError}</p>{/if}
			<div class="preview-footer">
				<button class="button small" onclick={saveOriginal} disabled={downloading}>
					<Icon name="download" size={16} />
					{downloading ? "Downloading…" : "Download original"}
				</button>
			</div>
		</div>
	{/if}
</Dialog>

<style>
	.preview {
		min-width: 0;
	}
	.preview-footer {
		display: flex;
		justify-content: flex-end;
		margin-top: 16px;
	}
</style>
