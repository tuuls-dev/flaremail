import {
	AppError,
	MAX_DRAFT_ATTACHMENTS,
	type Attachment,
	type Draft,
	type Params,
} from "@flaremail/contracts";
import {
	assertAttachmentComplete,
	assertDraftEditable,
	copyStoredAttachment,
	createDraftUpload,
	listMessageAttachments,
	mapAttachmentRecord,
	readMessageAttachmentChunk,
	requireMessageAttachment,
	writeUploadChunk,
} from "../mail/index";
import {
	findRecord,
	runInTransaction,
	type Database,
	type Executor,
} from "../../platform/database/client";
import { recordAuditEvent } from "../audit/index";
import { requireAgentMailbox, type AgentIdentity } from "./connections";
import { requireAgentDraft } from "./mail";

type MessageSelection = { mailboxId: string; messageId: string };
type MessageAttachmentSelection = MessageSelection & { attachmentId: string };
type DraftSelection = { mailboxId: string; draftId: string };
type PendingUpload = DraftSelection & { uploadId: string };
type DraftVersion = DraftSelection & { version: number };

// MCP must not overwrite uploads that webmail staged for the same draft.
const agentUploadPrefix = "mcp-upload-";

export async function listAgentMessageAttachments(
	database: Database,
	identity: AgentIdentity,
	input: MessageSelection & { offset: number },
) {
	await requireAgentMailbox(database, identity, input.mailboxId, "read");
	return listMessageAttachments(database, input);
}

export async function readAgentAttachmentChunk(
	database: Database,
	identity: AgentIdentity,
	input: MessageAttachmentSelection & { index: number },
) {
	await requireAgentMailbox(database, identity, input.mailboxId, "read");
	return readMessageAttachmentChunk(database, input);
}

async function requireEditableAgentDraft(
	database: Executor,
	identity: AgentIdentity,
	input: DraftSelection,
) {
	const access = await requireAgentDraft(database, identity, input);
	await assertDraftEditable(database, access.draft.id);
	return access;
}

function assertAttachmentSlot(draft: Draft) {
	if (draft.attachmentIds.length >= MAX_DRAFT_ATTACHMENTS) {
		throw new AppError(
			"VALIDATION",
			`A message may have at most ${MAX_DRAFT_ATTACHMENTS} attachments.`,
		);
	}
}

function assertAttachmentVersion(draft: Draft, version: number) {
	if (draft.version !== version) {
		throw new AppError("CONFLICT", "This draft changed in another tab. Reopen it before editing.");
	}
}

// The caller checks the draft version and send lock in this same write transaction.
async function appendDraftAttachment(
	database: Executor,
	access: Awaited<ReturnType<typeof requireAgentDraft>>,
	attachment: Attachment,
) {
	const { draft, mailbox, user } = access;
	const attachmentIds = draft.attachmentIds.concat(attachment.id);
	await database.execute({
		sql: "UPDATE drafts SET attachment_ids=?,updated_at=?,version=version+1 WHERE id=?",
		args: [JSON.stringify(attachmentIds), Date.now(), draft.id],
	});
	await recordAuditEvent(database, user.id, mailbox.orgId, "agent.draft_update", draft.id);
	return { draftId: draft.id, version: draft.version + 1, attachment };
}

export async function beginAgentDraftAttachment(
	database: Database,
	identity: AgentIdentity,
	input: Params<"attachments.begin">,
) {
	return runInTransaction(database, async (transaction) => {
		const { user, draft } = await requireEditableAgentDraft(transaction, identity, input);
		assertAttachmentSlot(draft);
		const uploadId = agentUploadPrefix + crypto.randomUUID();
		const attachment = await createDraftUpload(transaction, user.id, input, uploadId);
		return { uploadId, size: attachment.size };
	});
}

async function requirePendingUpload(
	database: Executor,
	draft: Draft,
	userId: string,
	uploadId: string,
) {
	if (!uploadId.startsWith(agentUploadPrefix) || draft.attachmentIds.includes(uploadId)) {
		throw new AppError("NOT_FOUND", "Pending attachment upload not found.");
	}

	const record = await findRecord(
		database,
		"SELECT * FROM blobs WHERE id=? AND mailbox_id=? AND owner_id=? AND draft_id=?",
		[uploadId, draft.mailboxId, userId, draft.id],
	);

	if (!record) {
		throw new AppError("NOT_FOUND", "Pending attachment upload not found.");
	}

	return mapAttachmentRecord(record);
}

export async function uploadAgentDraftAttachmentChunk(
	database: Database,
	identity: AgentIdentity,
	input: PendingUpload & { index: number; bytes: Uint8Array },
) {
	return runInTransaction(database, async (transaction) => {
		const { user, draft } = await requireEditableAgentDraft(transaction, identity, input);
		const attachment = await requirePendingUpload(transaction, draft, user.id, input.uploadId);
		await writeUploadChunk(transaction, attachment, input.index, input.bytes);
		return { ok: true as const };
	});
}

export async function finishAgentDraftAttachment(
	database: Database,
	identity: AgentIdentity,
	input: PendingUpload & DraftVersion,
) {
	return runInTransaction(database, async (transaction) => {
		const access = await requireEditableAgentDraft(transaction, identity, input);
		const { user, draft } = access;
		assertAttachmentVersion(draft, input.version);
		assertAttachmentSlot(draft);
		const attachment = await requirePendingUpload(transaction, draft, user.id, input.uploadId);
		await assertAttachmentComplete(transaction, attachment);
		return appendDraftAttachment(transaction, access, attachment);
	});
}

export async function copyAgentAttachmentToDraft(
	database: Database,
	identity: AgentIdentity,
	input: MessageAttachmentSelection & DraftVersion,
) {
	return runInTransaction(database, async (transaction) => {
		await requireAgentMailbox(transaction, identity, input.mailboxId, "read");
		const access = await requireEditableAgentDraft(transaction, identity, input);
		const { user, draft } = access;
		assertAttachmentVersion(draft, input.version);
		assertAttachmentSlot(draft);
		const source = await requireMessageAttachment(transaction, input);
		await assertAttachmentComplete(transaction, source);
		const attachment = await copyStoredAttachment(transaction, source, user.id, draft.id);
		return appendDraftAttachment(transaction, access, attachment);
	});
}
