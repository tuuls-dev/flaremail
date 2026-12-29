/* eslint-disable no-await-in-loop -- Upload attachment chunks sequentially and stop immediately on failure. */
import {
	CHUNK_SIZE,
	MAX_DRAFT_ATTACHMENTS,
	MAX_MESSAGE_SIZE,
	estimateEncodedAttachmentSize,
	estimateEncodedBodySize,
} from "@flaremail/contracts";
import type { DraftInput, Draft, Attachment } from "@flaremail/contracts";
import { mutate, query, describeError } from "../../sdk/client";
type AttachmentTransfer = {
	id: string;
	source: File | Attachment;
	filename: string;
	size: number;
	status: "queued" | "uploading" | "saving" | "failed";
	progress: number;
	error: string;
	uploaded: Attachment | null;
};

export class ComposeModel {
	readonly id: string;
	readonly mailboxId: string;
	readonly replyToMessageId: string | null;
	version = 0;
	toText = $state("");
	ccText = $state("");
	bccText = $state("");
	subject = $state("");
	html = $state("");
	text = $state("");
	attachments = $state<Attachment[]>([]);
	attachmentIds = $state<string[]>([]);
	saveStatus = $state<"unsaved" | "saving" | "saved" | "error">("unsaved");
	errorMessage = $state("");
	sending = $state(false);
	transfers = $state<AttachmentTransfer[]>([]);
	detailsStatus = $state<"loading" | "ready" | "error">("ready");
	detailsError = $state("");
	uploading = $derived(this.transfers.some((transfer) => transfer.status !== "failed"));
	unavailableIds = $derived.by(() =>
		this.detailsStatus === "ready"
			? this.attachmentIds.filter(
					(id) => !this.attachments.some((attachment) => attachment.id === id),
				)
			: [],
	);
	overSizeLimit = $derived.by(() => this.estimateMessageSize() > MAX_MESSAGE_SIZE);
	locked = $state(false);
	private savedSignature = "";
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private savePromise: Promise<Draft> | null = null;
	private lastSavedDraft: Draft | null = null;
	private transferPromise: Promise<void> | null = null;
	private activeTransfer?: AbortController;
	private detailsRequest?: AbortController;
	private destroyed = false;
	constructor(initialDraft: DraftInput | Draft, sendStatus?: Draft["sendStatus"]) {
		this.id = initialDraft.id;
		this.mailboxId = initialDraft.mailboxId;
		this.replyToMessageId = initialDraft.replyToMessageId;
		this.version = initialDraft.version;
		this.toText = initialDraft.to.join(", ");
		this.ccText = initialDraft.cc.join(", ");
		this.bccText = initialDraft.bcc.join(", ");
		this.subject = initialDraft.subject;
		this.html = initialDraft.html;
		this.text = initialDraft.text;
		this.attachmentIds = initialDraft.attachmentIds;
		this.detailsStatus = this.attachmentIds.length ? "loading" : "ready";

		if ("updatedAt" in initialDraft) {
			this.lastSavedDraft = initialDraft;
			this.savedSignature = this.describeContent();
			this.saveStatus = "saved";
		}

		this.locked = sendStatus === "pending" || sendStatus === "unknown";

		if (this.locked) {
			this.errorMessage =
				"This draft has an unresolved send attempt. Check provider delivery logs before sending a new message.";
		}
	}
	get canAddAttachments() {
		return !this.locked && !this.sending && this.detailsStatus === "ready";
	}
	get canSend() {
		const blocked = [
			!this.canAddAttachments,
			this.transfers.length,
			this.unavailableIds.length,
			this.overSizeLimit,
		];
		return !blocked.some(Boolean);
	}
	describeContent(attachmentIds = this.attachmentIds) {
		return JSON.stringify([
			this.toText,
			this.ccText,
			this.bccText,
			this.subject,
			this.html,
			this.text,
			attachmentIds,
		]);
	}
	buildDraft(): DraftInput {
		return {
			id: this.id,
			mailboxId: this.mailboxId,
			version: this.version,
			to: parseRecipients(this.toText),
			cc: parseRecipients(this.ccText),
			bcc: parseRecipients(this.bccText),
			subject: this.subject,
			html: this.html,
			text: this.text,
			replyToMessageId: this.replyToMessageId,
			attachmentIds: this.attachmentIds,
		};
	}
	scheduleSave(signature: string) {
		if (this.locked || this.sending || signature === this.savedSignature) {
			return;
		}

		this.saveStatus = "unsaved";

		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}

