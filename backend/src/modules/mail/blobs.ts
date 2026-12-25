/* eslint-disable no-await-in-loop -- Sequential transaction operations and bounded binary transfers must not execute concurrently. */
import { AppError, CHUNK_SIZE } from "@flaremail/contracts";
import type { Attachment, User, Params } from "@flaremail/contracts";
import type { Executor, Database } from "../../platform/database/client";
import {
	findRecord,
	readStringField,
	readNumberField,
	runInTransaction,
} from "../../platform/database/client";
import { requireMailbox } from "../mailboxes/index";

export async function putBlob(
	transactionDatabase: Executor,
	mailboxId: string,
	bytes: Uint8Array,
	metadata: { filename: string; contentType: string; contentId?: string },
): Promise<Attachment> {
	const id = crypto.randomUUID();
	await transactionDatabase.execute({
		sql: "INSERT INTO blobs (id,mailbox_id,filename,content_type,size,content_id,created_at) VALUES (?,?,?,?,?,?,?)",
		args: [
			id,
			mailboxId,
			metadata.filename,
			metadata.contentType,
			bytes.length,
			metadata.contentId ?? null,
			Date.now(),
		],
	});

	for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
		const chunkEnd = offset + CHUNK_SIZE;
		await transactionDatabase.execute({
			sql: "INSERT INTO blob_chunks (blob_id,chunk_index,bytes) VALUES (?,?,?)",
			args: [id, offset / CHUNK_SIZE, bytes.slice(offset, chunkEnd)],
		});
	}

	return {
		id,
		filename: metadata.filename,
		contentType: metadata.contentType,
		size: bytes.length,
		contentId: metadata.contentId ?? null,
	};
}

export function mapAttachmentRecord(record: import("@libsql/client").Row): Attachment {
	return {
		id: readStringField(record, "id"),
		filename: readStringField(record, "filename"),
		contentType: readStringField(record, "content_type"),
		size: readNumberField(record, "size"),
		contentId: record.content_id ? readStringField(record, "content_id") : null,
	};
}

type MessageAttachment = {
	mailboxId: string;
	messageId?: string;
	attachmentId: string;
};

const messageAttachmentRecords = `FROM message_attachments a
	JOIN messages m ON m.id=a.message_id
	JOIN blobs b ON b.id=a.blob_id AND b.mailbox_id=m.mailbox_id`;

// Call after authorizing read access to the mailbox.
export async function listMessageAttachments(
	database: Executor,
	input: { mailboxId: string; messageId: string; offset: number },
) {
	const message = await findRecord(
		database,
		"SELECT id FROM messages WHERE id=? AND mailbox_id=?",
		[input.messageId, input.mailboxId],
	);

	if (!message) {
		throw new AppError("NOT_FOUND", "Message not found in this inbox.");
	}

	const pageSize = 32;
	const extraRowLimit = pageSize + 1;
	const result = await database.execute({
		sql: `SELECT b.* ${messageAttachmentRecords} WHERE m.mailbox_id=? AND a.message_id=?
			ORDER BY a.blob_id LIMIT ? OFFSET ?`,
		args: [input.mailboxId, input.messageId, extraRowLimit, input.offset],
	});
	return {
		attachments: result.rows.slice(0, pageSize).map(mapAttachmentRecord),
		nextOffset: result.rows.length > pageSize ? input.offset + pageSize : null,
	};
}

export async function requireMessageAttachment(database: Executor, input: MessageAttachment) {
	const messageId = input.messageId ?? null;
	const attachment = await findRecord(
		database,
		`SELECT b.* ${messageAttachmentRecords}
			WHERE b.id=? AND m.mailbox_id=? AND (? IS NULL OR a.message_id=?) LIMIT 1`,
		[input.attachmentId, input.mailboxId, messageId, messageId],
	);

	if (!attachment) {
		throw new AppError("NOT_FOUND", "Original attachment not found.");
	}

	return mapAttachmentRecord(attachment);
}

async function readStoredChunk(
	database: Executor,
	attachmentId: string,
	index: number,
	expectedSize: number,
) {
	const chunk = await findRecord(
		database,
		"SELECT bytes FROM blob_chunks WHERE blob_id=? AND chunk_index=?",
		[attachmentId, index],
	);

	if (!(chunk?.bytes instanceof ArrayBuffer)) {
		throw new AppError("CONFLICT", "This attachment has not finished uploading.");
	}

	const bytes = new Uint8Array(chunk.bytes);

	if (bytes.length !== expectedSize) {
		throw new AppError("CONFLICT", "Attachment is incomplete.");
	}

	return bytes;
}

