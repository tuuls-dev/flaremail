<script lang="ts">
	import { onMount, onDestroy, untrack } from "svelte";
	import type { DraftInput, Draft, Mailbox, Attachment } from "@flaremail/contracts";
	import { blockNavigation } from "sv-router";
	import { toast } from "svelte-sonner";
	import Dialog from "../../components/ui/Dialog.svelte";
	import Icon from "../../components/ui/Icon.svelte";
	import RichEditor from "./RichEditor.svelte";
	import { ComposeModel } from "./model.svelte";
	import { formatFileSize } from "../../sdk/attachments";
	import AttachmentCard from "../attachments/AttachmentCard.svelte";
	import AttachmentPreview from "../attachments/AttachmentPreview.svelte";
	import type { PreviewSelection } from "../attachments/preview-format";
	import { describeError } from "../../sdk/client";
	import { formatShortcut, matchShortcut, hasOpenShortcutOverlay } from "../../keyboard/shortcuts";
	let {
		initialDraft,
		mailbox,
		forwardAttachments,
		sendStatus,
		onclose,
		onsent,
	}: {
		initialDraft: DraftInput | Draft;
		forwardAttachments?: Attachment[];
		mailbox: Mailbox;
		sendStatus?: Draft["sendStatus"];
		onclose: () => void;
		onsent: () => void;
	} = $props();
	const model = untrack(() => new ComposeModel(initialDraft, sendStatus));
	let open = $state(true);
	let showCc = $state(false);
	let discardOpen = $state(false);
	let closeUnsavedOpen = $state(false);
	let closeAttachmentsOpen = $state(false);
	let closing = $state(false);
	let preview = $state<PreviewSelection | null>(null);
	let dragDepth = $state(0);
	let fileInput: HTMLInputElement;
	const initialHtml = untrack(() => initialDraft.html);
	const busy = $derived.by(() => model.sending || closing);
	const canAddFiles = $derived.by(() => !closing && model.canAddAttachments);
	const cannotSend = $derived.by(() => closing || !model.canSend);
	$effect(() => {
		const signature = model.describeContent();
		untrack(() => model.scheduleSave(signature));
	});
	onMount(() => {
		showCc = initialDraft.cc.length > 0 || initialDraft.bcc.length > 0;
		void model.loadAttachmentDetails();

		if (forwardAttachments) {
			model.addAttachments(forwardAttachments);
		}

		return blockNavigation({
			beforeUnload() {
				return model.locked || (model.saveStatus === "saved" && !model.transfers.length);
			},
			async onNavigate() {
				if (busy || model.transfers.length) {
					return false;
				}

				if (model.locked) {
					return true;
				}

				try {
					await model.save();
					return true;
				} catch (error) {
					model.errorMessage = describeError(error);
					return false;
				}
			},
		});
	});

	onDestroy(() => model.destroy());

	function addLocalFiles(files: FileList) {
		if (!canAddFiles || !files.length) {
			return false;
		}

		model.addAttachments(Array.from(files));
		return true;
	}

	function dragContainsFiles(event: DragEvent) {
		return event.dataTransfer?.types.includes("Files") ?? false;
	}

	function enterComposer(event: DragEvent) {
		if (dragContainsFiles(event) && canAddFiles) {
			dragDepth++;
		}
	}

	function allowDrop(event: DragEvent) {
		if (dragContainsFiles(event) && event.dataTransfer) {
			event.preventDefault();
			event.dataTransfer.dropEffect = canAddFiles ? "copy" : "none";
		}
	}

	function dropFiles(event: DragEvent) {
		dragDepth = 0;
		const files = event.dataTransfer?.files;

		if (files?.length || dragContainsFiles(event)) {
			event.preventDefault();
			event.stopPropagation();

			if (files?.length) {
				addLocalFiles(files);
			}
		}
	}

	async function closeComposer(skipAttachmentWarning = false) {
		if (busy) {
			return;
		}

		if (model.locked) {
			onclose();
			return;
		}

		closing = true;
		closeAttachmentsOpen = false;

		try {
			await model.waitForTransfers();

			if (model.transfers.length && !skipAttachmentWarning) {
				closeAttachmentsOpen = true;
				return;
			}

			await model.save();
			onclose();
		} catch (error) {
			model.errorMessage = describeError(error);
			closeUnsavedOpen = true;
		} finally {
			closing = false;
		}
	}

	async function sendMessage() {
		if (!cannotSend && (await model.send())) {
			toast.success("Message accepted for delivery");
			onsent();
			onclose();
		}
	}

	async function discardMessage() {
		try {
			await model.discard();
			toast("Draft discarded");
			onclose();
		} catch (error) {
			model.errorMessage = describeError(error);
			discardOpen = false;
		}
	}

	function handleSendShortcut(event: KeyboardEvent) {
		const blocked = [
			cannotSend,
			discardOpen,
			closeUnsavedOpen,
			closeAttachmentsOpen,
			preview,
			!open,
		];

		if (blocked.some(Boolean) || matchShortcut(event, "composer") !== "send") {
			return;
		}

		const activeDialog =
			event.target instanceof HTMLElement ? event.target.closest('[role="dialog"]') : null;

		if (!activeDialog?.querySelector("#compose-to")) {
			return;
		}

		if (hasOpenShortcutOverlay(activeDialog)) {
			return;
		}

		event.preventDefault();
		void sendMessage();
	}