		this.saveTimer = setTimeout(async () => {
			try {
				await this.save();
			} catch (error) {
				this.saveStatus = "error";
				this.errorMessage = describeError(error);
			}
		}, 900);
	}
	async loadAttachmentDetails() {
		if (!this.attachmentIds.length || this.destroyed) {
			return;
		}

		this.detailsRequest?.abort();
		const request = new AbortController();
		this.detailsRequest = request;
		this.detailsStatus = "loading";
		this.detailsError = "";

		try {
			const attachments = await query(
				"drafts.attachments",
				{ mailboxId: this.mailboxId, id: this.id },
				request.signal,
			);

			if (!request.signal.aborted) {
				this.attachments = attachments;
				this.detailsStatus = "ready";
			}
		} catch (error) {
			if (!request.signal.aborted) {
				this.detailsError = describeError(error);
				this.detailsStatus = "error";
			}
		}
	}
	async save(attachment?: Attachment): Promise<Draft> {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}

		while (this.savePromise) {
			await this.savePromise;
		}

		if (this.locked || this.destroyed) {
			const message = this.errorMessage || "The draft is no longer editable.";
			throw new Error(message);
		}

		const draftInput = this.buildDraft();

		if (attachment) {
			draftInput.attachmentIds = draftInput.attachmentIds.concat(attachment.id);
		}

		const signature = this.describeContent(draftInput.attachmentIds);

		if (signature === this.savedSignature && this.lastSavedDraft) {
			return this.lastSavedDraft;
		}

		this.saveStatus = "saving";
		this.savePromise = this.persistDraft(draftInput, signature, attachment);

		try {
			return await this.savePromise;
		} finally {
			this.savePromise = null;
		}
	}
	private async persistDraft(draftInput: DraftInput, signature: string, attachment?: Attachment) {
		try {
			const draft = await mutate("drafts.save", draftInput);
			this.version = draft.version;

			if (attachment) {
				this.attachmentIds = this.attachmentIds.concat(attachment.id);
				this.attachments = this.attachments.concat(attachment);
			}

			this.lastSavedDraft = draft;
			this.savedSignature = signature;
			this.saveStatus = this.describeContent() === signature ? "saved" : "unsaved";
			this.errorMessage = "";
			return draft;
		} catch (error) {
			this.saveStatus = "error";
			this.errorMessage = describeError(error);
			throw error;
		}
	}
	addAttachments(sources: (File | Attachment)[]) {
		if (!this.canAddAttachments || !sources.length) {
			return;
		}

		for (const source of sources) {
			this.transfers.push({
				id: crypto.randomUUID(),
				source,
				filename: source instanceof File ? source.name : source.filename,
				size: source.size,
				status: "queued",
				progress: 0,
				error: "",
				uploaded: null,
			});
		}

		this.startTransfers();
	}
	retryTransfer(transfer: AttachmentTransfer) {
		if (transfer.status !== "failed" || this.locked || this.sending) {
			return;
		}

		transfer.status = "queued";
		transfer.error = "";
		transfer.progress = 0;
		this.startTransfers();
	}
	removeTransfer(transfer: AttachmentTransfer) {
		if (transfer.status === "saving") {
			return;
		}

		if (transfer.status === "uploading") {
			this.activeTransfer?.abort();
		}

		this.transfers = this.transfers.filter((entry) => entry.id !== transfer.id);
	}
	async waitForTransfers() {
		while (this.transferPromise) {
			await this.transferPromise;
		}
	}
	private startTransfers() {
		if (!this.transferPromise && !this.destroyed) {
			this.transferPromise = this.processTransfers().finally(() => {
				this.transferPromise = null;

				if (this.transfers.some((transfer) => transfer.status === "queued")) {
					this.startTransfers();
				}
			});
		}
	}
	private async processTransfers() {
		while (!this.destroyed) {
			const transfer = this.transfers.find((entry) => entry.status === "queued");

			if (!transfer) {
				return;
			}

			const controller = new AbortController();
			this.activeTransfer = controller;
			transfer.status = "uploading";

			try {
				await this.completeTransfer(transfer, controller.signal);
				this.transfers = this.transfers.filter((entry) => entry.id !== transfer.id);
			} catch (error) {
				if (!controller.signal.aborted) {
					transfer.status = "failed";
					transfer.error = describeError(error);
				}
			} finally {
				this.activeTransfer = undefined;
			}
		}
	}
	private async completeTransfer(transfer: AttachmentTransfer, signal: AbortSignal) {
		this.validateAttachment(transfer.size);
		await this.save();
		signal.throwIfAborted();

		if (!transfer.uploaded) {
			const source = transfer.source;
			transfer.uploaded =
				source instanceof File
					? await this.uploadFile(source, transfer, signal)
					: await mutate("attachments.copy", {
							mailboxId: this.mailboxId,
							draftId: this.id,
							attachmentId: source.id,
						});
		}

		signal.throwIfAborted();
		transfer.status = "saving";
		await this.save(transfer.uploaded);
	}
	private estimateMessageSize() {
		const bodySize = estimateEncodedBodySize(this.subject, this.html, this.text);
		return this.attachments.reduce(
			(size, attachment) => size + estimateEncodedAttachmentSize(attachment.size),
			bodySize,
		);
	}
	private validateAttachment(size: number) {
		if (this.attachmentIds.length >= MAX_DRAFT_ATTACHMENTS) {
			const message =
				"A message can have up to " + MAX_DRAFT_ATTACHMENTS + " attachments. Remove one and retry.";
			throw new Error(message);
		}

		const estimatedSize = this.estimateMessageSize() + estimateEncodedAttachmentSize(size);

		if (estimatedSize > MAX_MESSAGE_SIZE) {
			throw new Error(
				"This file would exceed the 5 MiB sending limit. Remove a file or shorten your message and retry.",
			);
		}
	}
	private async uploadFile(file: File, transfer: AttachmentTransfer, signal: AbortSignal) {
		const attachment = await mutate("attachments.begin", {
			mailboxId: this.mailboxId,
			draftId: this.id,
			filename: file.name,
			contentType: file.type || "application/octet-stream",
			size: file.size,
		});

		for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
			signal.throwIfAborted();
			const chunkEnd = offset + CHUNK_SIZE;
			const bytes = new Uint8Array(await file.slice(offset, chunkEnd).arrayBuffer());
			signal.throwIfAborted();
			await mutate("attachments.upload", {
				mailboxId: this.mailboxId,
				id: attachment.id,
				index: offset / CHUNK_SIZE,
				bytes,
			});
			const completed = Math.min(chunkEnd, file.size);
			const progress = (completed / file.size) * 100;
			transfer.progress = Math.round(progress);
		}

		return attachment;
	}
	removeAttachment(attachmentId: string) {
		this.attachmentIds = this.attachmentIds.filter((id) => id !== attachmentId);
		this.attachments = this.attachments.filter((attachment) => attachment.id !== attachmentId);
	}
	async send() {
		if (!this.canSend) {
			return false;
		}

		this.sending = true;
		this.errorMessage = "";

		try {
			const draft = await this.save();
			const result = await mutate("mail.send", {
				mailboxId: this.mailboxId,
				draftId: this.id,
				version: draft.version,
				idempotencyKey: crypto.randomUUID(),
			});

			if (result.status !== "sent") {
				this.locked = result.status === "pending" || result.status === "unknown";
				this.errorMessage = result.error ?? "This message is still being processed.";
				return false;
			}

			return true;
		} catch (error) {
			this.errorMessage = describeError(error);

			if (error instanceof TypeError) {
				this.locked = true;
				this.errorMessage =
					"Connection lost during sending. Reopen this draft to check its status before trying again.";
			}

			return false;
		} finally {
			this.sending = false;
		}
	}
	async discard() {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}

		if (this.savePromise) {
			await this.savePromise;
		}

		await mutate("drafts.discard", {
			mailboxId: this.mailboxId,
			id: this.id,
			version: this.version,
		});
	}
	destroy() {
		this.destroyed = true;
		this.detailsRequest?.abort();
		this.activeTransfer?.abort();

		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}
	}
}

function parseRecipients(value: string) {
	return value
		.split(/[,;\n]/)
		.map((address) => address.trim())
		.filter(Boolean);
}