// Unlike webmail's general blob download, this only serves files linked to the selected message.
export async function readMessageAttachmentChunk(
	database: Executor,
	input: Required<MessageAttachment> & { index: number },
) {
	const attachment = await requireMessageAttachment(database, input);
	const remainingSize = attachment.size - input.index * CHUNK_SIZE;
	const emptyAttachment = attachment.size === 0 && input.index === 0;

	if (remainingSize <= 0 && !emptyAttachment) {
		throw new AppError("NOT_FOUND", "Chunk not found.");
	}

	const expectedSize = Math.min(CHUNK_SIZE, remainingSize);
	const bytes = emptyAttachment
		? new Uint8Array()
		: await readStoredChunk(database, attachment.id, input.index, expectedSize);
	return {
		attachment,
		bytes,
		nextIndex: remainingSize > CHUNK_SIZE ? input.index + 1 : null,
	};
}

export async function readBlob(database: Executor, id: string): Promise<Uint8Array> {
	const blob = await findRecord(database, "SELECT size FROM blobs WHERE id=?", [id]);

	if (!blob) {
		throw new AppError("NOT_FOUND", "Attachment not found.");
	}

	const size = readNumberField(blob, "size");
	const bytes = new Uint8Array(size);

	for (let offset = 0; offset < size; offset += CHUNK_SIZE) {
		const remainingSize = size - offset;
		const expectedSize = Math.min(CHUNK_SIZE, remainingSize);
		const index = offset / CHUNK_SIZE;
		const content = await readStoredChunk(database, id, index, expectedSize);
		bytes.set(content, offset);
	}

	return bytes;
}

export async function beginUpload(
	database: Database,
	user: User | null,
	input: Params<"attachments.begin">,
) {
	await requireMailbox(database, user, input.mailboxId);
	const draft = await findRecord(
		database,
		"SELECT id FROM drafts WHERE id=? AND mailbox_id=? AND author_id=?",
		[input.draftId, input.mailboxId, user!.id],
	);

	if (!draft) {
		throw new AppError("NOT_FOUND", "Save the draft before adding attachments.");
	}

	return createDraftUpload(database, user!.id, input);
}

// Call after authorizing edits to the destination draft.
export async function createDraftUpload(
	database: Executor,
	userId: string,
	input: Params<"attachments.begin">,
	attachmentId: string = crypto.randomUUID(),
) {
	await database.execute({
		sql: "INSERT INTO blobs (id,mailbox_id,owner_id,draft_id,filename,content_type,size,created_at) VALUES (?,?,?,?,?,?,?,?)",
		args: [
			attachmentId,
			input.mailboxId,
			userId,
			input.draftId,
			input.filename,
			input.contentType,
			input.size,
			Date.now(),
		],
	});
	return {
		id: attachmentId,
		filename: input.filename,
		contentType: input.contentType,
		size: input.size,
		contentId: null,
	};
}

export async function writeUploadChunk(
	database: Executor,
	attachment: { id: string; size: number },
	index: number,
	bytes: Uint8Array,
) {
	const bytesRemaining = attachment.size - index * CHUNK_SIZE;
	const expectedSize = Math.min(CHUNK_SIZE, bytesRemaining);

	if (bytes.length !== expectedSize || expectedSize <= 0) {
		throw new AppError("VALIDATION", "Unexpected attachment chunk size.");
	}

	await database.execute({
		sql: "INSERT INTO blob_chunks (blob_id,chunk_index,bytes) VALUES (?,?,?) ON CONFLICT(blob_id,chunk_index) DO UPDATE SET bytes=excluded.bytes",
		args: [attachment.id, index, bytes],
	});
}

export async function assertAttachmentComplete(database: Executor, attachment: Attachment) {
	const unroundedChunkCount = attachment.size / CHUNK_SIZE;
	const chunkCount = Math.ceil(unroundedChunkCount);
	const validChunks = await findRecord(
		database,
		`SELECT COUNT(*) AS count FROM blob_chunks WHERE blob_id=? AND chunk_index>=0
			AND chunk_index<? AND typeof(bytes)='blob' AND length(bytes)=MIN(?, ? - chunk_index * ?)`,
		[attachment.id, chunkCount, CHUNK_SIZE, attachment.size, CHUNK_SIZE],
	);

	if (readNumberField(validChunks!, "count") !== chunkCount) {
		throw new AppError("CONFLICT", "This attachment has not finished uploading.");
	}
}