</script>

<svelte:window onkeydown={handleSendShortcut} />
<Dialog
	bind:open
	title={forwardAttachments ? "Forward message" : model.replyToMessageId ? "Reply" : "New message"}
	wide
	preventClose={busy}
	onrequestclose={() => {
		void closeComposer();
	}}
	><div
		class="composer"
		role="presentation"
		ondragenter={enterComposer}
		ondragleave={() => (dragDepth = Math.max(0, dragDepth - 1))}
		ondragover={allowDrop}
		ondropcapture={dropFiles}
	>
		{#if dragDepth && canAddFiles}<div class="drop-overlay" aria-hidden="true">
				<Icon name="attachment" size={25} />Drop files to attach
			</div>{/if}
		<div class="from-row">
			<span>From</span><span class="sender-chip"><Icon name="at" size={12} />{mailbox.address}</span
			><span class="save-status" aria-live="polite"
				>{model.saveStatus === "saving"
					? "Saving…"
					: model.saveStatus === "saved"
						? "Draft saved"
						: model.saveStatus === "error"
							? "Not saved"
							: "Unsaved changes"}</span
			>
		</div>
		<div class="recipient-row">
			<label for="compose-to">To</label><input
				id="compose-to"
				bind:value={model.toText}
				placeholder="name@example.com"
				disabled={model.locked || busy}
				autocomplete="off"
			/><button type="button" onclick={() => (showCc = !showCc)}
				>{showCc ? "Hide" : "Cc Bcc"}</button
			>
		</div>
		{#if showCc}<div class="recipient-row">
				<label for="compose-cc">Cc</label><input
					id="compose-cc"
					bind:value={model.ccText}
					disabled={model.locked || busy}
				/>
			</div>
			<div class="recipient-row">
				<label for="compose-bcc">Bcc</label><input
					id="compose-bcc"
					bind:value={model.bccText}
					disabled={model.locked || busy}
				/>
			</div>{/if}
		<div class="subject-row">
			<label class="sr-only" for="compose-subject">Subject</label><input
				id="compose-subject"
				bind:value={model.subject}
				placeholder="Subject"
				disabled={model.locked || busy}
				maxlength="998"
			/>
		</div>
		<RichEditor
			{initialHtml}
			onpastefiles={addLocalFiles}
			onchange={(html, text) => {
				model.html = html;
				model.text = text;
			}}
			disabled={model.locked || busy}
		/>
		<section class="compose-attachments" aria-label="Attachments">
			<div class="compose-attachment-toolbar">
				<button
					type="button"
					class="button small subtle"
					disabled={!canAddFiles}
					onclick={() => fileInput.click()}
				>
					<Icon name="attachment" size={17} />Attach files
				</button>
				<input
					class="sr-only"
					type="file"
					multiple
					tabindex="-1"
					bind:this={fileInput}
					disabled={!canAddFiles}
					onchange={(event) => {
						const input = event.currentTarget;

						if (input.files) {
							addLocalFiles(input.files);
						}

						input.value = "";
					}}
					aria-label="Choose attachments"
				/>
			</div>
			{#if model.detailsStatus === "loading"}<p class="caption" role="status">
					Loading attachments…
				</p>{/if}
			{#if model.detailsStatus === "error"}
				<div class="form-error" role="alert">
					<p>{model.detailsError}</p>
					<button class="button small" onclick={() => model.loadAttachmentDetails()}
						>Retry loading attachments</button
					>
				</div>
			{/if}
			{#if model.attachments.length || model.transfers.length || model.unavailableIds.length}
				<div class="compose-file-list">
					{#each model.attachments as attachment (attachment.id)}
						<AttachmentCard
							{attachment}
							mailboxId={model.mailboxId}
							onpreview={(selection) => (preview = selection)}
						>
							{#snippet actions()}
								<button
									type="button"
									class="icon-button"
									title="Remove attachment"
									aria-label={"Remove " + attachment.filename}
									disabled={model.locked || busy}
									onclick={() => model.removeAttachment(attachment.id)}
									><Icon name="close" size={16} /></button
								>
							{/snippet}
						</AttachmentCard>
					{/each}
					{#each model.unavailableIds as id (id)}
						<div class="transfer-row">
							<span>Attachment unavailable</span>
							<button
								class="button small subtle"
								disabled={model.locked || busy}
								onclick={() => model.removeAttachment(id)}>Remove</button
							>
						</div>
					{/each}
					{#each model.transfers as transfer (transfer.id)}
						<div class="transfer-row" class:failed={transfer.status === "failed"}>
							<Icon name="attachment" size={17} />
							<div class="transfer-details">
								<b title={transfer.filename}>{transfer.filename}</b>
								<small
									>{formatFileSize(transfer.size)} ·
									{transfer.status === "queued"
										? "Queued"
										: transfer.status === "saving"
											? "Saving to draft…"
											: transfer.status === "failed"
												? "Not attached"
												: transfer.source instanceof File
													? "Uploading…"
													: "Copying from message…"}</small
								>
								{#if transfer.status === "uploading" && transfer.source instanceof File}
									<progress
										value={transfer.progress}
										max="100"
										aria-label={"Uploading " + transfer.filename}
									></progress>
								{/if}
								{#if transfer.error}<p class="transfer-error" role="alert">{transfer.error}</p>{/if}
							</div>
							{#if transfer.status === "failed"}
								<button
									class="button small subtle"
									aria-label={"Retry " + transfer.filename}
									disabled={busy}
									onclick={() => model.retryTransfer(transfer)}>Retry</button
								>
							{/if}
							<button
								type="button"
								class="icon-button"
								title={transfer.status === "failed" ? "Remove attachment" : "Cancel attachment"}
								aria-label={(transfer.status === "failed" ? "Remove " : "Cancel ") +
									transfer.filename}
								disabled={transfer.status === "saving"}
								onclick={() => model.removeTransfer(transfer)}
								><Icon name="close" size={16} /></button
							>
						</div>
					{/each}
				</div>
			{/if}
		</section>
		{#if model.overSizeLimit}<p class="form-error" role="alert">
				This message exceeds the 5 MiB sending limit. Shorten it or remove an attachment.
			</p>{/if}
		{#if model.errorMessage}<div class="form-error" role="alert">{model.errorMessage}</div>{/if}
		<div class="compose-footer">
			<button class="button primary send-button" onclick={sendMessage} disabled={cannotSend}
				><Icon name="send" size={15} />{model.sending ? "Sending…" : "Send message"}<kbd
					>{formatShortcut("send")}</kbd
				></button
			><span class="footer-space"></span><button
				class="button subtle small"
				onclick={() => closeComposer()}
				disabled={busy}
				>{closing
					? model.uploading
						? "Finishing files…"
						: "Saving…"
					: model.locked
						? "Close"
						: "Save & close"}</button
			><button
				class="icon-button discard-button"
				aria-label="Discard draft"
				disabled={busy || model.locked || model.uploading}
				onclick={() => (discardOpen = true)}><Icon name="trash" size={17} /></button
			>
		</div>
	</div></Dialog
>
<Dialog
	bind:open={discardOpen}
	title="Discard this draft?"
	description="This permanently removes the draft. Sent mail and other conversations are not affected."
	><div class="form-actions">
		<button class="button" onclick={() => (discardOpen = false)}>Keep writing</button><button
			class="button danger"
			onclick={discardMessage}>Discard draft</button
		>
	</div></Dialog
>

<AttachmentPreview mailboxId={model.mailboxId} bind:selection={preview} />

<Dialog
	bind:open={closeAttachmentsOpen}
	title="Close without these files?"
	description="Files marked Not attached won’t be in the saved draft. Keep editing to retry, or close and keep the files that are already attached."
	><div class="form-actions">
		<button class="button" onclick={() => (closeAttachmentsOpen = false)}>Keep editing</button>
		<button class="button primary" onclick={() => closeComposer(true)}
			>Close without these files</button
		>
	</div></Dialog
>

<Dialog
	bind:open={closeUnsavedOpen}
	title="This version hasn’t been saved"
	description="Your local edits could not be saved. You can keep editing or deliberately leave this local version. The last saved server draft will be retained."
	><div class="form-actions">
		<button class="button" onclick={() => (closeUnsavedOpen = false)}>Keep editing</button><button
			class="button danger"
			onclick={onclose}>Leave without saving</button
		>
	</div></Dialog
>

<style>
	.composer {
		margin-top: -8px;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.from-row {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 11px;
		color: var(--color-muted);
		padding-bottom: 16px;
	}
	.sender-chip {
		display: flex;
		align-items: center;
		gap: 5px;
		background: var(--color-bg);
		padding: 5px 8px;
		border-radius: 5px;
		color: var(--color-text);
		font-size: 10px;
	}
	.save-status {
		margin-left: auto;
		font-size: 10px;
		color: var(--color-faint);
	}
	.recipient-row {
		display: flex;
		align-items: center;
		gap: 10px;
		border-top: 1px solid var(--color-border);
		padding: 11px 0;
		font-size: 12px;
	}
	.recipient-row label {
		width: 24px;
		color: var(--color-muted);
	}
	.recipient-row input {
		border: 0;
		outline: none;
		min-width: 0;
		flex: 1;
		background: transparent;
		color: var(--color-text);
		font-size: 12px;
	}
	.recipient-row button {
		font-size: 10px;
		border: 0;
		padding: 0;
		background: transparent;
		color: var(--color-muted);
	}
	.subject-row {
		border-top: 1px solid var(--color-border);
		border-bottom: 1px solid var(--color-border);
		padding: 13px 0;
	}
	.subject-row input {
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-text);
		font-size: 13px;
		font-weight: 550;
		width: 100%;
	}
	.compose-footer {
		display: flex;
		align-items: center;
		gap: 10px;
		border-top: 1px solid var(--color-border);
		padding-top: 18px;
		margin-top: 8px;
	}
	.send-button {
		font-size: 12px;
		min-height: 39px;
	}
	.send-button kbd {
		background: #ffffff20;
		border-color: #ffffff25;
		color: white;
		margin-left: 8px;
	}
	.footer-space {
		flex: 1;
	}
	.discard-button:hover {
		color: var(--color-danger);
	}
	.drop-overlay {
		position: absolute;
		inset: 0;
		z-index: 2;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		border: 2px dashed var(--color-primary);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		color: var(--color-primary);
		font-weight: 650;
		pointer-events: none;
	}
	.compose-attachments {
		margin: 8px 0;
	}
	.compose-file-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(255px, 100%), 1fr));
		gap: 8px;
		margin-top: 8px;
	}
	.transfer-row {
		display: flex;
		align-items: center;
		min-width: 0;
		gap: 6px;
		padding: 6px 8px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: 12px;
	}
	.transfer-details {
		flex: 1;
		min-width: 0;
	}
	.transfer-details b {
		display: block;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.transfer-details small {
		color: var(--color-muted);
	}
	.transfer-details progress {
		display: block;
		width: 100%;
		height: 5px;
		margin-top: 4px;
		accent-color: var(--color-primary);
	}
	.transfer-error {
		margin: 2px 0 0;
		color: var(--color-danger);
		overflow-wrap: anywhere;
		font-size: 11px;
	}
	.transfer-row.failed {
		border-color: var(--color-danger);
	}
	@media (max-width: 600px) {
		.from-row {
			flex-wrap: wrap;
			gap: 8px;
			align-items: flex-start;
		}
		.save-status {
			font-size: 9px;
			margin-left: 0;
			flex: 1 1 auto;
			text-align: right;
		}
		.sender-chip {
			max-width: min(100%, 220px);
			min-width: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.recipient-row button {
			min-height: 36px;
			padding: 4px 2px;
			flex-shrink: 0;
		}
		.send-button kbd {
			display: none;
		}
		.compose-footer {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto auto;
			gap: 6px;
			align-items: center;
			position: sticky;
			bottom: 0;
			background: var(--color-surface);
			padding-top: 14px;
			padding-bottom: 4px;
			margin-top: 4px;
		}
		.send-button {
			min-width: 0;
			width: 100%;
		}
		.footer-space {
			display: none;
		}
		.compose-footer > .button.subtle {
			min-height: 40px;
			padding-inline: 10px;
			white-space: nowrap;
		}
		.compose-footer > .icon-button {
			width: 40px;
			height: 40px;
		}
	}
	@media (max-width: 400px) {
		.send-button {
			font-size: 12px;
			padding-inline: 10px;
		}
		.compose-footer > .button.subtle {
			padding-inline: 8px;
			font-size: 11px;
		}
	}
</style>