export async function uploadChunk(
	database: Database,
	user: User | null,
	input: Params<"attachments.upload">,
) {
	await requireMailbox(database, user, input.mailboxId);
	await runInTransaction(database, async (transactionDatabase) => {
		const blob = await findRecord(
			transactionDatabase,
			"SELECT b.* FROM blobs b JOIN drafts d ON d.id=b.draft_id WHERE b.id=? AND b.mailbox_id=? AND b.owner_id=? AND d.author_id=? AND NOT EXISTS (SELECT 1 FROM json_each(d.attachment_ids) j WHERE j.value=b.id) AND NOT EXISTS (SELECT 1 FROM send_attempts s WHERE s.draft_id=d.id AND s.status IN ('pending','sent','unknown'))",
			[input.id, input.mailboxId, user!.id, user!.id],
		);

		if (!blob) {
			throw new AppError(
				"NOT_FOUND",
				"Upload not found, attachment is already finalized, or draft is sending.",
			);
		}

		await writeUploadChunk(
			transactionDatabase,
			mapAttachmentRecord(blob),
			input.index,
			input.bytes,
		);
	});
	return { ok: true as const };
}

export async function downloadChunk(
	database: Database,
	user: User | null,
	input: Params<"attachments.chunk">,
) {
	await requireMailbox(database, user, input.mailboxId);
	const blob = await findRecord(
		database,
		`SELECT b.* FROM blobs b WHERE b.id=? AND b.mailbox_id=? AND (EXISTS (SELECT 1 FROM messages m WHERE m.mailbox_id=b.mailbox_id AND m.raw_blob_id=b.id) OR EXISTS (SELECT 1 FROM message_attachments ma JOIN messages m ON m.id=ma.message_id WHERE ma.blob_id=b.id AND m.mailbox_id=b.mailbox_id) OR (b.owner_id=? AND EXISTS (SELECT 1 FROM drafts d WHERE d.id=b.draft_id AND d.author_id=?)))`,
		[input.blobId, input.mailboxId, user!.id, user!.id],
	);

	if (!blob) {
		throw new AppError("NOT_FOUND", "Attachment not found.");
	}

	const size = readNumberField(blob, "size");

	if (input.index * CHUNK_SIZE >= size && size !== 0) {
		throw new AppError("NOT_FOUND", "Chunk not found.");
	}

	const chunk = await findRecord(
		database,
		"SELECT bytes FROM blob_chunks WHERE blob_id=? AND chunk_index=?",
		[input.blobId, input.index],
	);
	const bytes =
		chunk?.bytes instanceof ArrayBuffer ? new Uint8Array(chunk.bytes) : new Uint8Array();
	return {
		bytes,
		size,
		filename: readStringField(blob, "filename"),
		contentType: readStringField(blob, "content_type"),
	};
}

export async function copyAttachment(
	database: Database,
	user: User | null,
	params: Params<"attachments.copy">,
) {
	await requireMailbox(database, user, params.mailboxId);
	return runInTransaction(database, async (transactionDatabase) => {
		const draft = await findRecord(
			transactionDatabase,
			"SELECT id FROM drafts WHERE id=? AND mailbox_id=? AND author_id=?",
			[params.draftId, params.mailboxId, user!.id],
		);

		if (!draft) {
			throw new AppError("NOT_FOUND", "Draft not found.");
		}

		const activeSend = await findRecord(
			transactionDatabase,
			"SELECT status FROM send_attempts WHERE draft_id=? AND status IN ('pending','sent','unknown')",
			[params.draftId],
		);

		if (activeSend) {
			throw new AppError("CONFLICT", "This draft is already sending.");
		}

		const source = await requireMessageAttachment(transactionDatabase, params);
		return copyStoredAttachment(transactionDatabase, source, user!.id, params.draftId);
	});
}

// Call in a write transaction after authorizing the source and destination.
export async function copyStoredAttachment(
	database: Executor,
	source: Attachment,
	userId: string,
	draftId: string,
) {
	const attachmentId = crypto.randomUUID();
	await database.execute({
		sql: "INSERT INTO blobs (id,mailbox_id,owner_id,draft_id,filename,content_type,size,content_id,created_at) SELECT ?,mailbox_id,?,?,filename,content_type,size,content_id,? FROM blobs WHERE id=?",
		args: [attachmentId, userId, draftId, Date.now(), source.id],
	});
	await database.execute({
		sql: "INSERT INTO blob_chunks (blob_id,chunk_index,bytes) SELECT ?,chunk_index,bytes FROM blob_chunks WHERE blob_id=?",
		args: [attachmentId, source.id],
	});
	return Object.assign({}, source, { id: attachmentId });
}
